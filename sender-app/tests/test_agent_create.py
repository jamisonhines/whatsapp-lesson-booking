"""The sender agent runs create jobs (make-groups Task 4): `jobs/create-<id>.json` in, one result
`results/<id>.json` out, exactly {create_id, state, code, pressed, group_jid, left_open,
finished}. The walk itself (group_create.create) is a fake here, as the board's runner tests
faked it (FakeDeps): the agent's own order, switch, fence, version, idle wait, prechecks, the
pressing marker before the Create press, the result mapping and the restart rule are what is
tested. Every name and number is invented."""
from __future__ import annotations

import io
import json
import logging
import os
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

import helpers
import sender_helpers as ph
import test_group_walk as gw
from picker_fake import CreateFake
from sender import agent, common, fence, group_create, status, vguard
from test_sender_agent import AgentOps, Rng, snap_fn

NOON = datetime(2026, 10, 23, 12, 0, tzinfo=helpers.TEST_TZ).timestamp()
CID = "gabcdefghijklmnopqrst"
NAME = "Zurabsecret, Zermatt lessons"
MEMBER = "+999555711122"
OWN_JID = "999500005006@s.whatsapp.net"
GJID = "120363012345678901@g.us"
KEYS = {"create_id", "state", "code", "pressed", "group_jid", "left_open", "finished"}

MADE = {"result": "ok", "create_presses": 1, "stopped_at": None, "walk": "ok",
        "backout": "not_run_after_create", "steps": [], "left_open": False,
        "db": {"groups_before": 0, "groups_after": 1, "group_jid": GJID}}
DRY_OK = {"result": "ok", "create_presses": 0, "stopped_at": None, "walk": "ok",
          "backout": "ok", "steps": [], "left_open": False, "db": None}


def create_body(cid=CID, name=NAME, members=(MEMBER,), created_at="2026-10-23T12:00:00+04:00",
                dry=None):
    body = {"create_id": cid, "name": name, "members": list(members), "created_at": created_at}
    if dry is not None:
        body["dry"] = dry
    return body


class WalkNative:
    """The walk's native as the agent sees it: only press_create is reached here. `probe` is
    called at the native press, so a test can see what was on disk at that moment."""

    def __init__(self, code="ok", probe=None):
        self.code, self.probe, self.presses = code, probe, []

    def press_create(self, path, expect=None):
        self.presses.append(self.probe() if self.probe else True)
        return self.code


class FakeMaker:
    """The agent's create side (agent.RealMaker's methods). create() presses Create through the
    native it is given when `press` is True and the job is not dry, as the real walk does once
    the name is proven; then returns `out` (group_create.create's dict)."""

    def __init__(self, out=None, state="empty", press=None, raises=None, native_code="ok"):
        self.out = dict(MADE if out is None else out)
        self.state = {"groups": []} if state == "empty" else state  # None: unreadable
        self.press = (self.out.get("create_presses") or 0) > 0 if press is None else press
        self.raises, self.native_code = raises, native_code
        self.creates, self.reads, self.natives = [], 0, []
        self.probe = None
        self.press_codes = []

    def reader(self):
        def read():
            self.reads += 1
            return None if self.state is None else json.loads(json.dumps(self.state))
        return read

    def native(self):
        n = WalkNative(self.native_code, self.probe)
        self.natives.append(n)
        return n

    own = None  # what RealMaker.own_jid() would read from WhatsApp's settings

    def own_jid(self):
        return self.own

    def create(self, native, read, now, plan, dry, own_jid, may_press=None):
        self.creates.append((plan, dry, own_jid))
        self.gate = may_press
        read()
        if self.press and not dry:
            self.press_codes.append(native.press_create([0, 9, 0, 0, 2], None))
        if self.raises:
            raise self.raises
        return dict(self.out)


class CreateCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name) / "home"
        for d in (common.jobs_dir(self.home), common.results_dir(self.home)):
            d.mkdir(parents=True)
        self.cfg = {"allow_jids": None, "create": True, "own_jid": OWN_JID}
        self.clock = [NOON]
        self.slept = []
        self.rng = Rng()
        ph.prove_version(self.home)  # sends proven
        self.sp = common.state_path(self.home)
        vguard.prove_create(self.sp, ph.WA_VERSION, "gproof", "2026-10-23T11:00:00+04:00")

    def tearDown(self):
        self._tmp.cleanup()

    def put(self, body=None, name=None):
        body = create_body() if body is None else body
        p = common.jobs_dir(self.home) / (name or f"create-{body['create_id']}.json")
        p.write_text(json.dumps(body))
        return p

    def sleep(self, s):
        self.slept.append(s)
        self.clock[0] += s

    def handle(self, path, ops=None, maker=None):
        return agent.handle(path, self.cfg, ops or AgentOps(), home=self.home,
                            now=lambda: self.clock[0], sleep=self.sleep, rng=self.rng,
                            maker=maker or FakeMaker())

    def result(self, cid=CID):
        return json.loads((common.results_dir(self.home) / f"{cid}.json").read_text())

    def marker(self, cid=CID):
        return common.results_dir(self.home) / f"pressing-{cid}"

    def sends(self):
        return fence.load(self.sp)

    def assertShape(self, res):
        self.assertEqual(set(res), KEYS)
        self.assertIsInstance(res["pressed"], int)
        self.assertIsInstance(res["left_open"], bool)
        self.assertIsInstance(res["finished"], str)


class SwitchAndStaleTest(CreateCase):
    def test_create_off_refuses(self):
        for cfg in ({"allow_jids": None, "own_jid": OWN_JID},
                    {"allow_jids": None, "own_jid": OWN_JID, "create": False}):
            self.cfg = cfg
            maker, ops = FakeMaker(), AgentOps()
            p = self.put()
            res = self.handle(p, ops, maker)
            self.assertShape(res)
            self.assertEqual((res["state"], res["code"], res["pressed"], res["group_jid"]),
                             ("failed", "create_off", 0, None))
            self.assertEqual(maker.creates, [])
            self.assertNotIn("make_frontmost", ops.calls)
            self.assertFalse(self.marker().exists())
            self.assertFalse(p.exists())
            self.assertEqual(self.result(), res)
            os.unlink(common.results_dir(self.home) / f"{CID}.json")

    def test_stale_job_refused(self):
        for created in ("2026-10-23T11:54:59+04:00", "2026-10-23T12:00:30+04:00"):
            maker, ops = FakeMaker(), AgentOps()
            res = self.handle(self.put(create_body(created_at=created)), ops, maker)
            self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "stale", 0))
            self.assertEqual(maker.creates, [])
            self.assertNotIn("make_frontmost", ops.calls)
            os.unlink(common.results_dir(self.home) / f"{CID}.json")

    def test_bad_job_is_failed_in_the_create_shape(self):
        p = self.put(dict(create_body(), extra=1))
        maker = FakeMaker()
        res = self.handle(p, maker=maker)
        self.assertShape(res)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "bad_job", 0))
        self.assertEqual(self.result(), res)
        self.assertEqual(maker.creates, [])
        self.assertFalse(p.exists())

    def test_a_create_whose_result_exists_is_ignored(self):
        self.handle(self.put())
        before = self.result()
        maker = FakeMaker()
        self.assertIsNone(self.handle(self.put(), maker=maker))
        self.assertEqual(maker.creates, [])
        self.assertEqual(self.result(), before)


