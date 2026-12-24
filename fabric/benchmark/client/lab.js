'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {canon,hash,snapshotKeys}=require('../chaincode/core');
const sleep=ms=>new Promise(r=>setTimeout(r,Math.max(0,ms)));
const POLL_MS=300,WAIT_LIMIT_MS=240000;
function append(file,obj){fs.appendFileSync(file,JSON.stringify(obj)+'\n');}
function lockAudit(p,seal,observed){
 for(const c of ['C','M'])for(const e of seal.guardEvidence[c]){
  const r=observed[c].find(x=>x.key===e.key);
  assert.ok(r&&r.v===e.v&&r.value===true&&e.value===true&&e.allowed===true,'effect-time guard evidence mismatch '+c+':'+e.key);
 }
}
async function guardSnapshot(s,p){
 const entries=await Promise.all(['C','M'].map(async c=>[c,await s.query(c,'Snapshot',p.ns,p.guards[c].map(r=>r.key))]));
 return Object.fromEntries(entries);
}
async function prepare(s,ap,c,stats){
 const limit=performance.now()+WAIT_LIMIT_MS;
 while(performance.now()<limit){
  const q=await s.query(c,'CanPrepare',ap);
  if(q.status==='BUSY'){stats.preparePolls++;await sleep(POLL_MS);continue;}
  const p=await s.tx(c,'Prepare',ap);
  if(p.status==='BUSY'){stats.prepareBusyTx++;await sleep(POLL_MS);continue;}
  return s.receipt(c,ap.body.p.ns,ap.body.p.attempt,'prepared');
 }
 throw Error('prepare wait budget exceeded for '+ap.body.p.attempt+' '+c+'; round is incomplete');
}
async function executeProposal(s,ns,spec,req,start){
 const started=performance.now(),stats={preparePolls:0,prepareBusyTx:0},row={...req,ns,method:spec.mode,startedMs:started-start,queueMs:Math.max(0,started-start-req.arrivalMs)};
 const target=req.target;
 const snapshotPairs=await Promise.all(['C','M'].map(async c=>[c,await s.snapshot(c,ns,req.id,snapshotKeys(spec,target,c))]));
 const snapshots=Object.fromEntries(snapshotPairs);
 row.snapshotMs=performance.now()-start;
 row.approvalEvidence=Object.fromEntries(['C','M'].map(c=>[c,snapshots[c].body.values]));
 // Same admission predicate in every method. Snapshot-denied requests are
 // explicitly counted in the offered denominator, not called committed.
 const allowed=['C','M'].every(c=>spec.rules[target.channel+':'+target.key][c].every(k=>snapshots[c].body.values.find(x=>x.key===k).value===true));
 if(!allowed){row.status='SNAPSHOT_DENIED';row.doneMs=performance.now()-start;row.latencyMs=row.doneMs-req.arrivalMs;return {...row,...stats};}
 await s.tx('V','Approve',ns,req.id,target,req.newValue,snapshots);
 const ap=await s.receipt('V',ns,req.id,'approval'),p=ap.body.p;
 row.approvalTx=ap.body.txid;row.approvalMs=performance.now()-start;
 if(req.readyDelayMs)await sleep(req.readyDelayMs);
 const prepared={};
 for(const c of ['C','M'])prepared[c]=await prepare(s,ap,c,stats);
 row.preparedMs=performance.now()-start;row.prepareTx=['C','M'].map(c=>prepared[c].body.txid);
 await s.tx('V','Seal',ns,req.id,prepared);
 const seal=await s.receipt('V',ns,req.id,'seal');
 row.sealTx=seal.body.txid;row.seal=seal.body;
 let before=null,after=null;
 if(seal.body.status==='SEALED'){
  before=await guardSnapshot(s,p);lockAudit(p,seal.body,before);
 }
 const requested=seal.body.status==='SEALED'?'COMMIT':'ABORT';
 await s.tx(target.channel,'Decide',ap,seal,requested);
 const out=await s.receipt(target.channel,ns,req.id,'outcome');
 row.decisionMs=performance.now()-start;row.outcome=out.body;
 assert.equal(out.body.status,requested,'terminal status changed');
 if(out.body.status==='COMMIT'){
  assert.equal(out.body.effectVersion,p.target.expected+1,'incorrect target CAS version');
  after=await guardSnapshot(s,p);lockAudit(p,seal.body,after);
  row.auditBefore=before;row.auditAfter=after;row.effectAudit='PASS';
 }else row.effectAudit='NOT_APPLICABLE';
 if(req.duplicate){
  await s.tx(target.channel,'Decide',ap,seal,requested);
  const replay=await s.receipt(target.channel,ns,req.id,'outcome');
  assert.equal(replay.body.txid,out.body.txid,'duplicate outcome mismatch');
  assert.equal(replay.body.effectVersion,out.body.effectVersion,'duplicate version mismatch');row.replayAudit='PASS';
 }
 const pairs=await Promise.all(['C','M'].map(async c=>{await s.tx(c,'Close',ap,out);return [c,await s.receipt(c,ns,req.id,'closed')];}));
 const closures=Object.fromEntries(pairs);row.closureTx=['C','M'].map(c=>closures[c].body.txid);
 await s.tx('V','Complete',ns,req.id,out,closures);
 const done=await s.receipt('V',ns,req.id,'complete');assert.equal(done.body.status,requested);row.completeTx=done.body.txid;
 row.status=out.body.status==='COMMIT'?'COMMIT':seal.body.reason;
 row.doneMs=performance.now()-start;row.latencyMs=row.doneMs-req.arrivalMs;
 return {...row,...stats};
}
async function executeUpdate(s,ns,req,start){
 const startMs=performance.now()-start,limit=performance.now()+WAIT_LIMIT_MS;
 let polls=0,busyTx=0;
 while(performance.now()<limit){
  const ready=await s.query(req.channel,'CanUpdate',ns,req.id,req.key,req.toggle);
  if(ready.status==='BUSY'){polls++;await sleep(POLL_MS);continue;}
  const u=await s.tx(req.channel,'Update',ns,req.id,req.key,req.toggle);
  if(u.status==='BUSY'){busyTx++;await sleep(POLL_MS);continue;}
  const proof=await s.receipt(req.channel,ns,req.id,'update');assert.equal(proof.body.status,'UPDATED');const doneMs=performance.now()-start;
  return {...req,ns,startMs,doneMs,waitMs:doneMs-req.arrivalMs,polls,busyTx,version:proof.body.v,value:proof.body.value,txid:proof.body.txid,status:'UPDATED'};
 }
 throw Error('update wait budget exceeded for '+req.id);
}
async function workers(s,items,limit,start,ctx,execute,out,rows,stop){
 let next=0;
 const runner=async()=>{
  while(next<items.length&&!stop.error){
   const item=items[next++];
   await sleep(start+item.arrivalMs-performance.now());if(stop.error)return;
   try{
    const result=await s.context({...ctx,item:item.id},()=>execute(item));
    rows.push(result);append(out,result);
   }catch(e){stop.error=stop.error||e;append(out,{ns:ctx.ns,id:item.id,status:'ERROR',message:String(e.stack||e)});return;}
  }
 };
 await Promise.all(Array.from({length:limit},runner));
}
function pct(list,q){if(!list.length)return null;const a=list.slice().sort((x,y)=>x-y);const v=(a.length-1)*q,i=Math.floor(v);return a[i]+(a[Math.min(i+1,a.length-1)]-a[i])*(v-i);}
function avg(a){return a.length?a.reduce((s,x)=>s+x,0)/a.length:null;}
async function runRound(s,dir,entry,trace,ns,opts={}){
 fs.mkdirSync(dir,{recursive:true});
 const spec={mode:entry.mode,policies:trace.policies,targets:trace.targets,rules:trace.rules};
 const manifest={...entry,ns,traceHash:hash(trace),specHash:hash(spec),trace,proposalWorkers:4,updateWorkers:1};
 fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest,null,2));
 const ctx={ns,scenario:entry.scenario,seed:entry.seed,method:entry.mode};
 const startSetup=performance.now();
 await s.context({...ctx,phase:'setup'},async()=>{await Promise.all(['C','M'].map(c=>s.tx(c,'SeedRound',ns,spec)));await s.tx('V','RegisterRound',ns,spec);});
 const setupMs=performance.now()-startSetup,start=performance.now()+100;
 const proposals=[],updates=[],stop={error:null};
 await Promise.all([
  workers(s,trace.requests,4,start,{...ctx,phase:'proposal'},r=>executeProposal(s,ns,spec,r,start),path.join(dir,'proposals.ndjson'),proposals,stop),
  workers(s,trace.updates,1,start,{...ctx,phase:'update'},r=>executeUpdate(s,ns,r,start),path.join(dir,'updates.ndjson'),updates,stop)
 ]);
 if(stop.error)throw stop.error;
 assert.equal(proposals.length,trace.requests.length);assert.equal(updates.length,trace.updates.length);
 const committed=proposals.filter(r=>r.status==='COMMIT'),approved=proposals.filter(r=>!!r.approvalTx);
 const last=Math.max(...proposals.map(r=>r.doneMs),...updates.map(r=>r.doneMs),0);
 const failures=proposals.filter(r=>r.status==='LIVE_REJECT'||r.status==='TARGET_REJECT');
 // Independent terminal-state checks after the measured interval.
 const finalAudit=await s.context({...ctx,phase:'audit'},async()=>{
  const inventory={};const versionOK=[];
  for(const c of ['C','M']){
   const assets=await Promise.all([...spec.policies[c],...spec.targets[c]].map(async k=>[k,await s.query(c,'GetAsset',ns,k)]));
   inventory[c]=Object.fromEntries(assets);
   for(const [k,a] of assets){
    assert.equal(a.writer,null,'remaining writer '+c+':'+k);assert.equal(a.readers.length,0,'remaining readers '+c+':'+k);
    const expected=a.kind==='TARGET'?committed.filter(r=>r.target.channel===c&&r.target.key===k).length:updates.filter(r=>r.channel===c&&r.key===k).length;
    assert.equal(a.v,expected,'version/unique effect disagreement '+c+':'+k);
    if(a.kind==='POLICY'){const toggles=updates.filter(r=>r.channel===c&&r.key===k&&r.toggle).length;assert.equal(a.value,toggles%2===0,'policy parity mismatch');}
    versionOK.push(c+':'+k);
   }
  }
  return {allAssets:versionOK.length,versionOK:true,locksCleared:true,inventory};
 });
 const lat=committed.map(r=>r.latencyMs),decisionLat=committed.map(r=>r.decisionMs-r.arrivalMs),wait=updates.map(r=>r.waitMs);
 const summary={status:'PASS',...entry,method:entry.mode,ns,traceHash:hash(trace),offered:proposals.length,approved:approved.length,committed:committed.length,
  snapshotDenied:proposals.filter(r=>r.status==='SNAPSHOT_DENIED').length,liveRejected:proposals.filter(r=>r.status==='LIVE_REJECT').length,targetRejected:proposals.filter(r=>r.status==='TARGET_REJECT').length,
  completedWithSeal:approved.length,updates:updates.length,duplicateRequests:proposals.filter(r=>r.replayAudit==='PASS').length,effectAuditsPassed:committed.filter(r=>r.effectAudit==='PASS').length,
  finalAudit:{allAssets:finalAudit.allAssets,versionOK:finalAudit.versionOK,locksCleared:finalAudit.locksCleared},setupMs,elapsedMs:last,
  committedFraction:committed.length/proposals.length,conditionalCommitFraction:approved.length?committed.length/approved.length:null,goodputPerSec:last?committed.length/(last/1000):0,
  meanLatencyMs:avg(lat),p50LatencyMs:pct(lat,.5),p95LatencyMs:pct(lat,.95),p99LatencyMs:pct(lat,.99),
  decisionP50Ms:pct(decisionLat,.5),decisionP95Ms:pct(decisionLat,.95),
  meanUpdateWaitMs:avg(wait),p95UpdateWaitMs:pct(wait,.95),
  meanVersionChecks:avg(approved.map(r=>r.seal.checks)),meanSemanticRechecks:avg(approved.map(r=>r.seal.reevals)),
  preparePolls:proposals.reduce((x,r)=>x+r.preparePolls,0),prepareBusyTx:proposals.reduce((x,r)=>x+r.prepareBusyTx,0),
  updatePolls:updates.reduce((x,r)=>x+r.polls,0),updateBusyTx:updates.reduce((x,r)=>x+r.busyTx,0)};
 assert.equal(summary.committed+summary.snapshotDenied+summary.liveRejected+summary.targetRejected,summary.offered,'unaccounted proposal');
 assert.equal(summary.effectAuditsPassed,summary.committed);
 fs.writeFileSync(path.join(dir,'final_audit.json'),JSON.stringify(finalAudit,null,2));
 fs.writeFileSync(path.join(dir,'summary.json'),JSON.stringify(summary,null,2));
 return summary;
}
module.exports={runRound,executeProposal,executeUpdate,lockAudit};
