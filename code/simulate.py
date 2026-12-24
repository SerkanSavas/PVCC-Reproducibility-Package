"""Deterministic synthetic discrete-time experiment, NOT a Fabric benchmark.
Modelled atomic transactions, trusted committed receipts, and reliable retained
requests. All workloads and faults generated once per seed, reused by modes.
"""
from dataclasses import dataclass, field
import argparse, csv, json, random, statistics, platform
from pathlib import Path

MODES=("event_only","global_epoch","global_revalidate","global_selective","scoped_full","pvcc")
# n policies, n targets, proposals/tick Bernoulli, update/tick Bernoulli,
# dependency count, probability of revocation toggle, hot target fraction, crash interval frequency
SCENARIOS={
  "no_churn":dict(n=24,m=48,arr=.35,change=0.0,d=2,toggle=0,hot=.05,crash=0),
  "low_churn":dict(n=24,m=48,arr=.65,change=.12,d=2,toggle=.25,hot=.10,crash=.015),
  "high_churn":dict(n=24,m=48,arr=.65,change=.70,d=2,toggle=.45,hot=.10,crash=.015),
  "contention_faults":dict(n=24,m=12,arr=.90,change=.60,d=4,toggle=.40,hot=.65,crash=.055),
}
HORIZON=350
@dataclass
class Proposal:
    pid:int; opened:int; ready:int; deps:tuple; target:int; duration:int; duplicate:bool
    snap:tuple; allowed:tuple; expected:int
    phase:str="WAIT"; due:int=0; completed:int=-1; effects:int=0
    terminal:str=""; proof_due:int=0; replay_delivered:bool=False

def workload(seed,cfg):
    r=random.Random(seed); arrivals={}; changes={}; offline=set(); pid=0
    for t in range(HORIZON):
        if r.random()<cfg["arr"]:
            pid+=1
            deps=tuple(sorted(r.sample(range(cfg["n"]),cfg["d"])))
            target=0 if r.random()<cfg["hot"] else r.randrange(cfg["m"])
            arrivals[t]=(pid,t,t+r.randint(2,9),deps,target,r.randint(2,5),r.random()<.35)
        if r.random()<cfg["change"]:
            changes[t]=(r.randrange(cfg["n"]),r.random()<cfg["toggle"])
        if r.random()<cfg["crash"]:
            offline.update(range(t,t+r.randint(2,7)))
    return arrivals,changes,offline

