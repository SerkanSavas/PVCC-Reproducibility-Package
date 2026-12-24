"""Persistent, three-SQLite-ledger PVCC reference (not Fabric chaincode).
Single trusted coordinator/attestor per channel; HMAC is demonstrative only.
Each channel mutation is a local SQLite transaction; no cross-db atomic commit.
Crash-safe after persisted authorization, reservation, target decision, or release.
"""
from contextlib import contextmanager
import hashlib, hmac, json, sqlite3, secrets
from pathlib import Path

def canon(x): return json.dumps(x,sort_keys=True,separators=(",",":"))
def digest(x): return hashlib.sha256(canon(x).encode()).hexdigest()
def keyref(ch,key): return (ch,key)
def signed(secret,body): return {"body":body,"mac":hmac.new(bytes.fromhex(secret),canon(body).encode(),"sha256").hexdigest()}
def verify(keys,envelope,issuer):
    b=envelope["body"]
    if b.get("issuer")!=issuer or not hmac.compare_digest(signed(keys[issuer],b)["mac"],envelope["mac"]):
        raise ValueError("invalid receipt")
    return b

class Ledger:
    def __init__(self,path,name,keys):
        self.path=path; self.name=name; self.keys=keys
        with self.tx() as db:
            db.executescript("""
            CREATE TABLE IF NOT EXISTS asset(k TEXT PRIMARY KEY,v INTEGER NOT NULL,val TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS reservation(attempt TEXT,k TEXT,h TEXT,mode TEXT,v INTEGER,val TEXT,PRIMARY KEY(attempt,k));
            CREATE TABLE IF NOT EXISTS closed(attempt TEXT PRIMARY KEY,h TEXT);
            CREATE TABLE IF NOT EXISTS outcome(attempt TEXT PRIMARY KEY,h TEXT,body TEXT);
            CREATE TABLE IF NOT EXISTS proposal(attempt TEXT PRIMARY KEY,h TEXT,body TEXT);
            """)
    @contextmanager
    def tx(self):
        db=sqlite3.connect(self.path,timeout=10); db.execute("BEGIN IMMEDIATE")
        try:
            yield db; db.commit()
        except: db.rollback(); raise
        finally: db.close()
    def read(self,k):
        with self.tx() as db:
            row=db.execute("SELECT v,val FROM asset WHERE k=?",(k,)).fetchone()
        if row is None: raise KeyError(k)
        return row[0],json.loads(row[1])
    def seed(self,k,val):
        with self.tx() as db: db.execute("INSERT OR IGNORE INTO asset VALUES(?,0,?)",(k,canon(val)))
    def update(self,k,val):
        # Every administrative writer must obey the same reservation namespace.
        with self.tx() as db:
            if db.execute("SELECT 1 FROM reservation WHERE k=?",(k,)).fetchone(): return False
            if db.execute("UPDATE asset SET v=v+1,val=? WHERE k=?",(canon(val),k)).rowcount!=1: raise KeyError(k)
        return True
    def reserve(self,p,k,mode):
        a,h=p["attempt"],digest(p)
        with self.tx() as db:
            if db.execute("SELECT 1 FROM closed WHERE attempt=?",(a,)).fetchone(): raise ValueError("attempt closed on source")
            old=db.execute("SELECT h,mode,v,val FROM reservation WHERE attempt=? AND k=?",(a,k)).fetchone()
            if old:
                if old[:2]!=(h,mode): raise ValueError("reservation binding mismatch")
                v,val=old[2:]
            else:
                others=db.execute("SELECT mode FROM reservation WHERE k=?",(k,)).fetchall()
                if others and (mode=="W" or any(x[0]=="W" for x in others)): return None
                v,val=db.execute("SELECT v,val FROM asset WHERE k=?",(k,)).fetchone()
                db.execute("INSERT INTO reservation VALUES(?,?,?,?,?,?)",(a,k,h,mode,v,val))
        return signed(self.keys[self.name],dict(issuer=self.name,kind="reservation",attempt=a,h=h,k=k,mode=mode,v=v,val=json.loads(val)))
    def decision(self,p,status,certificate=None):
        a,h=p["attempt"],digest(p); target=p["target"]
        if target["channel"]!=self.name: raise ValueError("wrong target")
        with self.tx() as db:
            old=db.execute("SELECT h,body FROM outcome WHERE attempt=?",(a,)).fetchone()
            if old:
                if old[0]!=h: raise ValueError("outcome binding mismatch")
                b=json.loads(old[1])
            else:
                if status=="COMMIT":
                    c=verify(self.keys,certificate,"V")
                    if c != {"issuer":"V","kind":"decision","attempt":a,"h":h}: raise ValueError("invalid decision certificate")
                    row=db.execute("SELECT h,mode,v FROM reservation WHERE attempt=? AND k=?",(a,target["key"])).fetchone()
                    if row!=(h,"W",target["expected"]): raise ValueError("exclusive reservation absent or stale")
                    cur=db.execute("SELECT v FROM asset WHERE k=?",(target["key"],)).fetchone()
                    if cur!=(target["expected"],): raise ValueError("stale target")
                    db.execute("UPDATE asset SET v=v+1,val=? WHERE k=?",(canon(target["new"]),target["key"]))
                elif status!="ABORT": raise ValueError(status)
                b=dict(issuer=self.name,kind="outcome",attempt=a,h=h,status=status,target=target["key"])
                db.execute("INSERT INTO outcome VALUES(?,?,?)",(a,h,canon(b)))
        return signed(self.keys[self.name],b)
    def release(self,p,receipt):
        target=p["target"]; a,h=p["attempt"],digest(p)
        b=verify(self.keys,receipt,target["channel"])
        if b.get("kind")!="outcome" or b.get("attempt")!=a or b.get("h")!=h or b.get("target")!=target["key"] or b.get("status") not in ("COMMIT","ABORT"):
            raise ValueError("wrong terminal proof")
        with self.tx() as db:
            old=db.execute("SELECT h FROM closed WHERE attempt=?",(a,)).fetchone()
            if old and old!=(h,): raise ValueError("closed binding mismatch")
            db.execute("INSERT OR IGNORE INTO closed VALUES(?,?)",(a,h))
            db.execute("DELETE FROM reservation WHERE attempt=? AND h=?",(a,h))
    def outcome(self,p):
        with self.tx() as db:
            row=db.execute("SELECT h,body FROM outcome WHERE attempt=?",(p["attempt"],)).fetchone()
        if row is None: return None
        if row[0]!=digest(p): raise ValueError("outcome mismatch")
        return signed(self.keys[self.name],json.loads(row[1]))
    def count_locks(self):
        with self.tx() as db: return db.execute("SELECT COUNT(*) FROM reservation").fetchone()[0]