class MadeTest(CreateCase):
    def test_made_writes_jid(self):
        maker, ops = FakeMaker(), AgentOps()
        maker.probe = lambda: self.marker().exists()
        p = self.put()
        res = self.handle(p, ops, maker)
        self.assertShape(res)
        self.assertEqual((res["create_id"], res["state"], res["code"], res["pressed"],
                          res["group_jid"], res["left_open"]),
                         (CID, "made", None, 1, GJID, False))
        self.assertEqual(self.result(), res)
        # the marker existed at the native press, and is gone once the result is written
        self.assertEqual(maker.natives[0].presses, [True])
        self.assertFalse(self.marker().exists())
        self.assertFalse(p.exists())
        plan, dry, own = maker.creates[0]
        self.assertEqual((plan.name, tuple(plan.members), plan.dry, dry, own),
                         (NAME, (MEMBER,), False, False, OWN_JID))
        self.assertIn("make_frontmost", ops.calls)
        self.assertIn("front_app", ops.front_log)  # the app in front read, for the restore
        self.assertEqual(os.stat(common.results_dir(self.home) / f"{CID}.json").st_mode & 0o777,
                         0o600)

    def test_prechecks_use_the_db_read_and_refuse_before_any_press(self):
        cases = [
            (FakeMaker(state=None), "db_unreadable"),
            (FakeMaker(state={"groups": [{"name": NAME.upper()}]}), "name_already_used"),
        ]
        for maker, code in cases:
            res = self.handle(self.put(), maker=maker)
            self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", code, 0))
            self.assertEqual(maker.creates, [])
            self.assertGreaterEqual(maker.reads, 1)
            os.unlink(common.results_dir(self.home) / f"{CID}.json")
        maker = FakeMaker()
        res = self.handle(self.put(create_body(members=("+999500005006",))), maker=maker)
        self.assertEqual((res["state"], res["code"]), ("failed", "member_is_own_number"))
        self.assertEqual(maker.creates, [])

    def test_raise_happens_before_the_prechecks_and_a_failed_raise_stops(self):
        class NoRaise(AgentOps):
            def make_frontmost(self):
                self.calls.append("make_frontmost")
                return "no_window", None, False
        maker = FakeMaker()
        res = self.handle(self.put(), NoRaise(), maker)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "no_window", 0))
        self.assertEqual((maker.creates, maker.reads), ([], 0))

    def test_frontmost_read_back_late_is_asked_again(self):
        # Live on the Air, 2026-12-22: the raise said ok, but the app read back not frontmost
        # at once (macOS switches apps a moment later); it is asked again, about 2 s at most.
        class Late(AgentOps):
            fronts = [False, False, True]

            def make_frontmost(self):
                self.calls.append("make_frontmost")
                return "ok", "frontmost", Late.fronts.pop(0)
        maker, ops = FakeMaker(), Late()
        res = self.handle(self.put(), ops, maker)
        self.assertEqual(res["state"], "made", res)
        self.assertEqual(ops.calls.count("make_frontmost"), 3)

    def test_never_frontmost_after_the_tries_stops(self):
        class Never(AgentOps):
            def make_frontmost(self):
                self.calls.append("make_frontmost")
                return "ok", "frontmost", False
        maker, ops = FakeMaker(), Never()
        res = self.handle(self.put(), ops, maker)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "not_frontmost", 0))
        self.assertEqual(ops.calls.count("make_frontmost"), 5)
        self.assertEqual(maker.creates, [])

    def test_version_unproven_for_creates_refuses_a_real_job(self):
        # proven for sends only: a real create is refused before the idle wait
        ph.prove_version(self.home)
        maker, ops = FakeMaker(), AgentOps()
        res = self.handle(self.put(), ops, maker)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "version_unproven", 0))
        self.assertEqual(maker.creates, [])
        self.assertEqual(ops.idle_reads, 0)

    def test_user_active_refuses(self):
        ops = AgentOps()
        ops.idle_readings = {"any": 0.1, "key": 0.1, "click": 0.1}
        maker = FakeMaker()
        res = self.handle(self.put(), ops, maker)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "user_active", 0))
        self.assertEqual(maker.creates, [])
        self.assertNotIn("make_frontmost", ops.calls)


