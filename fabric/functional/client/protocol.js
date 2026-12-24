'use strict';
const crypto=require('node:crypto');
const {canon,manifest}=require('../chaincode/core');
function need(ok,msg){if(!ok)throw Error(msg);}
class Protocol {
  sign(c,body){
    need(body.issuer===c,'attestor/domain mismatch');
    return {body,sig:crypto.sign(null,Buffer.from(canon(body)),this.attestors.priv[c]).toString('base64')};
  }
  // Receipt is a lab attestation of the exact committed peer state. Not a
  // cryptographic Fabric block proof, and not a multi-attestor quorum.
  async receipt(c,kind,...ids){
    const r=await this.query(c,'GetRecord',kind,...ids);
    need(r&&r.kind===kind&&r.issuer===c&&r.txid,'missing committed record '+kind);
    return this.sign(c,r);
  }
  async snapshot(c,attempt,key){
    const x=await this.query(c,'GetAsset',key);
    return this.sign(c,{issuer:c,kind:'snapshot',attempt,key,assetKind:x.kind,v:x.v,value:x.value});
  }
  async configure(){for(const c of ['M','C','V'])await this.tx(c,'Configure',this.attestors.keys);}
  async register(target,reads){
    const sort=reads.slice().sort((a,b)=>a.channel+':'+a.key<b.channel+':'+b.key?-1:a.channel+':'+a.key>b.channel+':'+b.key?1:0);
    await this.tx('V','RegisterRule',target,sort);return sort;
  }
  async approve(attempt,target,reads,newVal){
    const sort=reads.slice().sort((a,b)=>a.channel+':'+a.key<b.channel+':'+b.key?-1:a.channel+':'+a.key>b.channel+':'+b.key?1:0);
    const snap=await Promise.all(sort.map(r=>this.snapshot(r.channel,attempt,r.key)));
    const ts=await this.snapshot(target.channel,attempt,target.key);
    await this.tx('V','Approve',attempt,target,newVal,snap,ts);
    return this.receipt('V','approval',attempt);
  }
  async reserve(ap,r){
    const res=await this.tx(r.channel,'Reserve',ap,r.key,r.mode);
    if(res.status==='BUSY')return null;
    return this.receipt(r.channel,'reservation',ap.body.attempt,r.key);
  }
  async prepare(ap){
    const receipts=[];for(const r of manifest(ap.body.p)){
      const rec=await this.reserve(ap,r);if(!rec)return null;receipts.push(rec);
    }
    return receipts;
  }
  async seal(ap,rs){
    need(rs,'not prepared');
    await this.tx('V','Seal',ap.body.attempt,rs);
    return this.receipt('V','seal',ap.body.attempt);
  }
  async decide(ap,status,se=null){
    const c=ap.body.p.target.channel;
    await this.tx(c,'Decide',ap,status,se);
    return this.receipt(c,'outcome',ap.body.attempt);
  }
  async finish(ap,out){
    const cs=[...new Set(manifest(ap.body.p).map(r=>r.channel))].sort();
    const proofs=[];for(const c of cs){
      await this.tx(c,'Close',ap,out);
      proofs.push(await this.receipt(c,'closed',ap.body.attempt));
    }
    await this.tx('V','Complete',ap.body.attempt,out,proofs);
    return (await this.receipt('V','complete',ap.body.attempt)).body;
  }
  async recover(attempt){
    const ap=await this.receipt('V','approval',attempt),c=ap.body.p.target.channel;
    const existing=await this.query(c,'GetRecord','outcome',attempt);
    if(existing)return this.finish(ap,await this.receipt(c,'outcome',attempt));
    const rs=await this.prepare(ap);if(!rs)return null;
    const seal=await this.seal(ap,rs);
    const out=await this.decide(ap,seal.body.status==='SEALED'?'COMMIT':'ABORT',seal);
    return this.finish(ap,out);
  }
}
module.exports={Protocol,need,manifest};
