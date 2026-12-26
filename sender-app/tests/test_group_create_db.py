"""make-groups Task 3: the DB proof returns the full group JID and sets the account aside by
config own_jid; the create prechecks in their order; create-proven versions kept apart from
send-proven ones. Every DB here is a fixture built from fixture/schema.sql in a temp folder."""
import helpers  # noqa: F401  sets the fake HOME before anything else runs
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from sender import group_create as ct
from sender import vguard
from picker_fake import CreateFake, presses

SCHEMA = Path(__file__).resolve().parent / "fixture" / "schema.sql"
START = 1_800_000_000
OWN_JID, OWN = "999500005006@s.whatsapp.net", "+999500005006"
SELF_LID = "111114485@lid"
US, GE, XX = "+15550104434", "+999555010559", "+15550001111"
M_US, M_GE, M_XX = "333337058@lid", "222221216@lid", "444440001@lid"
PHONES = {SELF_LID: [OWN], M_US: [US], M_GE: [GE], M_XX: [XX]}
NAME = "Anna, Zermatt lessons"
PLAN = ct.Plan(NAME, (US, GE))
NEW_JID = "120363401234567890@g.us"
OLD_JID = "120363400000000001@g.us"
VERSION = "25.30.12"


def phones_of(jid):
    return list(PHONES.get(jid, ()))


class Db:
    """A ChatStorage.sqlite from the fixture schema, with group sessions added on demand."""

    def __init__(self):
        self.dir = Path(tempfile.mkdtemp(prefix="lessons-test-groupdb-"))
        self.path = self.dir / "ChatStorage.sqlite"
        con = sqlite3.connect(self.path)
        con.executescript(SCHEMA.read_text())
        con.commit()
        con.close()

    def add(self, pk, jid, name, created, members=((SELF_LID, 1), (M_US, 1), (M_GE, 1)),
            creator=SELF_LID):
        con = sqlite3.connect(self.path)
        con.execute("INSERT INTO ZWAGROUPINFO (Z_PK, ZCHATSESSION, ZCREATIONDATE, ZCREATORJID)"
                    " VALUES (?,?,?,?)", (pk + 5000, pk, created - ct.CORE_DATA_EPOCH, creator))
        con.execute("INSERT INTO ZWACHATSESSION (Z_PK, ZCONTACTJID, ZPARTNERNAME, ZGROUPINFO,"
                    " ZSESSIONTYPE, ZLASTMESSAGEDATE) VALUES (?,?,?,?,1,?)",
                    (pk, jid, name, pk + 5000, created - ct.CORE_DATA_EPOCH))
        con.executemany("INSERT INTO ZWAGROUPMEMBER (ZCHATSESSION, ZMEMBERJID, ZISACTIVE)"
                        " VALUES (?,?,?)", [(pk, m, a) for m, a in members])
        con.commit()
        con.close()

    def read(self):
        return ct.db_state(self.path, phones_of)


def proof(db, before, plan=PLAN, own_jid=OWN_JID):
    sleeps = []
    out = ct.db_proof(before, db.read, sleeps.append, START, plan, own_jid)
    return out, sleeps


