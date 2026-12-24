'use strict';
const crypto=require('node:crypto');
const CHANNELS={M:'pvccmembership',C:'pvccconstitution',V:'pvccvoting'};
const OWNERS={M:'Org1MSP',C:'Org2MSP',V:'Org3MSP'};
function need(ok,msg){if(!ok)throw Error(msg);}
function canon(x){
  if(x===null || typeof x==='boolean' || typeof x==='string')return JSON.stringify(x);
  if(typeof x==='number'){need(Number.isSafeInteger(x),'non-integer');return JSON.stringify(x);}
  if(Array.isArray(x))return '['+x.map(canon).join(',')+']';
  need(x && typeof x==='object','invalid JSON');
  return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canon(x[k])).join(',')+'}';
}
const hash=x=>crypto.createHash('sha256').update(canon(x)).digest('hex');
function id(x){need(typeof x==='string' && /^[a-zA-Z0-9_-]{1,96}$/.test(x),'invalid identifier');return x;}
function channel(c){need(Object.hasOwn(CHANNELS,c),'invalid domain');return c;}
function source(c){need(c==='M'||c==='C','not a source domain');return c;}
function integer(x){need(Number.isSafeInteger(x) && x>=0,'invalid version');return x;}
function eq(a,b){return canon(a)===canon(b);}
function codeDomain(stub){const c=Object.keys(CHANNELS).find(k=>CHANNELS[k]===stub.getChannelID());need(c,'wrong Fabric channel');return c;}
function rkey(kind,...ids){return [kind,...ids.map(id)].join(':');}
const get=async(stub,k)=>{const b=await stub.getState(k);return b.length?JSON.parse(b.toString()):null;};
const put=async(stub,k,v)=>stub.putState(k,Buffer.from(canon(v)));
function make(kind,issuer,stub,fields){return {kind,issuer,txid:stub.getTxID(),...fields};}
function verify(config,e,kind,issuer){
  channel(issuer);need(e && e.body && typeof e.sig==='string','missing receipt');
  const b=e.body;need(b.kind===kind && b.issuer===issuer,'wrong receipt type or issuer');
  let valid=false;try{valid=crypto.verify(null,Buffer.from(canon(b)),config.keys[issuer],Buffer.from(e.sig,'base64'));}catch{}
  need(valid,'invalid attestation signature');return b;
}
function binding(p){need(p && p.approved===true && p.target && Array.isArray(p.reads),'bad approval');id(p.attempt);source(p.target.channel);id(p.target.key);integer(p.target.expected);need(typeof p.target.new==='boolean'||(Number.isSafeInteger(p.target.new)&&p.target.new>=0),'bad target value');return hash(p);}
function manifest(p){
  const t=p.target;
  return [...p.reads.map(r=>({channel:source(r.channel),key:id(r.key),mode:'R'})),{channel:t.channel,key:t.key,mode:'W'}]
   .sort((a,b)=>{const x=a.channel+':'+a.key,y=b.channel+':'+b.key;return x<y?-1:x>y?1:0;});
}
function approval(conf,e){const b=verify(conf,e,'approval','V');need(binding(b.p)===b.h && b.attempt===b.p.attempt,'approval digest');return b.p;}
const assetKey=k=>rkey('asset',k);
const resKey=(a,k)=>rkey('reservation',a,k);
const outcomeKey=a=>rkey('outcome',a);
const fenceKey=a=>rkey('closed',a);
const ruleKey=(c,k)=>rkey('rule',c,k);
async function asset(stub,k){const a=await get(stub,assetKey(k));need(a,'unknown asset '+k);return a;}
async function required(stub,k){const v=await get(stub,k);need(v,'missing '+k);return v;}
function domainGuard(c,wanted){need(c===wanted,'wrong channel');}
function targetGuard(p,c){need(p.target.channel===c,'wrong target');}
function relate(b,p){need(b.attempt===p.attempt && b.h===binding(p),'attempt/digest mismatch');}
async function operator(stub,c,identity){
  const conf=await required(stub,'configuration');
  need(identity.msp===OWNERS[c] && identity.id===conf.operator,'not configured operator');return conf;
}
async function invoke(stub,identity,f,args){
  const c=codeDomain(stub), a=args.map(x=>JSON.parse(x));
  // Queries expose committed state to channel members (no secrets or private keys).
  if(f==='Describe')return {channel:c,owner:OWNERS[c],configured:!!(await get(stub,'configuration'))};
  if(f==='GetConfig')return await get(stub,'configuration');
  if(f==='GetAsset')return await asset(stub,id(a[0]));
  if(f==='GetRecord'){
    const [kind,...ids]=a;
    need(['approval','reservation','seal','outcome','closed','complete','rule'].includes(kind),'not a record type');
    return await get(stub,rkey(kind,...ids));
  }
  // A one-time bootstrap by the designated MSP is the laboratory trust anchor.
  // All subsequent mutations are pinned to the same enrolled identity.
  if(f==='Configure'){
    need(identity.msp===OWNERS[c],'bootstrap must be by owner MSP');
    const keys=a[0];need(keys&&Object.keys(keys).sort().join(',')==='C,M,V','need three public keys');
    for(const k of ['M','C','V'])need(crypto.createPublicKey(keys[k]).asymmetricKeyType==='ed25519','wrong key type');
    const conf={keys,operator:identity.id,owner:identity.msp};
    const old=await get(stub,'configuration');
    if(old){need(eq(old,conf),'configuration already bound');return old;}
    await put(stub,'configuration',conf);return conf;
  }
  const conf=await operator(stub,c,identity);
  if(f==='Seed'){
    source(c);const [k,kind,value]=a;id(k);
    need(kind==='POLICY'||kind==='TARGET','wrong asset type');
    need(kind==='POLICY'?typeof value==='boolean':Number.isSafeInteger(value)&&value>=0,'wrong value type');
    const old=await get(stub,assetKey(k));if(old){need(old.kind===kind,'asset type mismatch');return old;}
    const v={key:k,kind,value,v:0,readers:[],writer:null};
    await put(stub,assetKey(k),v);return v;
  }
  if(f==='PolicyUpdate'){
    source(c);const [k,val]=a;const x=await asset(stub,k);
    need(x.kind==='POLICY'&&typeof val==='boolean','not a policy update');
    if(x.writer||x.readers.length)return {status:'BUSY',v:x.v};
    x.value=val;x.v=integer(x.v+1);await put(stub,assetKey(k),x);return {status:'UPDATED',v:x.v};
  }
  if(f==='RegisterRule'){
    domainGuard(c,'V');const [t,reads]=a;source(t.channel);id(t.key);
    need(Array.isArray(reads)&&reads.length>0&&reads.length<=64,'invalid dependency count');
    const list=reads.map(r=>({channel:source(r.channel),key:id(r.key)})).sort((x,y)=>x.channel+':'+x.key<y.channel+':'+y.key?-1:x.channel+':'+x.key>y.channel+':'+y.key?1:0);
    need(new Set(list.map(r=>r.channel+':'+r.key)).size===list.length,'duplicate dependency');
    need(!list.some(r=>r.channel===t.channel&&r.key===t.key),'target cannot be read guard');
    const rk=ruleKey(t.channel,t.key);const old=await get(stub,rk);
    const rule={target:{channel:t.channel,key:t.key},reads:list};
    if(old){need(eq(old,rule),'rule already bound');return old;}
    await put(stub,rk,rule);return rule;
  }
  if(f==='Approve'){
    domainGuard(c,'V');const [attempt,t,newVal,snapshots,targetSnapshot]=a;id(attempt);source(t.channel);id(t.key);need(typeof newVal==='boolean'||(Number.isSafeInteger(newVal)&&newVal>=0),'bad new value');
    const rule=await required(stub,ruleKey(t.channel,t.key));
    need(Array.isArray(snapshots)&&snapshots.length===rule.reads.length,'required dependencies absent');
    const reads=rule.reads.map((r,i)=>{
      const b=verify(conf,snapshots[i],'snapshot',r.channel);
      need(b.attempt===attempt&&b.key===r.key&&b.assetKind==='POLICY'&&typeof b.value==='boolean','wrong guard snapshot');
      return {channel:r.channel,key:r.key,version:integer(b.v),allowed:b.value};
    });
    need(reads.every(r=>r.allowed),'approval guards false at snapshot');
    const b=verify(conf,targetSnapshot,'snapshot',t.channel);
    need(b.attempt===attempt&&b.key===t.key&&((b.assetKind==='TARGET'&&Number.isSafeInteger(newVal))||(b.assetKind==='POLICY'&&typeof newVal==='boolean')),'wrong target snapshot');
    const p={attempt,approved:true,reads,target:{channel:t.channel,key:t.key,expected:integer(b.v),new:newVal}};
    const key=rkey('approval',attempt);const old=await get(stub,key);
    if(old){need(eq(old.p,p),'attempt already bound');return old;}
    const rec=make('approval',c,stub,{attempt,h:binding(p),p});
    await put(stub,key,rec);return rec;
  }
  if(f==='Reserve'){
    source(c);const [ae,k,mode]=a;const p=approval(conf,ae);id(k);
    need(manifest(p).some(r=>r.channel===c&&r.key===k&&r.mode===mode),'outside manifest');
    const h=binding(p), attempt=p.attempt;
    need(!(await get(stub,fenceKey(attempt))),'closed attempt');
    const key=resKey(attempt,k),old=await get(stub,key);
    if(old){relate(old,p);need(old.mode===mode,'mode mismatch');return old;}
    const x=await asset(stub,k);
    need(mode==='R'?x.kind==='POLICY':['POLICY','TARGET'].includes(x.kind),'asset kind mismatch');
    if(x.writer || (mode==='W'&&x.readers.length))return {status:'BUSY',key:k};
    if(mode==='W')x.writer=attempt;else{x.readers.push(attempt);x.readers.sort();}
    const rec=make('reservation',c,stub,{attempt,h,key:k,mode,v:x.v,value:x.value});
    await put(stub,assetKey(k),x);await put(stub,key,rec);return rec;
  }
  if(f==='Seal'){
    domainGuard(c,'V');const [attempt,envelopes]=a;id(attempt);
    const ap=await required(stub,rkey('approval',attempt)),p=ap.p;
    const key=rkey('seal',attempt),old=await get(stub,key);if(old)return old;
    const m=manifest(p);need(Array.isArray(envelopes)&&envelopes.length===m.length,'incomplete reservations');
    let valid=true,changed=0;const recs=[];
    for(let i=0;i<m.length;i++){
      const r=m[i],b=verify(conf,envelopes[i],'reservation',r.channel);
      relate(b,p);need(b.key===r.key&&b.mode===r.mode,'reservation mismatch');integer(b.v);recs.push(b);
      if(r.mode==='W')valid=valid&&b.v===p.target.expected;
      else{const snap=p.reads.find(x=>x.channel===r.channel&&x.key===r.key);
        if(b.v!==snap.version)changed++;
        need(typeof b.value==='boolean','invalid policy value');
        valid=valid&&(b.v===snap.version?snap.allowed:b.value);
      }
    }
    const rec=make('seal',c,stub,{attempt,h:ap.h,reservationsHash:hash(recs),status:valid?'SEALED':'REJECTED',changed});
    await put(stub,key,rec);return rec;
  }
  if(f==='Decide'){
    source(c);const [ae,status,se]=a,p=approval(conf,ae);targetGuard(p,c);need(status==='COMMIT'||status==='ABORT','bad outcome');
    const key=outcomeKey(p.attempt),old=await get(stub,key);
    if(old){relate(old,p);return old;}
    const t=p.target;let effectVersion=null;
    if(status==='COMMIT'){
      const seal=verify(conf,se,'seal','V');relate(seal,p);need(seal.status==='SEALED','no valid sealed decision');
      const lock=await required(stub,resKey(p.attempt,t.key));relate(lock,p);
      const x=await asset(stub,t.key);
      need(lock.mode==='W'&&lock.v===t.expected&&x.writer===p.attempt&&x.v===t.expected,'missing/stale exclusive reservation');
      need(x.kind==='POLICY'?typeof t.new==='boolean':Number.isSafeInteger(t.new),'target value type mismatch');x.value=t.new;x.v=integer(x.v+1);effectVersion=x.v;await put(stub,assetKey(t.key),x);
    }
    const rec=make('outcome',c,stub,{attempt:p.attempt,h:binding(p),status,target:t.key,effectVersion});
    await put(stub,key,rec);return rec;
  }
  if(f==='Close'){
    source(c);const [ae,oe]=a,p=approval(conf,ae),out=verify(conf,oe,'outcome',p.target.channel);
    relate(out,p);need(out.target===p.target.key&&['COMMIT','ABORT'].includes(out.status),'invalid terminal outcome');
    const local=manifest(p).filter(r=>r.channel===c);need(local.length,'not a participant');
    const key=fenceKey(p.attempt),old=await get(stub,key);
    if(old){relate(old,p);return old;}
    for(const r of local){
      const rk=resKey(p.attempt,r.key);const rs=await get(stub,rk);
      if(!rs)continue;relate(rs,p);const x=await asset(stub,r.key);
      if(r.mode==='W'){need(x.writer===p.attempt,'writer mismatch');x.writer=null;}
      else{need(x.readers.includes(p.attempt),'reader mismatch');x.readers=x.readers.filter(k=>k!==p.attempt);}
      await put(stub,assetKey(r.key),x);await stub.deleteState(rk);
    }
    const rec=make('closed',c,stub,{attempt:p.attempt,h:binding(p),outcomeHash:hash(out)});
    await put(stub,key,rec);return rec;
  }
  if(f==='Complete'){
    domainGuard(c,'V');const [attempt,oe,closures]=a;id(attempt);
    const ap=await required(stub,rkey('approval',attempt)),p=ap.p;
    const out=verify(conf,oe,'outcome',p.target.channel);relate(out,p);
    const participants=[...new Set(manifest(p).map(x=>x.channel))].sort();need(closures.length===participants.length,'incomplete closure');
    for(let i=0;i<participants.length;i++){const b=verify(conf,closures[i],'closed',participants[i]);relate(b,p);need(b.outcomeHash===hash(out),'closure outcome mismatch');}
    const key=rkey('complete',attempt),old=await get(stub,key);
    if(old){relate(old,p);return old;}
    const rec=make('complete',c,stub,{attempt,h:ap.h,status:out.status,outcomeHash:hash(out)});
    await put(stub,key,rec);return rec;
  }
  throw Error('unknown function '+f);
}
module.exports={invoke,canon,hash,manifest,CHANNELS,OWNERS};