class FailedAndUnknownTest(CreateCase):
    def test_failed_before_press_no_marker(self):
        out = dict(DRY_OK, result="number_not_found", stopped_at=5, walk="number_not_found")
        maker = FakeMaker(out=out)
        res = self.handle(self.put(), maker=maker)
        self.assertShape(res)
        self.assertEqual((res["state"], res["code"], res["pressed"], res["group_jid"],
                          res["left_open"]), ("failed", "number_not_found", 0, None, False))
        self.assertEqual(maker.natives[0].presses, [])
        self.assertFalse(self.marker().exists())
        self.assertEqual(self.sends(), [])  # no press, no fence slot used

    def test_failed_backout_keeps_left_open(self):
        out = dict(DRY_OK, result="backout_failed", walk="number_not_found",
                   backout="backout_failed", left_open=True)
        res = self.handle(self.put(), maker=FakeMaker(out=out))
        self.assertEqual((res["state"], res["code"], res["pressed"], res["left_open"]),
                         ("failed", "backout_failed", 0, True))

    def test_unknown_when_proof_fails(self):
        out = dict(MADE, result="create_db_members_mismatch",
                   db={"groups_before": 0, "groups_after": 1, "group_jid": None})
        res = self.handle(self.put(), maker=FakeMaker(out=out))
        self.assertShape(res)
        self.assertEqual((res["state"], res["code"], res["pressed"], res["group_jid"],
                          res["left_open"]),
                         ("unknown", "create_db_members_mismatch", 1, None, False))
        self.assertFalse(self.marker().exists())

    def test_left_open_after_create_is_unknown(self):
        out = dict(MADE, result="create_left_open", left_open=True)
        res = self.handle(self.put(), maker=FakeMaker(out=out))
        self.assertEqual((res["state"], res["code"], res["pressed"], res["left_open"]),
                         ("unknown", "create_left_open", 1, True))

    def test_a_press_counted_before_a_failure_is_unknown_never_failed(self):
        # the native press refused (its live re-check): the press was counted, so unknown
        out = dict(MADE, result="control_changed", walk="control_changed", stopped_at=9,
                   left_open=True, db={"group_jid": None})
        res = self.handle(self.put(), maker=FakeMaker(out=out, native_code="control_changed"))
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("unknown", "control_changed", 1))

    def test_an_exception_after_the_press_is_unknown(self):
        maker = FakeMaker(raises=RuntimeError("boom"))
        res = self.handle(self.put(), maker=maker)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("unknown", "internal_error", 1))
        self.assertFalse(self.marker().exists())

    def test_an_exception_before_any_press_is_failed(self):
        maker = FakeMaker(out=DRY_OK, press=False, raises=RuntimeError("boom"))
        res = self.handle(self.put(), maker=maker)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "internal_error", 0))


class RestartTest(CreateCase):
    def test_restart_with_marker_is_unknown_never_pressed(self):
        # Review Focus 2: the sender stopped between the Create press and its result
        common.write_json_atomic(self.marker(), {"create_id": CID, "at": "x"})
        self.assertEqual(agent.recover(self.home), [CID])
        res = self.result()
        self.assertShape(res)
        self.assertEqual((res["create_id"], res["state"], res["code"], res["pressed"],
                          res["group_jid"]), (CID, "unknown", "restart_after_press", 1, None))
        self.assertFalse(self.marker().exists())
        maker = FakeMaker()
        self.assertIsNone(self.handle(self.put(), maker=maker))  # the job comes round: ignored
        self.assertEqual(maker.creates, [])
        self.assertEqual(self.result(), res)

    def test_a_marker_found_when_the_job_comes_round_is_unknown_never_pressed(self):
        common.write_json_atomic(self.marker(), {"create_id": CID, "at": "x"})
        maker, ops = FakeMaker(), AgentOps()
        res = self.handle(self.put(), ops, maker)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("unknown", "restart_after_press", 1))
        self.assertEqual(maker.creates, [])
        self.assertNotIn("make_frontmost", ops.calls)
        self.assertFalse(self.marker().exists())

    def test_recover_keeps_send_markers_in_the_send_shape(self):
        common.write_json_atomic(common.results_dir(self.home) / "pressing-s41",
                                 {"send_id": "s41", "at": "x"})
        agent.recover(self.home)
        res = json.loads((common.results_dir(self.home) / "s41.json").read_text())
        self.assertEqual((res["send_id"], res["state"], res["pressed"]),
                         ("s41", "unknown", True))


