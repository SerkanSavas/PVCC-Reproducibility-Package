'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {MODES,snapshotKeys}=require('../chaincode/core');
const {trace}=require('./trace');
// An executed pre-benchmark experiment: verify actual source-wide gate scope
// separately from the timed workload. No results here are pre-filled.
async function scopeAudit(s,root){
 const file=path.join(root,'scope_audit.json');
 if(fs.existsSync(file)){
  const existing=JSON.parse(fs.readFileSync(file));if(existing.status==='PASS'&&existing.results.length===4){console.log('SKIP completed scope audit');return existing;}
 }
 const result={status:'RUNNING',results:[]};
 for(const mode of MODES){
  const ns='scope'+Date.now().toString(36)+crypto.randomBytes(3).toString('hex');
  const t=trace('stable',7,true),spec={mode,policies:t.policies,targets:t.targets,rules:t.rules},target=t.requests[0].target,a='a';
  await s.context({ns,phase:'scope_audit',method:mode},async()=>{
   await s.tx('C','SeedRound',ns,spec);await s.tx('M','SeedRound',ns,spec);await s.tx('V','RegisterRound',ns,spec);
   const snap={};for(const c of ['C','M'])snap[c]=await s.snapshot(c,ns,a,snapshotKeys(spec,target,c));
   await s.tx('V','Approve',ns,a,target,7,snap);
   const ap=await s.receipt('V',ns,a,'approval'),prep={};
   for(const c of ['C','M']){await s.tx(c,'Prepare',ap);prep[c]=await s.receipt(c,ns,a,'prepared');}
   const related=spec.rules[target.channel+':'+target.key].C[0],unrelated=spec.policies.C.find(k=>!spec.rules[target.channel+':'+target.key].C.includes(k));
   const r=await s.tx('C','Update',ns,'related',related,true);assert.equal(r.status,'BUSY');
   const u=await s.tx('C','Update',ns,'unrelated',unrelated,false);assert.equal(u.status,mode.startsWith('global')?'BUSY':'UPDATED');
   await s.tx('V','Seal',ns,a,prep);const se=await s.receipt('V',ns,a,'seal');
   assert.equal(se.body.status,'SEALED');assert.equal(se.body.checks,mode.endsWith('full')?24:2);assert.equal(se.body.reevals,mode.endsWith('full')?2:0);
   await s.tx(target.channel,'Decide',ap,se,'COMMIT');const out=await s.receipt(target.channel,ns,a,'outcome');assert.equal(out.body.effectVersion,1);
   await s.tx(target.channel,'Decide',ap,se,'COMMIT');assert.equal((await s.receipt(target.channel,ns,a,'outcome')).body.txid,out.body.txid);
   const close={};for(const c of ['C','M']){await s.tx(c,'Close',ap,out);close[c]=await s.receipt(c,ns,a,'closed');}
   await s.tx('V','Complete',ns,a,out,close);
   const after=await s.tx('C','Update',ns,'related',related,true);assert.equal(after.status,'UPDATED');
   result.results.push({mode,ns,status:'PASS',relatedUpdateWhileHeld:r.status,unrelatedUpdateWhileHeld:u.status,relatedUpdateAfterRelease:after.status,checks:se.body.checks,reevals:se.body.reevals,sealTx:se.body.txid,outcomeTx:out.body.txid});
   console.log('SCOPE_AUDIT_PASS',mode,'checks='+se.body.checks,'unrelatedUpdate='+u.status);
   fs.writeFileSync(file,JSON.stringify(result,null,2));
  });
 }
 result.status='PASS';fs.writeFileSync(file,JSON.stringify(result,null,2));
 return result;
}
module.exports={scopeAudit};
