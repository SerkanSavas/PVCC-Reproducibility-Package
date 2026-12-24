'use strict';
const shim=require('fabric-shim');
const {invoke,canon}=require('./core');
class PVCC {
  async Init(){return shim.success();}
  async Invoke(stub){
    try{
      const {fcn,params}=stub.getFunctionAndParameters();
      const client=new shim.ClientIdentity(stub);
      const ret=await invoke(stub,{msp:client.getMSPID(),id:client.getID()},fcn,params);
      return shim.success(Buffer.from(canon(ret)));
    }catch(e){return shim.error(String(e.message||e));}
  }
}
shim.start(new PVCC());