class DryTest(CreateCase):
    def setUp(self):
        super().setUp()
        ph.prove_version(self.home)  # sends proven, creates not: a dry run needs no proof

    def test_dry_records_create_proof(self):
        self.assertFalse(vguard.is_create_proven(self.sp, ph.WA_VERSION))
        maker = FakeMaker(out=DRY_OK)
        res = self.handle(self.put(create_body(dry=True)), maker=maker)
        self.assertShape(res)
        self.assertEqual((res["state"], res["code"], res["pressed"], res["group_jid"],
                          res["left_open"]), ("dry", None, 0, None, False))
        self.assertEqual(maker.creates[0][1], True)
        self.assertTrue(vguard.is_create_proven(self.sp, ph.WA_VERSION))
        self.assertTrue(vguard.is_proven(self.sp, ph.WA_VERSION))  # the send list kept
        self.assertEqual(vguard.load_create(self.sp)[-1]["create_id"], CID)
        self.assertFalse(self.marker().exists())
        self.assertEqual(self.sends(), [])

    def test_a_failed_dry_run_proves_nothing(self):
        out = dict(DRY_OK, result="number_not_found", walk="number_not_found", stopped_at=5)
        res = self.handle(self.put(create_body(dry=True)), maker=FakeMaker(out=out))
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "number_not_found", 0))
        self.assertFalse(vguard.is_create_proven(self.sp, ph.WA_VERSION))

    def test_a_dry_run_never_presses_even_if_the_walk_asks(self):
        maker = FakeMaker(out=DRY_OK, press=True)
        maker.probe = lambda: self.marker().exists()
        orig = maker.create

        def pressing(native, read, now, plan, dry, own_jid, may_press=None):
            maker.press_codes.append(native.press_create([0], None))
            return orig(native, read, now, plan, dry, own_jid, may_press)
        maker.create = pressing
        self.handle(self.put(create_body(dry=True)), maker=maker)
        self.assertEqual(maker.natives[0].presses, [])
        self.assertNotEqual(maker.press_codes[0], "ok")
        self.assertFalse(self.marker().exists())
        self.assertEqual(self.sends(), [])

    def test_a_dry_run_whose_whatsapp_changed_proves_nothing(self):
        class Updated(AgentOps):
            reads = 0

            def wa_version(self):
                Updated.reads += 1
                return ph.WA_VERSION if Updated.reads == 1 else "99.0.2"
        res = self.handle(self.put(create_body(dry=True)), Updated(), FakeMaker(out=DRY_OK))
        self.assertEqual(res["state"], "dry")
        self.assertFalse(vguard.is_create_proven(self.sp, ph.WA_VERSION))


class FenceTest(CreateCase):
    def test_create_takes_fence_slot(self):
        self.handle(self.put())
        self.assertEqual(self.sends(), [NOON])

    def test_day_cap_refuses_before_the_walk(self):
        common.write_json_atomic(self.sp, {**json.loads(self.sp.read_text()),
                                           "sends": [NOON - 3600 * 2 - i for i in range(40)]})
        maker, ops = FakeMaker(), AgentOps()
        res = self.handle(self.put(), ops, maker)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "rate_day", 0))
        self.assertEqual(maker.creates, [])
        self.assertNotIn("make_frontmost", ops.calls)

    def test_gap_after_a_send_waits_before_anything(self):
        common.write_json_atomic(self.sp, {**json.loads(self.sp.read_text()), "sends": [NOON - 5]})
        self.rng.value = 4
        self.handle(self.put())
        self.assertEqual(self.slept[0], fence.MIN_GAP + 4 - 5)
        a, b = self.sends()
        self.assertGreaterEqual(b - a, fence.MIN_GAP)


