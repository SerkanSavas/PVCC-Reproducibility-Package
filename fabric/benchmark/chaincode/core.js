'use strict';
const crypto=require('node:crypto');
const CHANNELS={M:'pvccmembership',C:'pvccconstitution',V:'pvccvoting'};
const OWNERS={M:'Org1MSP',C:'Org2MSP',V:'Org3MSP'};
const MODES=['global_full','global_selective','scoped_full','pvcc'];
const GLOBAL=m=>m.startsWith('global');
const FULL=m=>m.endsWith('full');
function need(ok,msg){if(!ok)throw Error(msg);}
function canon(x){
 if(x===null||typeof x==='boolean'||typeof x==='string')return JSON.stringify(x);
 if(typeof x==='number'){need(Number.isSafeInteger(x),'non-integer');return JSON.stringify(x);}
 if(Array.isArray(x))return '['+x.map(canon).join(',')+']';
 need(x&&typeof x==='object','invalid JSON');
 return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canon(x[k])).join(',')+'}';
}
const hash=x=>crypto.createHash('sha256').update(canon(x)).digest('hex');
const eq=(a,b)=>canon(a)===canon(b);
function id(x){need(typeof x==='string'&&/^[A-Za-z0-9_-]{1,96}$/.test(x),'invalid identifier');return x;}
function src(c){need(c==='M'||c==='C','not source');return c;}
function ver(v){need(Number.isSafeInteger(v)&&v>=0,'invalid version');return v;}
const key=(...a)=>a.map(id).join(':');
const get=async(s,k)=>{const b=await s.getState(k);return b.length?JSON.parse(b.toString()):null;};
const put=async(s,k,v)=>s.putState(k,Buffer.from(canon(v)));
async function req(s,k){const v=await get(s,k);need(v,'missing '+k);return v;}
const ak=(ns,k)=>key('asset',ns,k);
const rk=(ns,a,k)=>key(k,ns,a);
const gk=ns=>key('gate',ns);
const record=(s,c,kind,fields)=>({issuer:c,kind,txid:s.getTxID(),...fields});
function verify(conf,e,kind,c){
 need(e&&e.body&&typeof e.sig==='string','missing receipt');const b=e.body;
 need(b.kind===kind&&b.issuer===c,'receipt type or issuer');
 let ok=false;try{ok=crypto.verify(null,Buffer.from(canon(b)),conf.keys[c],Buffer.from(e.sig,'base64'));}catch{}
 need(ok,'invalid attestation');return b;
}
function relate(b,p){need(b.ns===p.ns&&b.attempt===p.attempt&&b.h===hash(p),'attempt/digest mismatch');}
function approve(conf,e){const b=verify(conf,e,'approval','V');relate(b,b.p);return b.p;}
const sort=a=>a.slice().sort((x,y)=>x<y?-1:x>y?1:0);
const local=(p,c)=>[...p.guards[c].map(x=>({key:x.key,mode:'R'})),...(p.target.channel===c?[{key:p.target.key,mode:'W'}]:[])].sort((x,y)=>x.key<y.key?-1:x.key>y.key?1:0);
function validateSpec(spec){
 need(MODES.includes(spec.mode),'invalid mode');
 for(const c of ['C','M']){
  need(Array.isArray(spec.policies[c])&&spec.policies[c].length===12,'expected 12 policies per domain');
  need(new Set(spec.policies[c]).size===12&&spec.policies[c].every(x=>id(x).startsWith('p')),'policy keys');
  need(Array.isArray(spec.targets[c])&&spec.targets[c].length>0,'targets');
  need(new Set(spec.targets[c]).size===spec.targets[c].length&&spec.targets[c].every(x=>id(x).startsWith('t')),'target keys');
  for(const t of spec.targets[c]){
   const r=spec.rules[c+':'+t];need(r,'missing rule');
   for(const d of ['C','M'])need(Array.isArray(r[d])&&r[d].length>=1&&new Set(r[d]).size===r[d].length&&r[d].every(k=>spec.policies[d].includes(k)),'rule scope');
  }
 }
}
function snapshotKeys(spec,target,c){const r=spec.rules[target.channel+':'+target.key];need(r,'unknown rule');return sort([...new Set([...(FULL(spec.mode)?spec.policies[c]:r[c]),...(target.channel===c?[target.key]:[])])]);}
function obsKeys(p,c){return FULL(p.mode)?sort(Object.keys(p.versions[c])):sort(p.guards[c].map(r=>r.key));}
async function preparation(s,c,p,write){
 const ns=p.ns,a=p.attempt,mode=p.mode,h=hash(p);
 need(!(await get(s,rk(ns,a,'closed'))),'attempt closed');
 const old=await get(s,rk(ns,a,'prepared'));if(old){relate(old,p);return old;}
 const gate=await get(s,gk(ns));
 if(GLOBAL(mode)&&gate&&gate.attempt!==a)return {status:'BUSY',reason:'global_gate'};
 const wanted=local(p,c),assets={};
 for(const x of wanted){
  const r=await req(s,ak(ns,x.key));assets[x.key]=r;
  need(x.mode==='R'?r.kind==='POLICY':r.kind==='TARGET','asset role mismatch');
  if(r.writer||(x.mode==='W'&&r.readers.length))return {status:'BUSY',reason:'asset_lock'};
 }
 // In full modes inspect the complete per-domain policy version set in one
 // transaction read set; scoped-full leaves unrelated keys unreserved.
 const observations=[];
 for(const k of obsKeys(p,c)){const r=assets[k]||await req(s,ak(ns,k));need(r.kind==='POLICY','not a policy');observations.push({key:k,v:r.v,value:r.value});}
 const locks=wanted.map(x=>({key:x.key,mode:x.mode,v:assets[x.key].v,value:assets[x.key].value}));
 const prepared=record(s,c,'prepared',{ns,attempt:a,h,mode,locks,observations,gate:GLOBAL(mode)});
 if(write){
  if(GLOBAL(mode))await put(s,gk(ns),{attempt:a,h});
  for(const x of wanted){const r=assets[x.key];if(x.mode==='R'){r.readers.push(a);r.readers.sort();}else r.writer=a;await put(s,ak(ns,x.key),r);}
  await put(s,rk(ns,a,'prepared'),prepared);
 }
 return prepared;
}
async function invoke(s,identity,f,args){
 const c=Object.keys(CHANNELS).find(k=>CHANNELS[k]===s.getChannelID());need(c,'wrong channel');
 const a=args.map(JSON.parse);
 if(f==='Describe')return {domain:c,configured:!!(await get(s,'configuration'))};
 if(f==='GetRecord'){
  const [ns,attempt,kind]=a;id(ns);id(attempt);need(['approval','prepared','seal','outcome','closed','complete','update'].includes(kind),'invalid record type');
  return await get(s,rk(ns,attempt,kind));
 }
 if(f==='GetAsset'){src(c);return await req(s,ak(id(a[0]),id(a[1])));}
 if(f==='Snapshot'){
  src(c);const [ns,ks]=a;id(ns);need(Array.isArray(ks)&&ks.length<=25,'snapshot scope');
  const values=[];for(const k of ks){const x=await req(s,ak(ns,id(k)));values.push({key:k,kind:x.kind,v:x.v,value:x.value});}
  return values;
 }
 if(f==='Configure'){
  need(identity.msp===OWNERS[c],'wrong owner');const keys=a[0];
  need(keys&&Object.keys(keys).sort().join(',')==='C,M,V','keys');for(const d of ['C','M','V'])need(crypto.createPublicKey(keys[d]).asymmetricKeyType==='ed25519','key type');
  const conf={keys,operator:identity.id,owner:identity.msp};
  const old=await get(s,'configuration');if(old){need(eq(old,conf),'configuration mismatch');return old;}
  await put(s,'configuration',conf);return conf;
 }
 const conf=await req(s,'configuration');need(identity.msp===OWNERS[c]&&identity.id===conf.operator,'operator only');
 if(f==='SeedRound'){
  src(c);const [ns,spec]=a;id(ns);validateSpec(spec);
  const marker=key('round',ns),old=await get(s,marker);if(old){need(old===hash(spec),'round mismatch');return {seeded:false};}
  for(const [kind,ks] of [['POLICY',spec.policies[c]],['TARGET',spec.targets[c]]]){
   for(const k of ks){need(!(await get(s,ak(ns,k))),'asset already exists');await put(s,ak(ns,k),{kind,v:0,value:kind==='POLICY'?true:0,writer:null,readers:[]});}
  }
  await put(s,marker,hash(spec));return {seeded:true};
 }
 if(f==='RegisterRound'){
  need(c==='V','voting only');const [ns,spec]=a;id(ns);validateSpec(spec);
  const k=key('round',ns),old=await get(s,k);if(old){need(eq(old,spec),'round mismatch');return old;}
  await put(s,k,spec);return spec;
 }
 if(f==='CanUpdate'||f==='Update'){
  src(c);const [ns,u,k,toggle]=a;id(ns);id(u);id(k);need(typeof toggle==='boolean','update kind');
  const outkey=rk(ns,u,'update'),old=await get(s,outkey);if(old){need(old.key===k&&old.toggle===toggle,'update binding');return old;}
  const x=await req(s,ak(ns,k));need(x.kind==='POLICY','policy only');
  if(await get(s,gk(ns))||x.writer||x.readers.length)return {status:'BUSY'};
  if(f==='CanUpdate')return {status:'READY'};
  x.v=ver(x.v+1);if(toggle)x.value=!x.value;
  const rec=record(s,c,'update',{ns,attempt:u,key:k,toggle,v:x.v,value:x.value,status:'UPDATED'});
  await put(s,ak(ns,k),x);await put(s,outkey,rec);return rec;
 }
 if(f==='Approve'){
  need(c==='V','voting only');const [ns,attempt,target,newValue,snapshots]=a;id(ns);id(attempt);src(target.channel);id(target.key);ver(newValue);
  const spec=await req(s,key('round',ns)),guards={C:[],M:[]},versions={C:{},M:{}};
  need(spec.targets[target.channel].includes(target.key),'wrong target');
  let expected=null;
  for(const d of ['C','M']){
   const b=verify(conf,snapshots[d],'snapshot',d);need(b.ns===ns&&b.attempt===attempt,'snapshot binding');
   const keys=snapshotKeys(spec,target,d);need(eq(b.values.map(x=>x.key),keys),'snapshot keys');
   for(const x of b.values){
    ver(x.v);if(x.key===target.key&&target.channel===d){need(x.kind==='TARGET','target kind');expected=x.v;continue;}
    need(x.kind==='POLICY'&&typeof x.value==='boolean','guard type');versions[d][x.key]=x.v;
    if(spec.rules[target.channel+':'+target.key][d].includes(x.key)){need(x.value,'snapshot denied');guards[d].push({key:x.key,version:x.v,allowed:x.value});}
   }
  }
  need(expected!==null,'target snapshot absent');
  const p={ns,attempt,mode:spec.mode,specHash:hash(spec),target:{channel:target.channel,key:target.key,expected,new:newValue},guards,versions};
  const k=rk(ns,attempt,'approval'),old=await get(s,k);if(old){need(eq(old.p,p),'attempt bound');return old;}
  const rec=record(s,c,'approval',{ns,attempt,h:hash(p),p});await put(s,k,rec);return rec;
 }
 if(f==='CanPrepare'||f==='Prepare'){
  src(c);const p=approve(conf,a[0]);need(await req(s,key('round',p.ns))===p.specHash,'round binding');
  return preparation(s,c,p,f==='Prepare');
 }
 if(f==='Seal'){
  need(c==='V','voting only');const [ns,attempt,prepared]=a;
  const ap=await req(s,rk(ns,attempt,'approval')),p=ap.p,k=rk(ns,attempt,'seal'),old=await get(s,k);if(old)return old;
  let valid=true,checks=0,changed=0,reevals=0,reason='AUTHORIZED',guardEvidence={C:[],M:[]},targetVersion=null;
  for(const d of ['C','M']){
   const b=verify(conf,prepared[d],'prepared',d);relate(b,p);
   need(b.mode===p.mode&&b.gate===GLOBAL(p.mode),'reservation scope');
   need(eq(b.locks.map(x=>({key:x.key,mode:x.mode})),local(p,d)),'lock manifest');
   need(eq(b.observations.map(x=>x.key),obsKeys(p,d)),'inspection scope');
   const lock=b.locks.find(x=>x.mode==='W');if(d===p.target.channel){need(lock&&lock.key===p.target.key,'target reservation');targetVersion=ver(lock.v);}
   for(const obs of b.observations){ver(obs.v);need(typeof obs.value==='boolean','observation');checks++;if(obs.v!==p.versions[d][obs.key])changed++;}
   for(const r of p.guards[d]){
    const o=b.observations.find(x=>x.key===r.key),l=b.locks.find(x=>x.key===r.key&&x.mode==='R');
    need(o&&l&&o.v===l.v&&o.value===l.value,'guard lock evidence');
    const recheck=FULL(p.mode)||o.v!==r.version;if(recheck)reevals++;
    const allowed=recheck?o.value:r.allowed;if(!allowed){valid=false;reason='LIVE_REJECT';}
    guardEvidence[d].push({key:r.key,v:o.v,value:o.value,allowed});
   }
  }
  if(targetVersion!==p.target.expected){valid=false;reason='TARGET_REJECT';}
  const rec=record(s,c,'seal',{ns,attempt,h:ap.h,status:valid?'SEALED':'REJECTED',reason,checks,changed,reevals,guardEvidence,targetVersion});await put(s,k,rec);return rec;
 }
 if(f==='Decide'){
  src(c);const [ae,se,requested]=a,p=approve(conf,ae);need(c===p.target.channel,'target channel');need(['COMMIT','ABORT'].includes(requested),'outcome status');
  const k=rk(p.ns,p.attempt,'outcome'),old=await get(s,k);if(old){relate(old,p);return old;}
  let effectVersion=null;
  if(requested==='COMMIT'){
   const seal=verify(conf,se,'seal','V');relate(seal,p);need(seal.status==='SEALED','not sealed');
   const prepared=await req(s,rk(p.ns,p.attempt,'prepared'));relate(prepared,p);
   const x=await req(s,ak(p.ns,p.target.key));
   need(x.writer===p.attempt&&x.v===p.target.expected&&prepared.locks.some(l=>l.key===p.target.key&&l.mode==='W'&&l.v===p.target.expected),'CAS/lock failure');
   if(GLOBAL(p.mode)){const gate=await req(s,gk(p.ns));need(gate.attempt===p.attempt&&gate.h===hash(p),'missing gate');}
   x.v=ver(x.v+1);x.value=p.target.new;effectVersion=x.v;await put(s,ak(p.ns,p.target.key),x);
  }
  const rec=record(s,c,'outcome',{ns:p.ns,attempt:p.attempt,h:hash(p),status:requested,target:p.target.key,effectVersion});await put(s,k,rec);return rec;
 }
 if(f==='Close'){
  src(c);const [ae,oe]=a,p=approve(conf,ae),out=verify(conf,oe,'outcome',p.target.channel);relate(out,p);need(['COMMIT','ABORT'].includes(out.status)&&out.target===p.target.key,'terminal outcome');
  const k=rk(p.ns,p.attempt,'closed'),old=await get(s,k);if(old){relate(old,p);return old;}
  const prep=await get(s,rk(p.ns,p.attempt,'prepared'));
  if(prep){
   relate(prep,p);
   for(const l of local(p,c)){const x=await req(s,ak(p.ns,l.key));if(l.mode==='R'){need(x.readers.includes(p.attempt),'reader mismatch');x.readers=x.readers.filter(a=>a!==p.attempt);}else{need(x.writer===p.attempt,'writer mismatch');x.writer=null;}await put(s,ak(p.ns,l.key),x);}
   if(GLOBAL(p.mode)){
    const gate=await req(s,gk(p.ns));need(gate.attempt===p.attempt&&gate.h===hash(p),'gate mismatch');await s.deleteState(gk(p.ns));
   }
  }
  const rec=record(s,c,'closed',{ns:p.ns,attempt:p.attempt,h:hash(p),outHash:hash(out)});await put(s,k,rec);return rec;
 }
 if(f==='Complete'){
  need(c==='V','voting only');const [ns,attempt,oe,closures]=a,ap=await req(s,rk(ns,attempt,'approval')),p=ap.p,out=verify(conf,oe,'outcome',p.target.channel);relate(out,p);
  for(const d of ['C','M']){const b=verify(conf,closures[d],'closed',d);relate(b,p);need(b.outHash===hash(out),'wrong closure');}
  const k=rk(ns,attempt,'complete'),old=await get(s,k);if(old){relate(old,p);return old;}
  const rec=record(s,c,'complete',{ns,attempt,h:ap.h,status:out.status,outHash:hash(out)});await put(s,k,rec);return rec;
 }
 throw Error('unknown operation '+f);
}
module.exports={invoke,canon,hash,CHANNELS,OWNERS,GLOBAL,FULL,snapshotKeys,MODES,local};
