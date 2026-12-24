"""Verify stored experimental artifacts (run from package root)."""
import csv, json, pathlib, re
from collections import Counter
r=pathlib.Path('results')
rows=list(csv.DictReader((r/'simulation_runs.csv').open()))
assert len(rows)==720
groups=Counter((x['scenario'],x['mode']) for x in rows)
assert len(groups)==24 and set(groups.values())=={30}
modes={x['mode'] for x in rows}
for mode in modes:
    mode_rows=[x for x in rows if x['mode']==mode]
    assert sum(int(x['proposals']) for x in mode_rows)==26860
    if mode!='event_only':
        assert all(int(x['unsafe_effects'])==0 and int(x['duplicate_effects'])==0 for x in mode_rows)
pv=[x for x in rows if x['mode']=='pvcc']
assert sum(int(x['committed']) for x in pv)==10219
assert sum(int(x['live_reject']) for x in pv)==12886
assert sum(int(x['target_reject']) for x in pv)==3755
m=json.loads((r/'model_check.json').read_text())['results']
safe=[x for x in m if x['mode']=='pvcc']
assert sum(x['states'] for x in safe)==4124 and all(not x['violations'] for x in safe)
for x in safe:
    t=(r/'tlc'/f"{x['scenario']}_pvcc.log").read_text()
    assert 'No error has been found' in t
    assert int(re.search(r'(\d+) distinct states found',t)[1])==x['states']
    recovery=(r/'tlc'/f"{x['scenario']}_recovery.log").read_text()
    assert 'No error has been found' in recovery
for x in m:
    if x['mode']=='pvcc':continue
    t=(r/'tlc'/f"{x['scenario']}_{x['mode']}.log").read_text()
    assert re.search(r'Invariant \w+ is violated',t)
assert 'Ran 11 tests' in (r/'reference_tests.log').read_text() and '\nOK' in (r/'reference_tests.log').read_text()
print('PASS: 720 runs, 24 paired scenario/method groups, 26,860 proposals per method.')
print('PASS: zero modeled unsafe/duplicate effects in all safe-method runs; PVCC outcome totals match.')
print('PASS: 4 safe TLC scenarios and independent checker agree on 4,124 distinct states.')
print('PASS: 4 conditional recovery configurations and 12 expected negative TLC outcomes; 11 reference tests.')