class TakeTurnsTest(CreateCase):
    def serve(self, ops, maker, loops):
        class Native:
            def trusted(self):
                return True

            def whatsapp_version(self):
                return ph.WA_VERSION
        return agent.serve(self.cfg, ops, home=self.home, native=Native(), snap=snap_fn(),
                           now=lambda: self.clock[0], sleep=self.sleep, rng=self.rng,
                           loops=loops, census=lambda home: {"at": "x", "name_unknown": {}, "subjectless_groups": {}},
                           maker=maker)

    def test_send_job_and_create_job_take_turns(self):
        send = common.jobs_dir(self.home) / "job-41.json"
        send.write_text(json.dumps(ph.job()))
        create = self.put()
        os.utime(send, (NOON - 10, NOON - 10))
        os.utime(create, (NOON - 5, NOON - 5))
        maker = FakeMaker()
        self.serve(AgentOps(), maker, loops=1)
        self.assertEqual(json.loads((common.results_dir(self.home) / "41.json").read_text())
                         ["state"], "sent")
        self.assertFalse((common.results_dir(self.home) / f"{CID}.json").exists())
        self.assertTrue(create.exists())
        self.clock[0] += 60  # past the send's gap
        self.serve(AgentOps(), maker, loops=1)
        self.assertEqual(self.result()["state"], "made")
        self.assertFalse(create.exists())
        # this second process ran only the create: a create is never the last send
        self.assertIsNone(json.loads(common.status_path(self.home).read_text())["last_send"])

    def test_an_older_create_goes_first(self):
        send = common.jobs_dir(self.home) / "job-41.json"
        send.write_text(json.dumps(ph.job()))
        create = self.put()
        os.utime(create, (NOON - 10, NOON - 10))
        os.utime(send, (NOON - 5, NOON - 5))
        self.serve(AgentOps(), FakeMaker(), loops=1)
        self.assertEqual(self.result()["state"], "made")
        self.assertTrue(send.exists())


class StatusTest(CreateCase):
    class Native:
        def __init__(self, version=ph.WA_VERSION):
            self.version = version

        def trusted(self):
            return True

        def whatsapp_version(self):
            return self.version

    def test_status_reports_create_guard(self):
        st = agent.write_status(self.home, native=self.Native(), snap=snap_fn())
        self.assertEqual(st["create_guard"], {"version": ph.WA_VERSION, "proven": True})
        on_disk = json.loads(common.status_path(self.home).read_text())
        self.assertEqual(on_disk["create_guard"], st["create_guard"])
        # proven for sends only is not proven for creates
        ph.prove_version(self.home)
        st = agent.write_status(self.home, native=self.Native(), snap=snap_fn())
        self.assertEqual(st["create_guard"], {"version": ph.WA_VERSION, "proven": False})
        self.assertTrue(st["version_guard"]["proven"])
        st = agent.write_status(self.home, native=self.Native(None), snap=snap_fn())
        self.assertEqual(st["create_guard"], {"version": None, "proven": False})


