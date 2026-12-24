'use strict';
// In-memory atomic transaction emulation for deterministic unit testing ONLY.
// Does not demonstrate Fabric MVCC, networking, physical performance or trust.
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const {invoke,canon,CHANNELS,OWNERS}=require('../chaincode/core');
const {Protocol}=require('../client/protocol');
const {runSuite}=require('../client/suite');
class Mock extends Protocol{
  constructor(state,attestors){super();this.state=state||{M:new Map(),C:new Map(),V:new Map()};this.attestors=attestors||{keys:{},priv:{}};
    if(!attestors)for(const c of Object.keys(CHANNELS)){const x=crypto.generateKeyPairSync('ed25519');this.attestors.priv[c]=x.privateKey;this.attestors.keys[c]=x.publicKey.export({type:'spki',format:'pem'}).toString();}
  }
  async call(c,f,args,write){
    const base=this.state[c],next=new Map(base),txid=crypto.randomBytes(16).toString('hex');
    const stub={getChannelID:()=>CHANNELS[c],getTxID:()=>txid,getState:async k=>next.get(k)||Buffer.alloc(0),putState:async(k,v)=>{next.set(k,v);},deleteState:async k=>{next.delete(k);}};
    const out=await invoke(stub,{msp:OWNERS[c],id:'operator-'+c},f,args.map(canon));
    if(write)this.state[c]=next;
    return JSON.parse(canon(out));
  }
  async query(c,f,...a){return this.call(c,f,a,false);}
  async tx(c,f,...a){return this.call(c,f,a,true);}
}
(async()=>{
 const mock=new Mock();await mock.configure();
 const r=await runSuite(mock,async old=>new Mock(old.state,old.attestors),'mock',r=>console.log(r.status,r.name));
 assert.equal(r.results.length,11);assert.ok(r.results.every(x=>x.status==='PASS'));
 console.log('MOCK_TESTS_OK 11/11 (not a Fabric test)');
})().catch(e=>{console.error(e);process.exitCode=1;});