def run(seed,scenario,mode):
    cfg=SCENARIOS[scenario]; arrivals,changes,offline=workload(seed,cfg)
    n,m=cfg["n"],cfg["m"]; versions=[0]*n; vals=[True]*n; targets=[0]*m
    proposals=[]; pending=[]; readlocks=[set() for _ in range(n)]; writelocks={}; global_owner=None
    checks=reevals=unsafe=dups=epoch_reject=live_reject=target_reject=policy_wait=0
    block_attempts=0; commits=0; recovered=0; replay_deliveries=0; replay_suppressed=0; update_count=0; updates=[]
    def acquire(p):
        nonlocal global_owner
        if mode.startswith("global"):
            if global_owner is not None: return False
            global_owner=p.pid; return True
        if p.target in writelocks: return False
        writelocks[p.target]=p.pid
        for k in p.deps: readlocks[k].add(p.pid)
        return True
    def release(p):
        nonlocal global_owner
        if mode.startswith("global"):
            assert global_owner==p.pid; global_owner=None
        elif mode in ("pvcc","scoped_full"):
            assert writelocks.pop(p.target)==p.pid
            for k in p.deps: readlocks[k].remove(p.pid)
    def effect(p, t, safe):
        nonlocal unsafe,dups,commits
        unauthorized=not all(vals[k] for k in p.deps) or targets[p.target]!=p.expected
        if p.effects: dups+=1
        if unauthorized or p.effects: unsafe+=1
        if safe: assert not unauthorized and not p.effects
        p.effects+=1; targets[p.target]+=1
        if p.effects==1: commits+=1; p.completed=t
    for t in range(HORIZON+5000):
        online=t not in offline
        # A committed target outcome survives coordinator outages. Proof relay may lag.
        if online:
            for p in proposals:
                if p.phase=="TERMINAL" and t>=p.proof_due:
                    release(p); p.phase="DONE"
        if t in changes: pending.append((t,*changes[t]))
        # Source updates continue despite coordinator outages unless reserved.
        still=[]
        for created,k,toggle in pending:
            if global_owner is not None or readlocks[k]:
                still.append((created,k,toggle)); continue
            versions[k]+=1
            if toggle: vals[k]=not vals[k]
            policy_wait+=t-created; update_count+=1; updates.append(t-created)
        pending=still
        if t in arrivals:
            pid,opened,ready,deps,target,dur,duplicate=arrivals[t]
            proposals.append(Proposal(pid,opened,ready,deps,target,dur,duplicate,tuple(versions),tuple(vals),targets[target]))
        if online:
            for p in proposals:
                if p.phase=="WAIT" and t>=p.ready:
                    if mode=="event_only":
                        # Deliberately unsafe negative baseline: approved event -> effect.
                        effect(p,t,False); p.phase="DUP" if p.duplicate else "DONE"; p.due=t+1
                        continue
                    if not acquire(p):
                        block_attempts+=1; continue
                    # Version checks separate from semantic guard evaluations.
                    considered=range(n) if mode in ("global_epoch","global_revalidate","scoped_full") else p.deps
                    checks+=len(considered)
                    changed={k for k in considered if versions[k]!=p.snap[k]}
                    if mode=="global_epoch" and changed:
                        epoch_reject+=1; p.terminal="epoch_reject"
                    elif targets[p.target]!=p.expected:
                        target_reject+=1; p.terminal="target_reject"
                    else:
                        # Global revalidation deliberately reevaluates every relevant guard;
                        # PVCC reuses snapshot verdict only when version is unchanged.
                        reevaluated=set(p.deps) if mode in ("global_epoch","global_revalidate","scoped_full") else changed
                        reevals+=len(reevaluated)
                        authorized=all(vals[k] if k in reevaluated else p.allowed[k] for k in p.deps)
                        if not authorized:
                            live_reject+=1; p.terminal="live_reject"
                        else:
                            p.phase="SEALED"; p.due=t+p.duration
                    if p.terminal:
                        p.phase="TERMINAL"; p.proof_due=t+1; p.completed=t
                elif p.phase=="SEALED" and t>=p.due:
                    # With locks and complete dependency closure this must be safe.
                    effect(p,t,True); p.terminal="commit"; p.phase="TERMINAL"; p.proof_due=t+1
                    if any(x in offline for x in range(t-p.duration,t+1)) or t>p.due: recovered+=1
                elif p.phase=="DUP" and t>=p.due:
                    effect(p,t,False); p.phase="DONE"; p.replay_delivered=True; replay_deliveries+=1
                # The duplicate is a replay of the same proposal/attempt after its
                # authoritative terminal outcome. The safe handler returns that
                # outcome, never re-applies the mutation or changes a tombstone.
                if mode!="event_only" and p.phase in ("TERMINAL","DONE") and p.duplicate and not p.replay_delivered and t>p.completed:
                    assert p.terminal and p.effects in (0,1)
                    p.replay_delivered=True; replay_deliveries+=1; replay_suppressed+=1
        if t>=HORIZON and not pending and all(p.phase=="DONE" and (not p.duplicate or p.replay_delivered) for p in proposals):
            break
    else: raise AssertionError("drain did not finish")
    assert update_count==len(changes)
    lat=[p.completed-p.opened for p in proposals if p.effects]
    result=dict(seed=seed,scenario=scenario,mode=mode,proposals=len(proposals),committed=commits,
        unsafe_effects=unsafe,duplicate_effects=dups,epoch_reject=epoch_reject,
        live_reject=live_reject,target_reject=target_reject,version_checks=checks,semantic_rechecks=reevals,
        waiting_attempt_ticks=block_attempts,updates=update_count,update_wait_ticks=policy_wait,
        outage_ticks=len(offline),resumed_commits=recovered,replay_deliveries=replay_deliveries,replay_suppressed=replay_suppressed,drain_end=t,
        mean_commit_latency_ticks=statistics.mean(lat) if lat else None,
        mean_update_wait_ticks=policy_wait/update_count if update_count else 0,
        commit_fraction=commits/len(proposals),unsafe_effects_per_100=100*unsafe/len(proposals),
        version_checks_per_proposal=checks/len(proposals))
    assert mode=="event_only" or unsafe==dups==0
    assert replay_deliveries==sum(p.duplicate for p in proposals)
    assert mode=="event_only" or replay_deliveries==replay_suppressed
    assert mode=="event_only" or commits+epoch_reject+live_reject+target_reject==len(proposals)
    return result