class DbProofTest(unittest.TestCase):
    def setUp(self):
        self.db = Db()
        self.db.add(7, OLD_JID, "Some old group", START - 10 ** 6)
        self.before = self.db.read()

    def test_proof_returns_full_jid(self):
        self.db.add(1695, NEW_JID, NAME, START + 2)
        out, sleeps = proof(self.db, self.before)
        self.assertEqual((out["ok"], out["code"], out["group_jid"]), (True, "ok", NEW_JID), out)
        self.assertTrue(out["group_jid"].endswith("@g.us"))
        self.assertEqual(sleeps, [], "proven on the first read")

    def test_proof_missing_member_is_mismatch(self):
        self.db.add(1695, NEW_JID, NAME, START + 2, members=((SELF_LID, 1), (M_US, 1)))
        out, sleeps = proof(self.db, self.before)
        self.assertEqual((out["ok"], out["code"], out["group_jid"]),
                         (False, "create_db_members_mismatch", None), out)
        self.assertEqual(sleeps, [ct.DB_GAP] * (ct.DB_READS - 1), "30 reads, 1 s apart")

    def test_proof_extra_member_is_mismatch(self):
        self.db.add(1695, NEW_JID, NAME, START + 2,
                    members=((SELF_LID, 1), (M_US, 1), (M_GE, 1), (M_XX, 1)))
        out, _ = proof(self.db, self.before)
        self.assertEqual((out["ok"], out["code"], out["group_jid"]),
                         (False, "create_db_members_mismatch", None), out)

    def test_proof_two_new_groups_is_unproven(self):
        self.db.add(1695, NEW_JID, NAME, START + 2)
        self.db.add(1696, "120363401234567891@g.us", NAME, START + 2)
        out, _ = proof(self.db, self.before)
        self.assertIs(out["ok"], False, out)
        self.assertIsNone(out["group_jid"])
        self.assertNotEqual(out["code"], "ok")

    def test_proof_old_group_same_name_not_counted(self):
        db = Db()
        db.add(7, OLD_JID, NAME, START - 10 ** 6)
        before = db.read()
        out, sleeps = proof(db, before)
        self.assertEqual((out["ok"], out["code"], out["group_jid"]),
                         (False, "create_db_no_new_session", None), out)
        self.assertEqual(len(sleeps), ct.DB_READS - 1)
        db.add(1695, NEW_JID, NAME, START + 2)
        out, _ = proof(db, before)
        self.assertEqual((out["ok"], out["group_jid"]), (True, NEW_JID), out)

    def test_proof_old_creation_date_is_not_fresh(self):
        self.db.add(1695, NEW_JID, NAME, START - ct.FRESH_SLACK - 1)
        out, _ = proof(self.db, self.before)
        self.assertEqual((out["ok"], out["code"], out["group_jid"]),
                         (False, "create_db_not_fresh", None), out)

    def test_proof_other_name_is_mismatch(self):
        self.db.add(1695, NEW_JID, "Anna, zermatt lessons", START + 2)
        out, _ = proof(self.db, self.before)
        self.assertEqual((out["ok"], out["code"]), (False, "create_db_name_mismatch"), out)

    def test_proof_self_set_aside_by_own_jid_only(self):
        # the account's own row is set aside because it resolves to own_jid's number; without
        # own_jid nothing tells it from a stranger, so the proof fails closed
        self.db.add(1695, NEW_JID, NAME, START + 2, creator="999999999@lid")
        out, _ = proof(self.db, self.before)
        self.assertEqual((out["ok"], out["group_jid"]), (True, NEW_JID), out)
        out, _ = proof(self.db, self.before, own_jid=None)
        self.assertEqual((out["ok"], out["code"]), (False, "create_db_members_mismatch"), out)

    def test_proof_own_number_in_plan_is_mismatch(self):
        self.db.add(1695, NEW_JID, NAME, START + 2)
        out, _ = proof(self.db, self.before, plan=ct.Plan(NAME, (US, OWN)))
        self.assertEqual((out["ok"], out["code"]), (False, "create_db_members_mismatch"), out)

    def test_proof_holds_no_name_or_number(self):
        self.db.add(1695, NEW_JID, NAME, START + 2)
        blob = json.dumps(proof(self.db, self.before)[0])
        for s in (NAME, "Anna", US[1:], GE[1:], OWN[1:]):
            self.assertNotIn(s, blob)


