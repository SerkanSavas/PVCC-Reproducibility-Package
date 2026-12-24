'use strict';
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const grpc=require('@grpc/grpc-js');
const {connect,signers,hash:gHash}=require('@hyperledger/fabric-gateway');
const {canon,CHANNELS}=require('../chaincode/core');
const {Protocol,need,manifest}=require('./protocol');
const ROOT=path.resolve(__dirname,'..');
const NET=process.env.FABRIC_SAMPLES?path.join(process.env.FABRIC_SAMPLES,'test-network'):path.join(process.env.HOME,'research/pvcc/fabric-samples/test-network');
const runtime=path.join(ROOT,'runtime');
const ports={M:7051,C:9051,V:11051}, orgs={M:1,C:2,V:3};
const decode=b=>JSON.parse(Buffer.from(b).toString());
function privateFile(dir){const arr=fs.readdirSync(dir).filter(f=>!f.startsWith('.'));need(arr.length===1,'ambiguous identity key in '+dir);return path.join(dir,arr[0]);}
function getAttestors(){
  const dir=path.join(runtime,'private-attestors');fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const keys={},priv={};
  for(const c of ['M','C','V']){
    const name=path.join(dir,c+'.pem');
    if(!fs.existsSync(name)){
      const pair=crypto.generateKeyPairSync('ed25519');
      fs.writeFileSync(name,pair.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600,flag:'wx'});
    }
    priv[c]=crypto.createPrivateKey(fs.readFileSync(name));
    keys[c]=crypto.createPublicKey(priv[c]).export({type:'spki',format:'pem'}).toString();
  }
  return {keys,priv};
}
class Session extends Protocol{
  constructor(){
    super();
    fs.mkdirSync(runtime,{recursive:true});
    this.log=path.join(runtime,'transactions.ndjson');this.connections={};this.attestors=getAttestors();
    for(const c of ['M','C','V']){
      const n=orgs[c], host='peer0.org'+n+'.example.com';
      const org=path.join(NET,'organizations/peerOrganizations','org'+n+'.example.com');
      const msp=path.join(org,'users/Admin@org'+n+'.example.com/msp');
      const credentials=grpc.credentials.createSsl(fs.readFileSync(path.join(org,'peers',host,'tls/ca.crt')));
      const client=new grpc.Client('localhost:'+ports[c],credentials,{'grpc.ssl_target_name_override':host});
      const identity={mspId:'Org'+n+'MSP',credentials:fs.readFileSync(privateFile(path.join(msp,'signcerts')))};
      const signer=signers.newPrivateKeySigner(crypto.createPrivateKey(fs.readFileSync(privateFile(path.join(msp,'keystore')))));
      const gateway=connect({client,identity,signer,hash:gHash.sha256,
        evaluateOptions:()=>({deadline:Date.now()+15000}),
        endorseOptions:()=>({deadline:Date.now()+30000}),
        submitOptions:()=>({deadline:Date.now()+30000}),
        commitStatusOptions:()=>({deadline:Date.now()+60000})});
      this.connections[c]={client,gateway,contract:gateway.getNetwork(CHANNELS[c]).getContract('pvcc')};
    }
  }
  audit(row){fs.appendFileSync(this.log,JSON.stringify({utc:new Date().toISOString(),...row})+'\n');}
  async query(c,f,...args){return decode(await this.connections[c].contract.evaluateTransaction(f,...args.map(canon)));}
  async tx(c,f,...args){
    let txid=null;const start=performance.now();let status=null;
    try{
      const t=await this.connections[c].contract.submitAsync(f,{arguments:args.map(canon)});
      txid=t.getTransactionId();
      status=await t.getStatus();
      this.audit({channel:CHANNELS[c],function:f,txid,committed:status.successful,validationCode:status.code,block:String(status.blockNumber),durationMs:performance.now()-start});
      need(status.successful,'INVALID_COMMIT '+txid+' code='+status.code);
      return decode(t.getResult());
    }catch(e){
      if(!status)this.audit({channel:CHANNELS[c],function:f,txid,committed:null,error:String(e.message),details:e.details||[],durationMs:performance.now()-start});
      throw e;
    }
  }
  close(){for(const {client,gateway} of Object.values(this.connections)){gateway.close();client.close();}}
}
module.exports={Session,runtime,manifest,need};
