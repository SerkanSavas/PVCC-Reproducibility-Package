'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {Session,runtime}=require('./session');
const {runSuite}=require('./suite');
const runId='r'+Date.now().toString(36)+crypto.randomBytes(3).toString('hex');
let current;
const summary={runId,kind:'REAL_FABRIC_FUNCTIONAL',started:new Date().toISOString(),tests:[]};
const file=path.join(runtime,'functional_'+runId+'.json');
function save(){fs.writeFileSync(file,JSON.stringify(summary,null,2));}
async function main(){
  current=new Session();
  await current.configure();
  const r=await runSuite(current,async old=>{old.close();current=new Session();return current;},runId,result=>{
    summary.tests.push(result);console.log(result.status,result.name,result.wallMs+' ms');save();
  });
  current=r.session;
  summary.finished=new Date().toISOString();summary.status='PASS';save();
  console.log('FUNCTIONAL_TESTS_OK',summary.tests.length,'/11',file);
}
main().catch(e=>{summary.status='FAIL';summary.error=String(e.stack||e);summary.finished=new Date().toISOString();save();console.error(summary.error);process.exitCode=1;}).finally(()=>{if(current)current.close();});