class PrecheckTest(unittest.TestCase):
    def setUp(self):
        self.db = Db()
        self.db.add(7, OLD_JID, "Some old group", START - 10 ** 6)
        self.state = self.db.read()
        self.vstate = Path(tempfile.mkdtemp(prefix="lessons-test-vguard-")) / "state.json"
        vguard.prove_create(self.vstate, VERSION)

    def check(self, state=None, plan=PLAN, own_jid=OWN_JID, version=VERSION):
        return ct.prechecks(self.state if state is None else state, plan, own_jid, version,
                            self.vstate)

    def test_precheck_passes(self):
        self.assertIsNone(self.check())

    def test_precheck_name_already_used_casefold(self):
        for existing in ("ANNA, ZERMATT LESSONS", "anna, zermatt lessons",
                         "\uff21nna, Zermatt lessons"):
            with self.subTest(existing=existing):
                db = Db()
                db.add(9, OLD_JID, existing, START - 10 ** 6)
                self.assertEqual(self.check(state=db.read()), "name_already_used")
                # through create(): refused before anything is pressed (Review Focus 3)
                f = CreateFake()
                out = ct.create(f, db.read, lambda: START, PLAN, False, OWN_JID)
                self.assertEqual((out["result"], out["create_presses"]),
                                 ("name_already_used", 0), out)
                self.assertEqual((f.create_calls, presses(f)), (0, []))
        self.assertIsNone(self.check(plan=ct.Plan("Anna, Zermatt lessons 2", (US, GE))))

    def test_precheck_member_is_own_number(self):
        self.assertEqual(self.check(plan=ct.Plan(NAME, (US, OWN))), "member_is_own_number")
        f = CreateFake()
        out = ct.create(f, self.db.read, lambda: START, ct.Plan(NAME, (US, OWN)), False,
                        OWN_JID)
        self.assertEqual((out["result"], f.create_calls, presses(f)),
                         ("member_is_own_number", 0, []))

    def test_precheck_no_own_jid(self):
        self.assertEqual(self.check(own_jid=None), "own_number_unknown")
        self.assertEqual(self.check(own_jid=""), "own_number_unknown")
        f = CreateFake()
        out = ct.create(f, self.db.read, lambda: START, PLAN, True, None)
        self.assertEqual((out["result"], f.create_calls, presses(f)),
                         ("own_number_unknown", 0, []))

    def test_precheck_order(self):
        self.assertEqual(ct.prechecks(None, PLAN, None, None, self.vstate), "version_unproven")
        self.assertEqual(ct.prechecks(None, PLAN, None, VERSION, self.vstate), "db_unreadable")
        self.assertEqual(self.check(plan=ct.Plan(NAME, (US, OWN)), own_jid=None),
                         "own_number_unknown")
        db = Db()
        db.add(9, OLD_JID, NAME, START - 10 ** 6)
        self.assertEqual(self.check(state=db.read(), plan=ct.Plan(NAME, (US, OWN))),
                         "member_is_own_number")

    def test_create_version_not_proven_by_send_proof(self):
        path = Path(tempfile.mkdtemp(prefix="lessons-test-vguard-")) / "state.json"
        self.assertTrue(vguard.prove(path, VERSION, "s1", "2026-12-22T10:00:00+04:00"))
        self.assertIs(vguard.is_proven(path, VERSION), True)
        self.assertIs(vguard.is_create_proven(path, VERSION), False)
        real, dry = ct.Plan(NAME, (US, GE)), ct.Plan(NAME, (US, GE), True)
        self.assertEqual(ct.prechecks(self.state, real, OWN_JID, VERSION, path),
                         "version_unproven")
        self.assertIsNone(ct.prechecks(self.state, dry, OWN_JID, VERSION, path))
        self.assertIsNone(ct.prechecks(self.state, dry, OWN_JID, None, path),
                          "a dry job runs on any version")
        self.assertTrue(vguard.prove_create(path, VERSION))
        self.assertIs(vguard.is_create_proven(path, VERSION), True)
        self.assertIsNone(ct.prechecks(self.state, real, OWN_JID, VERSION, path))
        self.assertEqual(ct.prechecks(self.state, real, OWN_JID, "25.30.13", path),
                         "version_unproven")
        self.assertEqual(ct.prechecks(self.state, real, OWN_JID, None, path),
                         "version_unproven")
        raw = json.loads(path.read_text())
        self.assertEqual([e["version"] for e in raw["proven"]], [VERSION], "send list kept")
        self.assertEqual([e["version"] for e in raw["create_proven"]], [VERSION])
        self.assertEqual(raw.get("sends"), [], "the fence's sends kept")

    def test_create_proof_does_not_prove_sends(self):
        path = Path(tempfile.mkdtemp(prefix="lessons-test-vguard-")) / "state.json"
        self.assertTrue(vguard.prove_create(path, VERSION))
        self.assertIs(vguard.is_proven(path, VERSION), False)


class CreateJidTest(unittest.TestCase):
    def test_create_result_carries_group_jid_in_db(self):
        db = Db()
        db.add(7, OLD_JID, "Some old group", START - 10 ** 6)
        f = CreateFake()

        def read():
            if f.group_made and len(db.read()["groups"]) == 1:
                db.add(1695, NEW_JID, NAME, START + 2)
            return db.read()
        out = ct.create(f, read, lambda: START, PLAN, False, OWN_JID)
        self.assertEqual(out["result"], "ok", out)
        self.assertEqual(len(out), 8)
        self.assertEqual(out["db"]["group_jid"], NEW_JID)
        self.assertEqual(f.create_calls, 1)


if __name__ == "__main__":
    unittest.main()