class NoNamesTest(CreateCase):
    def test_results_and_logs_hold_no_name_or_number(self):
        buf = io.StringIO()
        h = logging.StreamHandler(buf)
        agent.log.addHandler(h)
        agent.log.setLevel(logging.INFO)
        try:
            self.handle(self.put())
            out = dict(DRY_OK, result="number_not_found", walk="number_not_found")
            self.handle(self.put(create_body(cid="gzzzzzzzzzzzzzzzzzzzz")),
                        maker=FakeMaker(out=out))
            self.handle(self.put(dict(create_body(cid="gyyyyyyyyyyyyyyyyyyyy"), extra=1)))
        finally:
            agent.log.removeHandler(h)
        text = buf.getvalue() + "".join(
            p.read_text() for p in common.results_dir(self.home).iterdir())
        for secret in ("Zurabsecret", "Zermatt", "555711122", "500005006"):
            self.assertNotIn(secret, text)
        self.assertIn("state=made", buf.getvalue())


class RealWalkTest(CreateCase):
    """The agent around the real group_create.create, on the scripted WhatsApp (CreateFake):
    the marker is on disk when Create is pressed, and the walk's own output maps as the fake
    maker's does. Every name and number is invented (test_group_walk's)."""

    def maker(self, fake, new=None):
        test = self

        class Maker:
            def reader(self):
                return gw.reader(fake, new)

            def native(self):
                return fake

            def own_jid(self):
                return None

            def create(self, native, read, now, plan, dry, own_jid, may_press=None):
                test.plan = plan
                return group_create.create(native, read, lambda: gw.START, plan, dry, own_jid,
                                           may_press=may_press)
        return Maker()

    def setUp(self):
        super().setUp()
        self.cfg["own_jid"] = gw.SELF_PJID
        self.clock[0] = gw.START

    def body(self, dry=None):
        at = datetime.fromtimestamp(gw.START, helpers.TEST_TZ).isoformat()
        return create_body(name=gw.NAME, members=(gw.US, gw.GE), created_at=at, dry=dry)

    def fake(self, **kw):
        test = self

        class Probe(CreateFake):
            seen = []

            def press_create(self, path, expect=None):
                Probe.seen.append(test.marker().exists())
                return super().press_create(path, expect)
        return Probe(**kw)

    def test_the_walk_steps_are_kept_beside_the_result_without_names_or_numbers(self):
        # Live on the Air, 2026-12-22: a dry run stopped at step 3 and nothing said why. The
        # steps (label-free outlines) go to results/<id>.steps.json for the diagnosis.
        f = self.fake()
        self.handle(self.put(self.body(dry=True)), maker=self.maker(f))
        p = common.results_dir(self.home) / f"{CID}.steps.json"
        steps = json.loads(p.read_text())
        self.assertEqual(steps["create_id"], CID)
        self.assertIn(8, [s.get("step") for s in steps["steps"]])
        self.assertEqual(p.stat().st_mode & 0o777, 0o600)
        text = p.read_text()
        for secret in (gw.NAME, gw.US[-9:], gw.GE[-9:], gw.SELF_PJID.split("@")[0][-9:]):
            self.assertNotIn(secret, text)

    def test_made_through_the_real_walk(self):
        f = self.fake()
        res = self.handle(self.put(self.body()), maker=self.maker(f))
        self.assertEqual((res["state"], res["code"], res["pressed"], res["group_jid"],
                          res["left_open"]), ("made", None, 1, "120363000000000099@g.us", False))
        self.assertEqual((f.create_calls, type(f).seen), (1, [True]))
        self.assertFalse(self.marker().exists())
        self.assertEqual(self.sends(), [gw.START])

    def test_alert_after_create_is_unknown_left_open_nothing_pressed_after(self):
        f = self.fake(after_create="alert")
        res = self.handle(self.put(self.body()), maker=self.maker(f))
        self.assertEqual((res["state"], res["pressed"], res["left_open"]), ("unknown", 1, True))
        at = next(i for i, c in enumerate(f.calls) if c[0] == "press_create")
        self.assertEqual([c for c in f.calls[at + 1:] if c[0] in ("press", "press_create")], [])

    def test_a_number_not_found_is_failed_with_no_marker(self):
        f = self.fake(found2_rows=0)  # member 2's search finds no one
        res = self.handle(self.put(self.body()), maker=self.maker(f))
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "number_not_found", 0))
        self.assertEqual((f.create_calls, type(f).seen), (0, []))
        self.assertEqual(self.sends(), [])

    def test_dry_through_the_real_walk_proves_the_version(self):
        ph.prove_version(self.home)
        f = self.fake()
        res = self.handle(self.put(self.body(dry=True)), maker=self.maker(f))
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("dry", None, 0))
        self.assertEqual(f.create_calls, 0)
        self.assertTrue(vguard.is_create_proven(self.sp, ph.WA_VERSION))


