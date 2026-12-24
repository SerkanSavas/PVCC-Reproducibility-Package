'use strict';
// Test scheduling/protocol on isolated, atomic in-memory ledgers, not Fabric.
const assert=require('node:assert/strict'),os=require('node:os'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {invoke,canon,hash,CHANNELS,OWNERS,MODES,snapshotKeys}=require('../chaincode/core');
const {trace}=require('../client/trace'),{runRound}=require('../client/lab');
class Mock{
 constructor(){this.states={C:new Map(),M:new Map(),V:new Map()};this.lanes={C:Promise.resolve(),M:Promise.resolve(),V:Promise.resolve()};this.keys={};this.priv={};
 for(const c of ['C','M','V']){const p=crypto.generateKeyPairSync('ed25519');this.priv[c]=p.privateKey;this.keys[c]=p.publicKey.export({type:'spki',format:'pem'}).toString();}}
 context(ctx,fn){return fn();}
 async call(c,f,args,mutate){
  const previous=this.lanes[c];let release;this.lanes[c]=new Promise(r=>{release=r;});
  await previous;
  try{const state=new Map(this.states[c]),txid=crypto.randomBytes(16).toString('hex');
   const stub={getChannelID:()=>CHANNELS[c],getTxID:()=>txid,getState:async k=>state.get(k)||Buffer.alloc(0),putState:async(k,v)=>{state.set(k,v);},deleteState:async k=>{state.delete(k);}};
   const result=await invoke(stub,{msp:OWNERS[c],id:'admin-'+c},f,args.map(canon));if(mutate)this.states[c]=state;return JSON.parse(canon(result));
  }finally{release();}
 }
 tx(c,f,...a){return this.call(c,f,a,true);}
 query(c,f,...a){return this.call(c,f,a,false);}
 sign(c,body){return {body,sig:crypto.sign(null,Buffer.from(canon(body)),this.priv[c]).toString('base64')};}
 async snapshot(c,ns,attempt,keys){return this.sign(c,{issuer:c,kind:'snapshot',ns,attempt,values:await this.query(c,'Snapshot',ns,keys)});}
 async receipt(c,ns,a,k){const body=await this.query(c,'GetRecord',ns,a,k);assert.ok(body&&body.kind===k);return this.sign(c,body);}
 async configure(){for(const c of ['C','M','V'])await this.tx(c,'Configure',this.keys);}
}
async function semantic(mode,s,ns){
 const t=trace('stable',7,true),spec={mode,policies:t.policies,targets:t.targets,rules:t.rules},target=t.requests[0].target,a='a';
 await s.tx('C','SeedRound',ns,spec);await s.tx('M','SeedRound',ns,spec);await s.tx('V','RegisterRound',ns,spec);
 const snap={};for(const c of ['C','M'])snap[c]=await s.snapshot(c,ns,a,snapshotKeys(spec,target,c));
 await s.tx('V','Approve',ns,a,target,7,snap);
 const ap=await s.receipt('V',ns,a,'approval'),prep={};
 for(const c of ['C','M']){await s.tx(c,'Prepare',ap);prep[c]=await s.receipt(c,ns,a,'prepared');}
 const related=spec.rules[target.channel+':'+target.key].C[0],unrelated=spec.policies.C.find(k=>!spec.rules[target.channel+':'+target.key].C.includes(k));
 assert.equal((await s.tx('C','Update',ns,'related',related,true)).status,'BUSY');
 const u=await s.tx('C','Update',ns,'unrelated',unrelated,false);assert.equal(u.status,mode.startsWith('global')?'BUSY':'UPDATED');
 await s.tx('V','Seal',ns,a,prep);const se=await s.receipt('V',ns,a,'seal');
 assert.equal(se.body.status,'SEALED');assert.equal(se.body.checks,mode.endsWith('full')?24:2);assert.equal(se.body.reevals,mode.endsWith('full')?2:0);
 await s.tx(target.channel,'Decide',ap,se,'COMMIT');const o=await s.receipt(target.channel,ns,a,'outcome');assert.equal(o.body.effectVersion,1);
 await s.tx(target.channel,'Decide',ap,se,'COMMIT');assert.equal((await s.receipt(target.channel,ns,a,'outcome')).body.txid,o.body.txid);
 const close={};for(const c of ['C','M']){await s.tx(c,'Close',ap,o);close[c]=await s.receipt(c,ns,a,'closed');}
 await s.tx('V','Complete',ns,a,o,close);
 assert.equal((await s.tx('C','Update',ns,'related',related,true)).status,'UPDATED');
 await assert.rejects(()=>s.tx('C','Prepare',ap),/attempt closed/);
 console.log('SCOPE PASS',mode,'checks',se.body.checks,'unrelated update',u.status);
}
(async()=>{
 const s=new Mock();await s.configure();const temp=fs.mkdtempSync(path.join(os.tmpdir(),'pvcc-bench-mock-'));
 for(const mode of MODES){
  await semantic(mode,s,'sem_'+mode);
  const t=trace('low_churn',0,true);for(const q of t.requests){q.arrivalMs*=0.001;q.readyDelayMs=0;}for(const u of t.updates)u.arrivalMs*=0.001; // trace hashes require integer ms
  for(const q of t.requests)q.arrivalMs=Math.floor(q.arrivalMs);for(const u of t.updates)u.arrivalMs=Math.floor(u.arrivalMs);
  const r=await runRound(s,path.join(temp,mode),{scenario:'low_churn',seed:0,mode},t,'round_'+mode);
  assert.equal(r.status,'PASS');assert.equal(r.offered,4);assert.equal(r.updates,3);
  console.log('ROUND PASS',mode,r.committed+'/'+r.offered,'checks',r.meanVersionChecks);
 }
 fs.rmSync(temp,{recursive:true,force:true});console.log('MOCK_BENCHMARK_TESTS_OK (not physical measurements)');
})().catch(e=>{console.error(e);process.exitCode=1;});
