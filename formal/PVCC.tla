------------------------------ MODULE PVCC ------------------------------
EXTENDS Naturals, FiniteSets, TLC
CONSTANT Scenario, Mode
P == 1..2
K == CASE Scenario = "disjoint" -> 1..4
       [] Scenario = "cross_write" -> 1..2
       [] OTHER -> 1..3
R == CASE Scenario = "disjoint" -> [p \in P |-> IF p=1 THEN {1} ELSE {3}]
       [] Scenario = "shared_read" -> [p \in P |-> {1}]
       [] OTHER -> [p \in P |-> {p}]
W == CASE Scenario = "disjoint" -> [p \in P |-> 2*p]
       [] Scenario = "shared_read" -> [p \in P |-> p+1]
       [] Scenario = "cross_write" -> [p \in P |-> 3-p]
       [] OTHER -> [p \in P |-> 3]
Req(p) == R[p] \cup {W[p]}
Phases == {"APP","SEALED","COMMIT","ABORT","DONE","REJECT"}
VARIABLES ver, phase, held, effects, online, bad
vars == <<ver, phase, held, effects, online, bad>>
Init == /\ ver = [k \in K |-> 0]
        /\ phase = [p \in P |-> "APP"]
        /\ held = [p \in P |-> {}]
        /\ effects = [p \in P |-> 0]
        /\ online = TRUE
        /\ bad = FALSE
Allowed(p) == \A k \in R[p]: ver[k] # 1
Acquirable(p,k) == \A q \in P \ {p}: k \notin held[q] \/ (k # W[p] /\ k # W[q])
External(k,x) ==
    /\ k \in UNION {R[p]: p \in P}
    /\ ver[k]=0
    /\ x \in {1,2}
    /\ \A p \in P: k \notin held[p]
    /\ ver'=[ver EXCEPT ![k]=x]
    /\ UNCHANGED <<phase,held,effects,online,bad>>
Toggle == /\ online'=~online
          /\ UNCHANGED <<ver,phase,held,effects,bad>>
Acquire(p) ==
    /\ online /\ phase[p]="APP"
    /\ Req(p) \ held[p] # {}
    /\ LET missing == Req(p) \ held[p]
           k == CHOOSE x \in missing: \A y \in missing: x<=y
       IN /\ Acquirable(p,k)
          /\ held'=[held EXCEPT ![p]=@ \cup {k}]
    /\ UNCHANGED <<ver,phase,effects,online,bad>>
Seal(p) ==
    /\ online /\ phase[p]="APP" /\ held[p]=Req(p)
    /\ phase'=[phase EXCEPT ![p]=IF Allowed(p) /\ ver[W[p]]=0 THEN "SEALED" ELSE "ABORT"]
    /\ UNCHANGED <<ver,held,effects,online,bad>>
AbortTarget(p) ==
    /\ online /\ phase[p] \in {"APP","SEALED"}
    /\ phase'=[phase EXCEPT ![p]="ABORT"]
    /\ UNCHANGED <<ver,held,effects,online,bad>>
CommitTarget(p) ==
    /\ online /\ phase[p]="SEALED" /\ ver[W[p]]=0
    /\ phase'=[phase EXCEPT ![p]="COMMIT"]
    /\ ver'=[ver EXCEPT ![W[p]]=1]
    /\ effects'=[effects EXCEPT ![p]=@+1]
    /\ bad'=(bad \/ ~Allowed(p))
    /\ UNCHANGED <<held,online>>
Release(p) ==
    /\ online /\ phase[p] \in {"COMMIT","ABORT"}
    /\ phase'=[phase EXCEPT ![p]=IF @="COMMIT" THEN "DONE" ELSE "REJECT"]
    /\ held'=[held EXCEPT ![p]={}]
    /\ UNCHANGED <<ver,effects,online,bad>>
UnsafeEvent(p) ==
    /\ Mode="event_only" /\ online /\ phase[p]="APP"
    /\ phase'=[phase EXCEPT ![p]="COMMIT"]
    /\ ver'=[ver EXCEPT ![W[p]]=1]
    /\ effects'=[effects EXCEPT ![p]=@+1]
    /\ bad'=(bad \/ ~Allowed(p) \/ ver[W[p]]#0)
    /\ UNCHANGED <<held,online>>
EarlyRelease(p) ==
    /\ Mode="early_release" /\ online /\ phase[p]="SEALED" /\ held[p]#{}
    /\ held'=[held EXCEPT ![p]={}]
    /\ UNCHANGED <<ver,phase,effects,online,bad>>
Duplicate(p) ==
    /\ Mode="no_dedup" /\ online /\ phase[p] \in {"COMMIT","DONE"} /\ effects[p]<2
    /\ effects'=[effects EXCEPT ![p]=@+1]
    /\ UNCHANGED <<ver,phase,held,online,bad>>
Next == Toggle \/ (\E k \in K, x \in {1,2}: External(k,x))
     \/ (\E p \in P: Acquire(p) \/ Seal(p) \/ AbortTarget(p) \/ CommitTarget(p)
              \/ Release(p) \/ UnsafeEvent(p) \/ EarlyRelease(p) \/ Duplicate(p))
Spec == Init /\ [][Next]_vars
TypeOK == /\ ver \in [K -> 0..2]
          /\ phase \in [P -> Phases]
          /\ held \in [P -> SUBSET K]
          /\ effects \in [P -> 0..2]
          /\ online \in BOOLEAN /\ bad \in BOOLEAN
EffectTimeAuthorization == ~bad
AtMostOnce == \A p \in P: effects[p]<=1
TerminalAgreement == \A p \in P: (phase[p] \in {"COMMIT","DONE"}) = (effects[p]>0)
TerminalRelease == \A p \in P: phase[p] \in {"DONE","REJECT"} => held[p]={}
ReservationExclusion == \A p,q \in P: p#q => W[p] \notin (held[p] \cap held[q])
SealedReservation == \A p \in P: phase[p]="SEALED" => held[p]=Req(p)
\* Conditional liveness only: terminal release, not mandatory successful commit.
RecoverySpec == Spec /\ (\A p \in P: WF_vars(Release(p)))
Recovery == (<>[]online) => (\A p \in P: (phase[p] \in {"COMMIT","ABORT"}) ~> (phase[p] \in {"DONE","REJECT"}))
=============================================================================
