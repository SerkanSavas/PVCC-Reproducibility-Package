"""Finite explicit-state checker for PVCC protocol abstraction.
No Fabric performance claim. Python 3.10+, stdlib only.
All approved proposals start with expected target version 0;
policy value allowed iff version != 1; version 2 is benign change.
"""
from dataclasses import dataclass, replace, asdict
from collections import deque
import json, argparse
from pathlib import Path

APP, SEALED, COMMIT, ABORT, DONE, REJECT = range(6)
TERMINAL = (COMMIT, ABORT, DONE, REJECT)

@dataclass(frozen=True)
class State:
    ver: tuple
    phase: tuple = (APP,APP)
    held: tuple = (0,0)
    effects: tuple = (0,0)
    online: bool = True
    bad: bool = False

def setat(t,i,v): return t[:i]+(v,)+t[i+1:]
def keys(mask,n): return [i for i in range(n) if mask & (1<<i)]

def scenarios():
    # R, W, nkeys. Both approvals already exist at initial state.
    return {"disjoint": (((0,), (2,)), (1,3),4),
            "shared_read": (((0,), (0,)), (1,2),3),
            "cross_write": (((0,), (1,)), (1,0),2),
            "same_target": (((0,), (1,)), (2,2),3)}

def successors(s, spec, mode):
    reads,writes,n=spec
    # Model a committed administrative version change (including benign
    # edits and revocation); respect every active reservation.
    for k in set().union(*map(set,reads)):
        if s.ver[k]==0 and not any(m & (1<<k) for m in s.held):
            for v in (1,2):
                yield f"external key{k}:0->{v}", replace(s,ver=setat(s.ver,k,v))
    # Crash/restart affects only volatile coordinator availability.
    yield ("crash" if s.online else "restart"), replace(s,online=not s.online)
    if not s.online: return
    for p in range(2):
        q=1-p; phase=s.phase[p]; w=writes[p]
        required=sorted(set(reads[p])|{w})
        if phase==APP:
            missing=[k for k in required if not s.held[p]&(1<<k)]
            if missing:
                k=missing[0]
                if not s.held[q]&(1<<k) or (k!=w and k!=writes[q]):
                    yield f"p{p}:reserve key{k}", replace(s,held=setat(s.held,p,s.held[p]|(1<<k)))
            else:
                ok=s.ver[w]==0 and all(s.ver[k]!=1 for k in reads[p])
                yield f"p{p}:seal" if ok else f"p{p}:abort invalid", replace(s,phase=setat(s.phase,p,SEALED if ok else ABORT))
            # Cancellation takes a terminal tombstone before releasing anything.
            yield f"p{p}:cancel/tombstone", replace(s,phase=setat(s.phase,p,ABORT))
            if mode=="event_only":
                yield f"p{p}:unvalidated event apply", replace(s,phase=setat(s.phase,p,COMMIT),ver=setat(s.ver,w,1),effects=setat(s.effects,p,s.effects[p]+1),bad=s.bad or s.ver[w]!=0 or any(s.ver[k]==1 for k in reads[p]))
        elif phase==SEALED:
            # Compare-and-set and terminal marker written atomically.
            if s.ver[w]==0:
                yield f"p{p}:target commit", replace(s,phase=setat(s.phase,p,COMMIT),ver=setat(s.ver,w,1),effects=setat(s.effects,p,s.effects[p]+1),bad=s.bad or any(s.ver[k]==1 for k in reads[p]))
            else:
                yield f"p{p}:target version abort", replace(s,phase=setat(s.phase,p,ABORT))
            yield f"p{p}:target abort/tombstone", replace(s,phase=setat(s.phase,p,ABORT))
            if mode=="early_release" and s.held[p]:
                yield f"p{p}:unsafe early release", replace(s,held=setat(s.held,p,0))
        elif phase in (COMMIT,ABORT):
            yield f"p{p}:release on terminal proof", replace(s,phase=setat(s.phase,p,DONE if phase==COMMIT else REJECT),held=setat(s.held,p,0))
        if phase in (COMMIT,DONE) and mode=="no_dedup" and s.effects[p]<2:
            yield f"p{p}:duplicate target effect", replace(s,effects=setat(s.effects,p,s.effects[p]+1))

def violations(s,spec):
    reads,writes,n=spec
    out=[]
    if s.bad: out.append("EffectTimeAuthorization")
    if max(s.effects)>1: out.append("AtMostOnce")
    if any((s.phase[p] in (COMMIT,DONE))!=(s.effects[p]>0) for p in range(2)): out.append("TerminalAgreement")
    if any(s.phase[p] in (DONE,REJECT) and s.held[p] for p in range(2)): out.append("TerminalRelease")
    for k in range(n):
        if all(m&(1<<k) for m in s.held) and k in writes:
            out.append("ReservationExclusion"); break
    if any(s.phase[p]==SEALED and set(keys(s.held[p],n))!=set(reads[p])|{writes[p]} for p in range(2)):
        out.append("SealedReservation")
    return out

def explore(name,spec,mode):
    start=State((0,)*spec[2]); pred={start:None}; queue=deque([start]); edges=0; witnesses={}
    terminal_count=0
    while queue:
        s=queue.popleft()
        if all(p in (DONE,REJECT) for p in s.phase): terminal_count+=1
        for v in violations(s,spec):
            if v not in witnesses:
                trace=[]; cursor=s
                while pred[cursor] is not None:
                    prev, action=pred[cursor]; trace.append({"action":action,"state":asdict(cursor)}); cursor=prev
                witnesses[v]=[{"action":"init","state":asdict(start)}]+list(reversed(trace))
        for action,t in successors(s,spec,mode):
            edges+=1
            if t not in pred:
                pred[t]=(s,action); queue.append(t)
    return {"scenario":name,"mode":mode,"states":len(pred),"transitions":edges,"fully_released_states":terminal_count,"violations":list(witnesses),"witnesses":witnesses}

def main():
    ap=argparse.ArgumentParser(); ap.add_argument("--out",type=Path,default=Path("results/model_check.json")); a=ap.parse_args()
    results=[explore(n,s,m) for n,s in scenarios().items() for m in ("pvcc","event_only","early_release","no_dedup")]
    assert all(not r["violations"] for r in results if r["mode"]=="pvcc"),results
    for mode,expected in [("event_only","EffectTimeAuthorization"),("early_release","SealedReservation"),("no_dedup","AtMostOnce")]:
        assert any(expected in r["violations"] for r in results if r["mode"]==mode)
    a.out.parent.mkdir(parents=True,exist_ok=True); a.out.write_text(json.dumps({"results":results},indent=2))
    for r in results: print(r["scenario"],r["mode"],r["states"],r["transitions"],",".join(r["violations"]) or "PASS")
if __name__=="__main__": main()
