"""Regenerate aggregate method counts and post-patch sensitivity tables."""
import csv,json,statistics as st,hashlib
from pathlib import Path
root=Path(__file__).resolve().parents[1]
d=root/'results/fabric'; b=d/'benchmark'; f=d/'functional'
rows=list(csv.DictReader((b/'full/verified_rounds.csv').open()))
methods=['global_full','global_selective','scoped_full','pvcc']
scens=['stable','low_churn','high_churn','hot_contention']
def write(name,rr):
    with (d/name).open('w',newline='') as h:
        w=csv.DictWriter(h,fieldnames=list(rr[0]));w.writeheader();w.writerows(rr)
out=[]
for m in methods:
    rr=[x for x in rows if x['method']==m]
    vals={k:sum(int(x[k]) for x in rr) for k in ('offered','approved','committed','snapshotDenied','liveRejected','targetRejected','duplicateRequests','valid','invalid','evaluations','endorse_or_transport_errors')}
    out.append(dict(method=m,rounds=len(rr),**vals,mean_goodput=st.mean(float(x['goodputPerSec']) for x in rr),mvcc_share=vals['invalid']/(vals['valid']+vals['invalid'])))
write('method_totals.csv',out)
sens=[]
for sc in scens:
    rr=[x for x in rows if x['scenario']==sc and int(x['seed'])>=2]
    p={x['seed']:float(x['goodputPerSec']) for x in rr if x['method']=='pvcc'}
    for m in methods[:3]:
        contrasts=[p[x['seed']]-float(x['goodputPerSec']) for x in rr if x['method']==m]
        sens.append(dict(scenario=sc,comparator=m,n_pairs=len(contrasts),pvcc_minus_comparator=st.mean(contrasts)))
write('post_patch_sensitivity.csv',sens)
assert all(r['pvcc_minus_comparator']>0 for r in sens)
def nd(p):return [json.loads(s) for s in p.read_text().splitlines()]
# Functional client uses its own log schema, distinct from benchmark.
flog=nd(f/'transactions.ndjson')
valid_ids=[x['txid'] for x in flog if x.get('committed') is True]
expected_rejections=[x for x in flog if x.get('committed') is None and x.get('txid') is None and x.get('error')]
assert len(valid_ids)==len(set(valid_ids))==179 and len(expected_rejections)==6
fr=json.loads(next(f.glob('functional_*.json')).read_text())
assert len(fr['tests'])==11 and all(t['status']=='PASS' for t in fr['tests'])
print('FUNCTIONAL_AUDIT_OK 11 tests, 179 valid IDs, 6 expected rejections')
for v,fn in [('functional',f),('benchmark',b/'evidence')]:
    source=root/'fabric'/v/'chaincode'
    digest=hashlib.sha256(b''.join((source/x).read_bytes() for x in ('package.json','package-lock.json','index.js','core.js'))).hexdigest()
    assert digest==(fn/'package.sha256').read_text().strip()
assert (root/'fabric/benchmark/client/transport.js').read_bytes()==(b/'evidence/transport.js').read_bytes()
print('METHOD_TOTALS_AND_SOURCE_DIGESTS_OK')
