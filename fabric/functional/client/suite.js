'use strict';
const assert=require('node:assert/strict');
const {manifest}=require('../chaincode/core');
async function runSuite(session,reconnect,runId,onResult=()=>{}){
  let s=session;
  const key=x=>runId+'_'+x, guard=(c,k)=>({channel:c,key:k});
  const results=[];
  async function rejects(fn,expected){
    await assert.rejects(fn,e=>{
      // An unavailable network is NOT evidence of an intended rejection.
      const detail=JSON.stringify(e.details||[]);
      return (String(e.message)+' '+detail).includes(expected);
    },'Expected chaincode rejection: '+expected);
  }
  async function test(name,fn){
    const start=performance.now();
    try{await fn();const r={name,status:'PASS',wallMs:Math.round(performance.now()-start)};results.push(r);onResult(r);}
    catch(e){const r={name,status:'FAIL',error:String(e.stack||e),wallMs:Math.round(performance.now()-start)};results.push(r);onResult(r);throw e;}
  }
  async function fixture(tag){
    const target={channel:'C',key:key(tag+'_t')},reads=[guard('M',key(tag+'_m')),guard('C',key(tag+'_c'))];
    for(const r of reads)await s.tx(r.channel,'Seed',r.key,'POLICY',true);
    await s.tx(target.channel,'Seed',target.key,'TARGET',0);
    return {target,reads:await s.register(target,reads)};
  }
  async function approve(tag,fixture,value=1){return s.approve(key(tag),fixture.target,fixture.reads,value);}
  async function complete(ap){
    const rs=await s.prepare(ap);assert.ok(rs,'unexpected reservation contention');
    const seal=await s.seal(ap,rs);
    const out=await s.decide(ap,seal.body.status==='SEALED'?'COMMIT':'ABORT',seal);
    const done=await s.finish(ap,out);
    return {seal,out,done};
  }
  async function checkTarget(f,v,value){
    const x=await s.query(f.target.channel,'GetAsset',f.target.key);
    assert.equal(x.v,v);assert.equal(x.value,value);assert.equal(x.writer,null);
  }
  async function checkClean(f){
    for(const r of f.reads){const x=await s.query(r.channel,'GetAsset',r.key);assert.equal(x.readers.length,0);assert.equal(x.writer,null);}
  }
  await test('stable_commit_and_idempotent_replay',async()=>{
    const f=await fixture('stable'),ap=await approve('stable',f,7);
    const {seal,out,done}=await complete(ap);assert.equal(done.status,'COMMIT');assert.equal(seal.body.changed,0);
    const replay=await s.decide(ap,'COMMIT',seal);assert.equal(replay.body.txid,out.body.txid);
    await s.finish(ap,replay);await checkTarget(f,1,7);await checkClean(f);
  });
  await test('revocation_after_approval_aborts',async()=>{
    const f=await fixture('revoke'),ap=await approve('revoke',f);
    const r=f.reads[0];assert.equal((await s.tx(r.channel,'PolicyUpdate',r.key,false)).status,'UPDATED');
    const {seal,done}=await complete(ap);assert.equal(seal.body.status,'REJECTED');assert.equal(done.status,'ABORT');
    await checkTarget(f,0,0);await checkClean(f);
  });
  await test('benign_version_drift_revalidated',async()=>{
    const f=await fixture('benign'),ap=await approve('benign',f);
    const r=f.reads[0];assert.equal((await s.tx(r.channel,'PolicyUpdate',r.key,true)).status,'UPDATED');
    const {seal,done}=await complete(ap);assert.equal(seal.body.changed,1);assert.equal(done.status,'COMMIT');await checkTarget(f,1,1);
  });
  await test('incomplete_seal_and_early_release_rejected',async()=>{
    const f=await fixture('early'),ap=await approve('early',f);
    const rs=await s.prepare(ap);assert.ok(rs);
    await rejects(()=>s.seal(ap,rs.slice(0,1)),'incomplete reservations');
    await rejects(()=>s.decide(ap,'COMMIT',null),'missing receipt');
    const c=manifest(ap.body.p)[0].channel;
    // Fabric endorsement must reject a nonterminal approval receipt.
    await rejects(()=>s.tx(c,'Close',ap,ap),'wrong receipt type or issuer');
    const r=f.reads[0];assert.equal((await s.tx(r.channel,'PolicyUpdate',r.key,false)).status,'BUSY');
    const seal=await s.seal(ap,rs),out=await s.decide(ap,'COMMIT',seal);await s.finish(ap,out);
    await checkTarget(f,1,1);await checkClean(f);
  });
  await test('partial_reservation_abort_and_late_delivery_fenced',async()=>{
    const f=await fixture('late'),ap=await approve('late',f);
    const m=manifest(ap.body.p);assert.ok(await s.reserve(ap,m[0]));
    const out=await s.decide(ap,'ABORT');assert.equal((await s.finish(ap,out)).status,'ABORT');
    await rejects(()=>s.reserve(ap,m[0]),'closed attempt');
    await checkTarget(f,0,0);await checkClean(f);
  });
  await test('forged_approval_and_outcome_receipts_rejected',async()=>{
    const f=await fixture('forged'),ap=await approve('forged',f),m=manifest(ap.body.p);
    const fake=JSON.parse(JSON.stringify(ap));fake.body.p.target.new=99;
    await rejects(()=>s.reserve(fake,m[0]),'invalid attestation signature');
    const rs=await s.prepare(ap),seal=await s.seal(ap,rs),out=await s.decide(ap,'COMMIT',seal);
    const tampered=JSON.parse(JSON.stringify(out));tampered.body.status='ABORT';
    await rejects(()=>s.tx(m[0].channel,'Close',ap,tampered),'invalid attestation signature');
    await s.finish(ap,out);await checkTarget(f,1,1);
  });
  await test('shared_reads_block_update_until_both_closed',async()=>{
    const f=await fixture('shared');
    const t2={channel:'C',key:key('shared_t2')};await s.tx('C','Seed',t2.key,'TARGET',0);
    const second={target:t2,reads:await s.register(t2,f.reads)};
    const a=await approve('shared_a',f),b=await approve('shared_b',second),ra=await s.prepare(a),rb=await s.prepare(b);
    assert.ok(ra&&rb);const r=f.reads[0];
    assert.equal((await s.query(r.channel,'GetAsset',r.key)).readers.length,2);
    assert.equal((await s.tx(r.channel,'PolicyUpdate',r.key,false)).status,'BUSY');
    const sa=await s.seal(a,ra),oa=await s.decide(a,'COMMIT',sa);await s.finish(a,oa);
    assert.equal((await s.tx(r.channel,'PolicyUpdate',r.key,false)).status,'BUSY');
    const sb=await s.seal(b,rb),ob=await s.decide(b,'COMMIT',sb);await s.finish(b,ob);
    assert.equal((await s.tx(r.channel,'PolicyUpdate',r.key,true)).status,'UPDATED');
    await checkTarget(f,1,1);await checkTarget(second,1,1);await checkClean(f);
  });
  await test('same_target_conflicting_snapshot_rejected',async()=>{
    const f=await fixture('stale'),a=await approve('stale_a',f),b=await approve('stale_b',f,2);
    assert.equal((await complete(a)).done.status,'COMMIT');
    const r=await complete(b);assert.equal(r.seal.body.status,'REJECTED');assert.equal(r.done.status,'ABORT');
    await checkTarget(f,1,1);
  });
  await test('cross_write_conflict_between_policy_targets',async()=>{
    const akey=key('cross_m'),bkey=key('cross_c');
    await s.tx('M','Seed',akey,'POLICY',true);await s.tx('C','Seed',bkey,'POLICY',true);
    const at={channel:'M',key:akey},bt={channel:'C',key:bkey};
    const af={target:at,reads:await s.register(at,[guard('C',bkey)])};
    const bf={target:bt,reads:await s.register(bt,[guard('M',akey)])};
    const a=await approve('cross_a',af,false),b=await approve('cross_b',bf,false);
    const ra=await s.prepare(a);assert.ok(ra);assert.equal(await s.prepare(b),null);
    await s.finish(b,await s.decide(b,'ABORT'));
    const sa=await s.seal(a,ra);await s.finish(a,await s.decide(a,'COMMIT',sa));
    await checkTarget(af,1,false);await checkTarget(bf,0,true);
  });
  await test('recover_after_partial_reserve_with_new_client',async()=>{
    const f=await fixture('recover1'),ap=await approve('recover1',f);
    assert.ok(await s.reserve(ap,manifest(ap.body.p)[0]));
    s=await reconnect(s);
    const done=await s.recover(ap.body.attempt);assert.equal(done.status,'COMMIT');await checkTarget(f,1,1);await checkClean(f);
  });
  await test('recover_after_target_commit_before_release',async()=>{
    const f=await fixture('recover2'),ap=await approve('recover2',f);
    const rs=await s.prepare(ap),se=await s.seal(ap,rs);
    const out=await s.decide(ap,'COMMIT',se);
    assert.equal(out.body.effectVersion,1);
    s=await reconnect(s);
    const done=await s.recover(ap.body.attempt);assert.equal(done.status,'COMMIT');await checkTarget(f,1,1);await checkClean(f);
  });
  return {results,session:s};
}
module.exports={runSuite};
