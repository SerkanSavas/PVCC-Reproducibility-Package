'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const grpc=require('@grpc/grpc-js');
const {connect,signers,hash:gHash}=require('@hyperledger/fabric-gateway');
const {canon,CHANNELS}=require('../chaincode/core');
const {AsyncLocalStorage}=require('node:async_hooks');
const ROOT=path.resolve(__dirname,'..'),runtime=path.join(ROOT,'runtime');
const NET=path.join(process.env.FABRIC_SAMPLES||path.join(process.env.HOME,'research/pvcc/fabric-samples'),'test-network');
const ports={M:7051,C:9051,V:11051},orgs={M:1,C:2,V:3};
const decode=b=>JSON.parse(Buffer.from(b).toString());
const sleep=ms=>new Promise(r=>setTimeout(r,Math.max(0,ms)));
function need(ok,msg){if(!ok)throw Error(msg);}
function one(dir){const files=fs.readdirSync(dir).filter(x=>!x.startsWith('.'));need(files.length===1,'ambiguous identity in '+dir);return path.join(dir,files[0]);}
function attestors(){
 const d=path.join(runtime,'private-attestors');fs.mkdirSync(d,{recursive:true,mode:0o700});const keys={},priv={};
 for(const c of ['C','M','V']){
  const n=path.join(d,c+'.pem');if(!fs.existsSync(n)){const p=crypto.generateKeyPairSync('ed25519');fs.writeFileSync(n,p.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600,flag:'wx'});}
  priv[c]=crypto.createPrivateKey(fs.readFileSync(n));keys[c]=crypto.createPublicKey(priv[c]).export({type:'spki',format:'pem'}).toString();
 }
 return {keys,priv};
}
class Transport{
 constructor(logdir){
  fs.mkdirSync(logdir,{recursive:true});this.log=path.join(logdir,'transactions.ndjson');this.ctx=new AsyncLocalStorage();this.connections={};this.attestors=attestors();this.roundCounts={};
  for(const c of ['C','M','V']){
   const n=orgs[c],host='peer0.org'+n+'.example.com',org=path.join(NET,'organizations/peerOrganizations','org'+n+'.example.com'),msp=path.join(org,'users/Admin@org'+n+'.example.com/msp');
   const client=new grpc.Client('localhost:'+ports[c],grpc.credentials.createSsl(fs.readFileSync(path.join(org,'peers',host,'tls/ca.crt'))),{'grpc.ssl_target_name_override':host});
   const gateway=connect({client,identity:{mspId:'Org'+n+'MSP',credentials:fs.readFileSync(one(path.join(msp,'signcerts')))},signer:signers.newPrivateKeySigner(crypto.createPrivateKey(fs.readFileSync(one(path.join(msp,'keystore'))))),hash:gHash.sha256,
     evaluateOptions:()=>({deadline:Date.now()+20000}),endorseOptions:()=>({deadline:Date.now()+30000}),submitOptions:()=>({deadline:Date.now()+30000}),commitStatusOptions:()=>({deadline:Date.now()+60000})});
   this.connections[c]={client,gateway,contract:gateway.getNetwork(CHANNELS[c]).getContract('pvccbench')};
  }
 }
 context(ctx,fn){return this.ctx.run(ctx,fn);}
 audit(r){fs.appendFileSync(this.log,JSON.stringify({utc:new Date().toISOString(),...(this.ctx.getStore()||{}),...r})+'\n');}
 async query(c,f,...args){
  const start=performance.now();
  try{const v=decode(await this.connections[c].contract.evaluateTransaction(f,...args.map(canon)));this.audit({op:'evaluate',domain:c,f,ms:performance.now()-start,success:true});return v;}
  catch(e){this.audit({op:'evaluate',domain:c,f,ms:performance.now()-start,success:false,error:String(e.message),details:e.details||[]});throw e;}
 }
 // Retry only explicit INVALID MVCC conflict. An unknown submit/commit failure is
 // fatal and never silently treated as a semantic rejection or successful effect.
 async tx(c,f,...args){
  for(let retry=0;retry<12;retry++){
   let txid=null,status=null;const start=performance.now();
   try{
    const t=await this.connections[c].contract.submitAsync(f,{arguments:args.map(canon)});txid=t.getTransactionId();status=await t.getStatus();
    this.audit({op:'submit',domain:c,f,txid,valid:status.successful,validationCode:status.code,block:String(status.blockNumber),retry,ms:performance.now()-start});
    if(status.successful)return decode(t.getResult());
    if(Number(status.code)!==11)throw Error('INVALID_COMMIT '+txid+' code='+status.code);
    if(retry===11)throw Error('MVCC retry budget exhausted: '+f);
   }catch(e){
    if(!status)this.audit({op:'submit',domain:c,f,txid,valid:null,error:String(e.message),details:e.details||[],retry,ms:performance.now()-start});
    const text=String(e.message)+' '+JSON.stringify(e.details||[]);
    // Retry only an explicit pre-order endorsement mismatch (peer snapshots
    // may differ during concurrency); unknown transport outcome stays fatal.
    if(txid===null&&/failed to (?:endorse|collect enough transaction endorsements)/i.test(text)&&/proposal\s*response\s*payloads\s+do\s+not\s+match|endorsement response mismatch/i.test(text)&&retry<11){await sleep(150+retry*100);continue;}
    throw e;
   }
   await sleep(150+retry*100);
  }
  throw Error('unreachable');
 }
 async configure(){for(const c of ['C','M','V'])await this.tx(c,'Configure',this.attestors.keys);}
 sign(c,body){need(body.issuer===c,'attestor issuer');return {body,sig:crypto.sign(null,Buffer.from(canon(body)),this.attestors.priv[c]).toString('base64')};}
 async receipt(c,ns,attempt,kind){const r=await this.query(c,'GetRecord',ns,attempt,kind);need(r&&r.issuer===c&&r.kind===kind&&r.txid,'missing committed record '+kind);return this.sign(c,r);}
 async snapshot(c,ns,attempt,keys){const values=await this.query(c,'Snapshot',ns,keys);return this.sign(c,{issuer:c,kind:'snapshot',ns,attempt,values});}
 close(){for(const {client,gateway} of Object.values(this.connections)){gateway.close();client.close();}}
}
module.exports={Transport,runtime,sleep,need};
