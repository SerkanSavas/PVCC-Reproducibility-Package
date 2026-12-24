import tempfile, unittest
from pvcc_reference import Coordinator

class Tests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.root=self.tmp.name
        self.c=Coordinator(self.root); self.M=self.c.ledgers["M"]; self.C=self.c.ledgers["C"]
        self.M.seed("eligible",True); self.M.seed("member",False)
        self.C.seed("quorum",True); self.C.seed("section",False); self.C.seed("unrelated",True)
    def tearDown(self): self.tmp.cleanup()
    def p(self,a="1",target=("C","section"),deps=(("M","eligible"),("C","quorum"))):
        return self.c.proposed(a,deps,target,True)
    def test_benign_drift(self):
        self.p(); self.C.update("unrelated",False); self.M.update("eligible",True)
        self.assertEqual(self.c.advance("1"),"COMMIT"); self.assertEqual(self.C.read("section"),(1,True))
    def test_revocation(self):
        self.p(); self.M.update("eligible",False)
        self.assertEqual(self.c.advance("1"),"ABORT"); self.assertEqual(self.C.read("section"),(0,False))
    def test_stale_target(self):
        self.p(); self.C.update("section",True)
        self.assertEqual(self.c.advance("1"),"ABORT"); self.assertEqual(self.C.read("section")[0],1)
    def test_replay(self):
        self.p(); self.assertEqual(self.c.advance("1"),"COMMIT")
        for _ in range(4): self.assertEqual(self.c.advance("1"),"COMMIT")
        self.assertEqual(self.C.read("section")[0],1)
    def test_recover_each_boundary(self):
        for i,point in enumerate(("partial_reserve","prepared","sealed","target","partial_release")):
            key="s"+str(i); self.C.seed(key,False); self.p(str(i),("C",key))
            self.c.advance(str(i),crash_at=point); self.c=Coordinator(self.root)
            self.assertEqual(self.c.advance(str(i)),"COMMIT"); self.assertEqual(self.C.read(key)[0],1)
            self.assertEqual(self.C.count_locks()+self.M.count_locks(),0)
    def test_abort_fence(self):
        p=self.p(); receipts=self.c.prepare(p); cert=self.c.seal(p,receipts)
        self.assertEqual(self.c.advance("1",cancel=True),"ABORT")
        self.assertEqual(self.C.decision(p,"COMMIT",cert)["body"]["status"],"ABORT")
        with self.assertRaises(ValueError): self.M.reserve(p,"eligible","R")
    def test_guard_blocks_revocation(self):
        self.p(); self.c.prepare(self.c.load("1"))
        self.assertFalse(self.M.update("eligible",False))
        self.assertEqual(self.c.advance("1"),"COMMIT"); self.assertTrue(self.M.update("eligible",False))
    def test_wrong_proof(self):
        p=self.p(); self.c.prepare(p); q=self.p("2",("M","member"))
        r=self.M.decision(q,"ABORT")
        with self.assertRaises(ValueError): self.M.release(p,r)
    def test_shared_read_and_target_conflict(self):
        p=self.p(); q=self.p("2",("M","member")); r=self.p("3")
        self.assertIsNotNone(self.c.prepare(p)); self.assertIsNotNone(self.c.prepare(q))
        self.assertIsNone(self.c.prepare(r))
        self.assertEqual(self.c.advance("1"),"COMMIT"); self.assertEqual(self.c.advance("3"),"ABORT")
        self.assertEqual(self.c.advance("2"),"COMMIT")
    def test_tampered_certificate(self):
        p=self.p(); cert=self.c.seal(p,self.c.prepare(p)); cert["body"]["h"]="fake"
        with self.assertRaises(ValueError): self.C.decision(p,"COMMIT",cert)
    def test_cross_write_conflict(self):
        self.M.seed("member2",True); self.C.seed("policy2",True)
        p=self.c.proposed("a",[("M","member2")],("C","policy2"),False)
        q=self.c.proposed("b",[("C","policy2")],("M","member2"),False)
        self.assertIsNotNone(self.c.prepare(p)); self.assertIsNone(self.c.prepare(q))
        self.assertEqual(self.c.advance("a"),"COMMIT"); self.assertEqual(self.c.advance("b"),"ABORT")
if __name__=="__main__": unittest.main(verbosity=2)
