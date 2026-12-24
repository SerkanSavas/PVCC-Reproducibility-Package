"""Independently recompute the completed-round audit from raw benchmark artifacts.
Uses only exported observations and transaction status records, not peer block proofs.
Usage: python code/audit_fabric.py results/fabric/benchmark/full [output.json]
"""
import json, hashlib, statistics as st, math, sys
from pathlib import Path
from collections import Counter, defaultdict
root=Path(sys.argv[1])
def read(p):return json.loads(p.read_text())
def nd(p):return [json.loads(s) for s in p.read_text().splitlines()] if p.exists() else []
def hash_(obj):return hashlib.sha256(json.dumps(obj,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
def close(a,b):return math.isclose(a,b,rel_tol=1e-9,abs_tol=1e-7)
plan=read(root/'plan.json');complete=read(root/'complete.json')
assert hash_(plan)==complete['planHash']
all_logs=nd(root/'transactions.ndjson')
ids=defaultdict(dict); cls=Counter(); excluded=Counter(); summary=Counter()
completed_ns=set()
for i,e in enumerate(plan['entries'],1):
    d=root/'rounds'/f"{i:03d}_{e['scenario']}_{e['seed']}_{e['mode']}"
    s=read(d/'summary.json')
    assert s['ns'] not in completed_ns
    completed_ns.add(s['ns'])
for r in all_logs:
    ns=r.get('ns')
    if ns not in completed_ns:
        excluded[(ns or 'configure',r['op'],str(r.get('valid')))] += 1
        continue
    if r['op']=='submit':
        cls[str(r['valid'])]+=1
        if r['valid'] is True:
            assert r['txid'] not in ids[ns]
            ids[ns][r['txid']]=r
        elif r['valid'] is False:assert r['validationCode']==11
        else:
            assert r['txid'] is None and any('ProposalResponsePayloads do not match' in t.get('message','') for t in r.get('details',[])),r
    else:assert r['success']
for i,e in enumerate(plan['entries'],1):
    d=root/'rounds'/f"{i:03d}_{e['scenario']}_{e['seed']}_{e['mode']}"
    s=read(d/'summary.json'); m=read(d/'manifest.json'); trace=m['trace']; ns=s['ns']
    assert s['status']=='PASS' and hash_(trace)==m['traceHash']==plan['traceHashes'][i-1]
    assert hash_({'mode':e['mode'],'policies':trace['policies'],'targets':trace['targets'],'rules':trace['rules']})==m['specHash']
    p=nd(d/'proposals.ndjson'); u=nd(d/'updates.ndjson')
    assert len(p)==len(trace['requests'])==16 and len(u)==len(trace['updates'])
    assert len(set(x['id'] for x in p))==len(p) and len(set(x['id'] for x in u))==len(u)
    terminal=Counter()
    def ledger_tx(tid,fn,domain,item):
        r=ids[ns][tid]; assert (r['f'],r['domain'],r['item'])==(fn,domain,item),(r,fn,domain,item)
    for x in p:
        req=next(r for r in trace['requests'] if r['id']==x['id'])
        assert all(x[k]==v for k,v in req.items())
        assert x['ns']==ns and x['method']==e['mode']
        terminal[x['status']]+=1
        c=x['target']['channel']; t=x['target']['key']; rules=trace['rules'][c+':'+t]
        snap=x['approvalEvidence']
        allowed=all(next(z for z in snap[ch] if z['key']==k)['value'] is True for ch in ('C','M') for k in rules[ch])
        assert allowed==(x['status']!='SNAPSHOT_DENIED')
        if not allowed:continue
        ledger_tx(x['approvalTx'],'Approve','V',x['id'])
        for ch,tid in zip(('C','M'),x['prepareTx']):ledger_tx(tid,'Prepare',ch,x['id'])
        ledger_tx(x['sealTx'],'Seal','V',x['id'])
        ledger_tx(x['outcome']['txid'],'Decide',c,x['id'])
        for ch,tid in zip(('C','M'),x['closureTx']):ledger_tx(tid,'Close',ch,x['id'])
        ledger_tx(x['completeTx'],'Complete','V',x['id'])
        assert x['seal']['checks']==(24 if e['mode'].endswith('full') else 2*trace['cfg']['guards'])
        assert x['outcome']['attempt']==x['id'] and x['outcome']['ns']==ns and x['outcome']['target']==t
        assert x['seal']['h']==x['outcome']['h']
        if x['duplicate']:assert x['replayAudit']=='PASS'; summary['replays']+=1
        if x['status']=='COMMIT':
            assert x['effectAudit']=='PASS' and x['outcome']['status']=='COMMIT'
            expected=next(z for z in snap[c] if z['key']==t)['v']
            assert x['outcome']['effectVersion']==expected+1
            for ch in ('C','M'):
                evidence=x['seal']['guardEvidence'][ch]
                assert set(z['key'] for z in evidence)==set(rules[ch])
                for z in evidence:
                    assert z['allowed'] is True and z['value'] is True
                    for side in ('auditBefore','auditAfter'):
                        a=next(v for v in x[side][ch] if v['key']==z['key'])
                        assert a['v']==z['v'] and a['value'] is True
            summary['effect_guard_checks']+=1
        else:assert x['outcome']['status']=='ABORT' and x['status'] in ('LIVE_REJECT','TARGET_REJECT')
    for x in u:
        req=next(r for r in trace['updates'] if r['id']==x['id'])
        assert all(x[k]==v for k,v in req.items())
        assert x['status']=='UPDATED'
        ledger_tx(x['txid'],'Update',x['channel'],x['id'])
    inventory=read(d/'final_audit.json')['inventory']
    for ch in ('C','M'):
        assert set(inventory[ch])==set(trace['policies'][ch]+trace['targets'][ch])
        for k,a in inventory[ch].items():
            assert a['writer'] is None and a['readers']==[]
            if k in trace['policies'][ch]:
                v=sorted((x for x in u if x['channel']==ch and x['key']==k),key=lambda x:x['version'])
                state=True
                for j,x in enumerate(v,1):
                    state^=x['toggle'];assert x['version']==j and x['value']==state
                assert a['value']==state and a['v']==len(v)
            else:
                v=sorted((x for x in p if x['status']=='COMMIT' and x['target']=={'channel':ch,'key':k}),key=lambda x:x['outcome']['effectVersion'])
                assert [x['outcome']['effectVersion'] for x in v]==list(range(1,len(v)+1))
                assert a['v']==len(v) and a['value']==(v[-1]['newValue'] if v else 0)
            summary['inventory_assets']+=1
    last=max(x['doneMs'] for x in p+u); lat=[x['latencyMs'] for x in p if x['status']=='COMMIT']
    assert close(last,s['elapsedMs']) and close(len(lat)/(last/1000),s['goodputPerSec'])
    assert (not lat and s['meanLatencyMs'] is None) or close(st.mean(lat),s['meanLatencyMs'])
    assert terminal['COMMIT']==s['committed']
    assert len(p)-terminal['SNAPSHOT_DENIED']==s['approved']
    summary.update(terminal);summary['rounds']+=1;summary['updates']+=len(u)
    summary['offered']+=len(p)
summary['valid_tx']=cls['True'];summary['invalid_mvcc_tx']=cls['False'];summary['preorder_errors_completed_rounds']=cls['None']
summary['excluded_partial_namespaces']=[{'namespace':k[0],'op':k[1],'valid':k[2],'records':v} for k,v in excluded.items()]
summary['audit']='PASS'
print(json.dumps(summary,indent=2))
if len(sys.argv)>2:Path(sys.argv[2]).write_text(json.dumps(summary,indent=2)+'\n')
