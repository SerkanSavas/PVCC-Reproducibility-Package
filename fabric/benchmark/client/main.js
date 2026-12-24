'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFile}=require('node:child_process');
const {Transport,runtime}=require('./transport');
const {runRound}=require('./lab');
const {scopeAudit}=require('./scope_audit');
const {schedule,trace}=require('./trace');
const {hash}=require('../chaincode/core');
const mode=process.argv[2];if(!['pilot','full'].includes(mode)){console.error('Usage: node main.js pilot|full');process.exit(2);}
const pilot=mode==='pilot',root=path.join(runtime,mode),plan=schedule(pilot);fs.mkdirSync(root,{recursive:true});
const planFile=path.join(root,'plan.json');const planMeta={version:1,mode,entries:plan,traceHashes:plan.map(e=>hash(trace(e.scenario,e.seed,pilot))),workers:4,updateWorkers:1};
if(fs.existsSync(planFile)){
 const old=JSON.parse(fs.readFileSync(planFile));if(hash(old)!==hash(planMeta))throw Error('existing plan differs; do not mix versions');
}else fs.writeFileSync(planFile,JSON.stringify(planMeta,null,2));
let s,monitor,active=null,pendingMonitor=false;
function startMonitor(){
 monitor=setInterval(()=>{
  if(!active||pendingMonitor)return;
  const context={...active};pendingMonitor=true;
  execFile('docker',['stats','--no-stream','--format','{{json .}}'],{timeout:10000,maxBuffer:1024*1024},(err,stdout)=>{
   pendingMonitor=false;
   if(err){fs.appendFileSync(path.join(root,'resources.ndjson'),JSON.stringify({utc:new Date().toISOString(),...context,error:String(err.message)})+'\n');return;}
   for(const line of stdout.trim().split('\n')){if(!line)continue;try{fs.appendFileSync(path.join(root,'resources.ndjson'),JSON.stringify({utc:new Date().toISOString(),...context,stat:JSON.parse(line)})+'\n');}catch{}}
  });
 },15000);monitor.unref();
}
function completed(entry,index){
 const folder=path.join(root,'rounds',String(index+1).padStart(3,'0')+'_'+entry.scenario+'_'+entry.seed+'_'+entry.mode);
 const file=path.join(folder,'summary.json');
 if(fs.existsSync(file)){
  const x=JSON.parse(fs.readFileSync(file));if(x.status==='PASS'&&x.traceHash===planMeta.traceHashes[index]&&x.method===entry.mode)return {folder,summary:x};
  throw Error('round summary mismatch: '+folder);
 }
 return {folder,summary:null};
}
function csv(records){
 const fields=['scenario','seed','method','ns','traceHash','offered','approved','committed','snapshotDenied','liveRejected','targetRejected','updates','duplicateRequests','effectAuditsPassed','elapsedMs','committedFraction','conditionalCommitFraction','goodputPerSec','meanLatencyMs','p50LatencyMs','p95LatencyMs','p99LatencyMs','decisionP50Ms','decisionP95Ms','meanUpdateWaitMs','p95UpdateWaitMs','meanVersionChecks','meanSemanticRechecks','preparePolls','prepareBusyTx','updatePolls','updateBusyTx'];
 return fields.join(',')+'\n'+records.map(r=>fields.map(f=>r[f]??'').join(',')).join('\n')+'\n';
}
async function main(){
 s=new Transport(root);
 await s.context({phase:'configure'},()=>s.configure());
 if(pilot)await scopeAudit(s,root);
 startMonitor();
 const summaries=[];const start=performance.now();
 for(let i=0;i<plan.length;i++){
  const e=plan[i],{folder,summary}=completed(e,i);
  if(summary){console.log('SKIP completed',i+1,e.scenario,e.seed,e.mode);summaries.push(summary);continue;}
  if(fs.existsSync(folder))fs.renameSync(folder,folder+'.incomplete_'+Date.now());
  const ns='b'+Date.now().toString(36)+crypto.randomBytes(4).toString('hex');
  active={ns,...e};console.log('ROUND',i+1+'/'+plan.length,e.scenario,'seed='+e.seed,e.mode,'ns='+ns);
  try{
   const result=await runRound(s,folder,e,trace(e.scenario,e.seed,pilot),ns);
   summaries.push(result);fs.writeFileSync(path.join(root,'summary.csv'),csv(summaries));
   console.log('PASS',i+1+'/'+plan.length,'commit='+result.committed+'/'+result.offered,'approved='+result.approved,'goodput='+result.goodputPerSec.toFixed(3),'time='+Math.round(result.elapsedMs/1000)+'s','session elapsed='+Math.round((performance.now()-start)/60000)+'min');
  }catch(err){fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'ERROR.txt'),String(err.stack||err));throw err;}
  finally{active=null;}
 }
 fs.writeFileSync(path.join(root,'summary.csv'),csv(summaries));
 const complete={status:'PASS',rounds:plan.length,mode,proposals:summaries.reduce((a,b)=>a+b.offered,0),committed:summaries.reduce((a,b)=>a+b.committed,0),date:new Date().toISOString(),planHash:hash(planMeta)};
 fs.writeFileSync(path.join(root,'complete.json'),JSON.stringify(complete,null,2));console.log(pilot?'PILOT_BENCHMARK_OK':'FULL_BENCHMARK_OK',JSON.stringify(complete));
}
main().catch(e=>{console.error('BENCHMARK_STOPPED',e.stack||e);process.exitCode=1;}).finally(()=>{if(monitor)clearInterval(monitor);if(s)s.close();});