def main():
    ap=argparse.ArgumentParser(); ap.add_argument("--out",type=Path,default=Path("results")); ap.add_argument("--seeds",type=int,default=30); a=ap.parse_args()
    a.out.mkdir(parents=True,exist_ok=True)
    rows=[run(seed,sc,mode) for sc in SCENARIOS for seed in range(a.seeds) for mode in MODES]
    with (a.out/"simulation_runs.csv").open("w",newline="") as f:
        w=csv.DictWriter(f,fieldnames=list(rows[0]));w.writeheader();w.writerows(rows)
    metrics=["commit_fraction","unsafe_effects_per_100","version_checks_per_proposal","mean_commit_latency_ticks","mean_update_wait_ticks","semantic_rechecks","duplicate_effects","resumed_commits","waiting_attempt_ticks"]
    groups=[]
    for sc in SCENARIOS:
        for mode in MODES:
            part=[r for r in rows if r["scenario"]==sc and r["mode"]==mode]
            d={"scenario":sc,"mode":mode,"n_seeds":len(part)}
            for k in metrics:
                v=[r[k] for r in part if r[k] is not None]; d[k+"_mean"]=statistics.mean(v) if v else None; d[k+"_sd"]=statistics.stdev(v) if len(v)>1 else 0; d[k+"_n"]=len(v)
            d["total_proposals"]=sum(r["proposals"] for r in part); d["total_unsafe_effects"]=sum(r["unsafe_effects"] for r in part); groups.append(d)
    with (a.out/"simulation_summary.csv").open("w",newline="") as f:
        w=csv.DictWriter(f,fieldnames=list(groups[0]));w.writeheader();w.writerows(groups)
    # Paired seed effect estimates: descriptive 95% t intervals (30 independent seeds).
    pairs=[]
    try:
        from scipy.stats import t as student_t
        crit=float(student_t.ppf(.975,a.seeds-1))
    except ImportError: crit=2.045 if a.seeds==30 else 1.96
    for sc in SCENARIOS:
        for baseline in ("global_epoch","global_revalidate","global_selective","scoped_full"):
            for k in ("commit_fraction","version_checks_per_proposal","mean_update_wait_ticks","mean_commit_latency_ticks"):
                pv={r["seed"]:r[k] for r in rows if r["scenario"]==sc and r["mode"]=="pvcc"}
                bl={r["seed"]:r[k] for r in rows if r["scenario"]==sc and r["mode"]==baseline}
                delta=[pv[s]-bl[s] for s in pv if pv[s] is not None and bl[s] is not None]; mean=statistics.mean(delta) if delta else None
                c=float(student_t.ppf(.975,len(delta)-1)) if len(delta)>1 and "student_t" in locals() else crit
                half=c*statistics.stdev(delta)/(len(delta)**.5) if len(delta)>1 else 0
                pairs.append(dict(scenario=sc,baseline=baseline,metric=k,n_pairs=len(delta),mean_difference=mean,ci_low=mean-half if mean is not None else None,ci_high=mean+half if mean is not None else None))
    with (a.out/"paired_differences.csv").open("w",newline="") as f:
        w=csv.DictWriter(f,fieldnames=list(pairs[0]));w.writeheader();w.writerows(pairs)
    (a.out/"simulation_config.json").write_text(json.dumps(dict(scenarios=SCENARIOS,horizon=HORIZON,seeds=list(range(a.seeds)),python=platform.python_version(),modes=MODES),indent=2))
    for g in groups:
        print(g["scenario"],g["mode"],"n=",g["total_proposals"],"commit",round(100*g["commit_fraction_mean"],2),"unsafe",round(g["unsafe_effects_per_100_mean"],2),"checks",round(g["version_checks_per_proposal_mean"],2),"updatewait",round(g["mean_update_wait_ticks_mean"],2),"lat",round(g["mean_commit_latency_ticks_mean"],2))
if __name__=="__main__":main()