class Coordinator:
    def __init__(self,root):
        root=Path(root); root.mkdir(parents=True,exist_ok=True); f=root/"demo_keys.json"
        if not f.exists(): f.write_text(canon({c:secrets.token_hex(32) for c in ("M","C","V")}))
        self.keys=json.loads(f.read_text())
        self.ledgers={c:Ledger(root/(c+".sqlite"),c,self.keys) for c in ("M","C","V")}
    def proposed(self,attempt,reads,target,new,approved=True):
        if not approved: raise ValueError("not an approved voting result")
        # In real deployment the final ballot result and dependency manifest are
        # authoritative chaincode outputs, not caller-provided fields.
        if target in reads: raise ValueError("read/write same key unsupported in this reference")
        snapshot=[dict(channel=c,key=k,version=v,allowed=bool(val)) for c,k in sorted(set(reads)) for v,val in [self.ledgers[c].read(k)]]
        c,k=target; v,_=self.ledgers[c].read(k)
        p=dict(attempt=attempt,approved=True,reads=snapshot,target=dict(channel=c,key=k,expected=v,new=new))
        with self.ledgers["V"].tx() as db:
            old=db.execute("SELECT h,body FROM proposal WHERE attempt=?",(attempt,)).fetchone()
            if old:
                if old[0]!=digest(p): raise ValueError("attempt already bound")
            else: db.execute("INSERT INTO proposal VALUES(?,?,?)",(attempt,digest(p),canon(p)))
        return p
    def load(self,attempt):
        with self.ledgers["V"].tx() as db:
            row=db.execute("SELECT h,body FROM proposal WHERE attempt=?",(attempt,)).fetchone()
        if row is None: raise KeyError(attempt)
        p=json.loads(row[1]); assert row[0]==digest(p); return p
    def manifest(self,p):
        t=p["target"]
        return sorted([(r["channel"],r["key"],"R") for r in p["reads"]]+[(t["channel"],t["key"],"W")])
    def prepare(self,p,stop_after=None):
        if self.load(p["attempt"])!=p: raise ValueError("unauthorized proposal")
        receipts=[]
        for i,(c,k,mode) in enumerate(self.manifest(p)):
            res=self.ledgers[c].reserve(p,k,mode)
            if res is None: return None
            receipts.append(res)
            if stop_after==i+1: return None
        return receipts
    def seal(self,p,receipts):
        if self.load(p["attempt"])!=p or not p["approved"]: raise ValueError("unknown approval")
        if len(receipts)!=len(self.manifest(p)): raise ValueError("incomplete reservations")
        for (c,k,mode),envelope in zip(self.manifest(p),receipts):
            b=verify(self.keys,envelope,c)
            if (b["kind"],b["attempt"],b["h"],b["k"],b["mode"])!=("reservation",p["attempt"],digest(p),k,mode):
                raise ValueError("reservation mismatch")
            if mode=="W":
                if b["v"]!=p["target"]["expected"]: return None
            else:
                r=next(r for r in p["reads"] if r["channel"]==c and r["key"]==k)
                if not (r["allowed"] if b["v"]==r["version"] else bool(b["val"])): return None
        return signed(self.keys["V"],dict(issuer="V",kind="decision",attempt=p["attempt"],h=digest(p)))
    def release(self,p,proof,stop_after=None):
        for i,c in enumerate(sorted({c for c,_,_ in self.manifest(p)})):
            self.ledgers[c].release(p,proof)
            if stop_after==i+1: return
    def advance(self,attempt,crash_at=None,cancel=False):
        p=self.load(attempt); t=self.ledgers[p["target"]["channel"]]
        out=t.outcome(p)
        if out is None:
            if cancel: out=t.decision(p,"ABORT")
            else:
                receipts=self.prepare(p,stop_after=1 if crash_at=="partial_reserve" else None)
                if receipts is None or crash_at=="prepared": return None
                cert=self.seal(p,receipts)
                if crash_at=="sealed": return None
                out=t.decision(p,"COMMIT",cert) if cert else t.decision(p,"ABORT")
        if crash_at=="target": return None
        self.release(p,out,stop_after=1 if crash_at=="partial_release" else None)
        return out["body"]["status"]
