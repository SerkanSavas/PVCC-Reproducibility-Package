"""Audit and summarize real Fabric rounds. Standard library, no invented values."""
import csv, json, math, statistics, sys
from pathlib import Path
from collections import defaultdict, Counter
root=Path(sys.argv[1])
plan=json.loads((root/'plan.json').read_text())
entries=plan['entries']; expected_hashes=plan['traceHashes']
rows=[]; by_ns={}; logs=defaultdict(Counter); seen_tx=set()
for i,e in enumerate(entries):
    d=root/'rounds'/f"{i+1:03d}_{e['scenario']}_{e['seed']}_{e['mode']}"
    f=d/'summary.json'
    if not f.exists():raise SystemExit(f"Incomplete: {d}")
    s=json.loads(f.read_text()); m=json.loads((d/'manifest.json').read_text())
    p=[json.loads(l) for l in (d/'proposals.ndjson').read_text().splitlines()]
    u=[json.loads(l) for l in (d/'updates.ndjson').read_text().splitlines()] if (d/'updates.ndjson').exists() else []
    assert s['status']=='PASS' and s['traceHash']==m['traceHash']==expected_hashes[i]
    assert s['method']==e['mode'] and s['seed']==e['seed'] and s['scenario']==e['scenario']
    assert len(p)==s['offered']==len(m['trace']['requests']) and len(u)==s['updates']==len(m['trace']['updates'])
    assert len({x['id'] for x in p})==len(p) and len({x['id'] for x in u})==len(u)
    assert s['ns'] not in by_ns;by_ns[s['ns']]=s
    count=Counter(x['status'] for x in p)
    assert count['COMMIT']==s['committed']==s['effectAuditsPassed']
    assert count['SNAPSHOT_DENIED']==s['snapshotDenied'] and count['LIVE_REJECT']==s['liveRejected'] and count['TARGET_REJECT']==s['targetRejected']
    assert sum(count.values())==sum(count[x] for x in ('COMMIT','SNAPSHOT_DENIED','LIVE_REJECT','TARGET_REJECT'))
    audit=json.loads((d/'final_audit.json').read_text());assert audit['versionOK'] and audit['locksCleared']
    for x in p:
        if x['status']=='COMMIT':assert x['effectAudit']=='PASS' and x['outcome']['status']=='COMMIT'
        if 'seal' in x:assert x['seal']['checks']==(24 if e['mode'].endswith('full') else 2*m['trace']['cfg']['guards'])
        if x.get('duplicate') and x['status']!='SNAPSHOT_DENIED':assert x['replayAudit']=='PASS'
    rows.append(s)
# Count actual operation submissions and explicit MVCC failures independently.
for line in (root/'transactions.ndjson').read_text().splitlines():
    x=json.loads(line);ns=x.get('ns')
    if ns not in by_ns:continue
    c=logs[ns]
    if x['op']=='evaluate':c['evaluations']+=1;c['evaluate_fail']+=not x['success']
    else:
        c['submissions']+=1
        if x['valid'] is True:
            c['valid']+=1
            assert x['txid'] and x['txid'] not in seen_tx
            seen_tx.add(x['txid'])
        elif x['valid'] is False:
            c['invalid']+=1;c['mvcc_invalid']+=x.get('validationCode')==11
        else:c['endorse_or_transport_errors']+=1
for s in rows:
    c=logs[s['ns']];s.update({k:c[k] for k in ('evaluations','evaluate_fail','submissions','valid','invalid','mvcc_invalid','endorse_or_transport_errors')})
    assert c['valid']>0 and c['evaluate_fail']==0
# All completed pairs must share the same trace, regardless of method.
pairs=defaultdict(list)
for r in rows:pairs[r['scenario'],r['seed']].append(r)
for k,g in pairs.items():assert len({r['traceHash'] for r in g})==1
metrics=['committedFraction','conditionalCommitFraction','goodputPerSec','meanLatencyMs','p95LatencyMs','meanUpdateWaitMs','meanVersionChecks','meanSemanticRechecks','valid','invalid','evaluations']
def mean(vals):return statistics.mean(vals) if vals else None
def group_stats(rr,metric):
    v=[r[metric] for r in rr if r.get(metric) is not None]
    return len(v),mean(v),statistics.stdev(v) if len(v)>1 else None
groups=defaultdict(list)
for r in rows:groups[r['scenario'],r['method']].append(r)
out=[]
for (scenario,method),rr in sorted(groups.items()):
    base={'scenario':scenario,'method':method,'n_rounds':len(rr),'offered':sum(r['offered'] for r in rr),'approved':sum(r['approved'] for r in rr),'committed':sum(r['committed'] for r in rr),'updates':sum(r['updates'] for r in rr)}
    for k in metrics:
        n,mu,sd=group_stats(rr,k);base[k+'_n']=n;base[k+'_mean']=mu;base[k+'_sd']=sd
    out.append(base)
def write(name,rr):
    if not rr:return
    with (root/name).open('w',newline='') as f:
        w=csv.DictWriter(f,fieldnames=list(rr[0]));w.writeheader();w.writerows(rr)
write('aggregate_by_method.csv',out)
diffs=[]
for scenario in sorted({r['scenario'] for r in rows}):
    for baseline in ('global_full','global_selective','scoped_full'):
        for k in metrics:
            a={r['seed']:r for r in rows if r['scenario']==scenario and r['method']=='pvcc'}
            b={r['seed']:r for r in rows if r['scenario']==scenario and r['method']==baseline}
            d=[a[s][k]-b[s][k] for s in sorted(a.keys()&b.keys()) if a[s].get(k) is not None and b[s].get(k) is not None]
            n=len(d);mu=mean(d);sd=statistics.stdev(d) if n>1 else None;t={2:12.706,3:4.303,4:3.182,5:2.776}.get(n)
            half=t*sd/math.sqrt(n) if t is not None and sd is not None else None
            diffs.append(dict(scenario=scenario,baseline=baseline,metric=k,n_pairs=n,pvcc_minus_baseline=mu,ci_low=mu-half if half is not None else None,ci_high=mu+half if half is not None else None))
write('paired_differences.csv',diffs)
# Flatten summary fields only; nested audit is separately preserved.
flat=[{k:v for k,v in r.items() if not isinstance(v,(dict,list))} for r in rows]
write('verified_rounds.csv',flat)
result={'rounds':len(rows),'offered':sum(r['offered'] for r in rows),'approved':sum(r['approved'] for r in rows),'commits':sum(r['committed'] for r in rows),'updates':sum(r['updates'] for r in rows),'valid_tx':sum(r['valid'] for r in rows),'invalid_tx':sum(r['invalid'] for r in rows),'mvcc_invalid':sum(r['mvcc_invalid'] for r in rows),'independent_round_audit':'PASS','paired_trace_audit':'PASS'}
(root/'verification.json').write_text(json.dumps(result,indent=2))
print(json.dumps(result,indent=2))