if __name__ == "__main__":
    unittest.main()


class FinalReviewFixTest(CreateCase):
    """Final review fixes: the job age is checked again right before Create (a walk can be
    long), and the account's own number comes from WhatsApp's settings when config has none."""

    def test_the_gate_at_the_press_refuses_a_job_that_grew_old_during_the_walk(self):
        maker = FakeMaker()
        self.handle(self.put(), maker=maker)
        self.assertIsNotNone(maker.gate)
        self.clock[0] = NOON + 299
        self.assertIsNone(maker.gate())
        self.clock[0] = NOON + 301
        self.assertEqual(maker.gate(), "stale")

    def test_a_dry_job_gets_the_gate_too(self):
        maker = FakeMaker(out=DRY_OK)
        self.handle(self.put(create_body(dry=True)), maker=maker)
        self.clock[0] = NOON + 301
        self.assertEqual(maker.gate(), "stale")

    def test_own_number_read_from_whatsapp_when_config_has_none(self):
        del self.cfg["own_jid"]
        maker = FakeMaker()
        maker.own = OWN_JID
        res = self.handle(self.put(), maker=maker)
        self.assertEqual(res["state"], "made", res)
        self.assertEqual(maker.creates[0][2], OWN_JID)

    def test_config_own_jid_wins_over_whatsapp(self):
        maker = FakeMaker()
        maker.own = "999500009999@s.whatsapp.net"
        self.handle(self.put(), maker=maker)
        self.assertEqual(maker.creates[0][2], OWN_JID)

    def test_no_own_number_anywhere_is_refused_before_the_walk(self):
        del self.cfg["own_jid"]
        maker = FakeMaker()
        res = self.handle(self.put(), maker=maker)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "own_number_unknown", 0))
        self.assertEqual(maker.creates, [])


class RealMakerOwnJidTest(unittest.TestCase):
    """agent.RealMaker.own_jid(): OwnJabberID from WhatsApp's shared settings file (the file the
    plugin reads too), only when it is a phone JID."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name)
        self.prefs = common.wa_db_path(self.home).parent / "Library" / "Preferences"
        self.prefs.mkdir(parents=True)

    def tearDown(self):
        self._tmp.cleanup()

    def write(self, data):
        import plistlib
        with open(self.prefs / "group.net.whatsapp.WhatsApp.shared.plist", "wb") as fh:
            plistlib.dump(data, fh, fmt=plistlib.FMT_BINARY)

    def test_reads_the_phone_jid(self):
        self.write({"OwnJabberID": OWN_JID, "lid": "123456789012345@lid"})
        self.assertEqual(agent.RealMaker(self.home).own_jid(), OWN_JID)

    def test_missing_file_or_key_or_bad_value_is_none(self):
        self.assertIsNone(agent.RealMaker(self.home).own_jid())
        self.write({"lid": "123456789012345@lid"})
        self.assertIsNone(agent.RealMaker(self.home).own_jid())
        self.write({"OwnJabberID": "123456789012345@lid"})
        self.assertIsNone(agent.RealMaker(self.home).own_jid())
        (self.prefs / "group.net.whatsapp.WhatsApp.shared.plist").write_bytes(b"not a plist")
        self.assertIsNone(agent.RealMaker(self.home).own_jid())
