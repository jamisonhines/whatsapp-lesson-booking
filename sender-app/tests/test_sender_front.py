"""Round 3: put back the app the instructor had in front (design 2026-11-03-v1-design-send-own-user.md,
section 2, "Round 3"; brief 2026-11-05-v1-coder-brief-front-r3.md, clauses 1 to 6).

The agent reads the pid of the app in front once, right after the idle wait passes, and after
every run that got past the wait it puts that app back (`restore_front` step). Every native call
is a fake here (FakeOps.front, .alive, .restore_result): no test reaches the accessibility API,
an app or the keyboard's clock.

Mutations that must turn each class red are in the report
(2026-11-05-v1-coder-report-front-r3.md); the docstrings name the clause."""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import sender_helpers as ph
from sender import agent, ax, common, vguard
from sender import sender as sender_mod
from test_sender_agent import NOON, AgentOps, SendLiveAfterClear
from test_sender_flow import names, steps
from test_sender_idle import ALL, InputCheckCase, press_at, reading, type_return_sends

WA = ph.WA_PROCESS["pid"]       # WhatsApp's own pid in every fake
PREV, OTHER = 5151, 6262         # the app that was in front before, and one the person moved to
KEEP = object()                  # "leave the fake's default"
ROOT = Path(__file__).resolve().parent.parent

# the run kinds the clause 2 pins cover: kind -> (state, code, pressed, the run's own last step)
KINDS = {
    "sent": ("sent", "ok", True, "db_confirm"),
    "pre_press": ("failed", "user_input_during_send", False, "input_check"),
    "typed_stop": ("unknown", "user_input_maybe_sent", False, "input_check"),
    "dry": ("dry", "dry_stop", False, "dry_stop"),
    "raises": ("failed", "internal_error", False, None),
}


class FrontOps(AgentOps):
    """AgentOps whose front-app reads, liveness check and restore go into `events` (shared with
    the test's idle/lookup_chat/sleep events, so the order across them is one list) and whose
    restore also goes into `calls`, so it can be placed after the run's own calls."""

    def __init__(self, front=KEEP, alive=KEEP, restore_result=KEEP, events=None, **kw):
        super().__init__(**kw)
        if front is not KEEP:
            self.front = front
        if alive is not KEEP:
            self.alive = alive
        if restore_result is not KEEP:
            self.restore_result = restore_result
        self.events = [] if events is None else events

    def front_app(self):
        self.events.append(("front_app",))
        return super().front_app()

    def app_runs(self, pid):
        self.events.append(("app_runs", pid))
        return super().app_runs(pid)

    def restore_front(self, pid):
        self.events.append(("restore_front", pid))
        self.calls.append("restore_front")
        return super().restore_front(pid)


class BoomFrontOps(FrontOps):
    """run_send raises (the snapshot is the first thing it does)."""

    def ax_snapshot(self):
        raise RuntimeError("AX blew up")


class NamedPid(int):
    """A pid that carries an app name in its repr and str. If any code put the front value in a
    step or a log line (as a value or formatted), the name would show."""

    NAME = "Zebra Private Notes"

    def __repr__(self):
        return f"NamedPid({self.NAME})"

    __str__ = __repr__


SIDE = {"name": NamedPid.NAME, "bundle": "com.example.zebranotes",
        "path": "/Applications/Zebra Private Notes.app"}


class FrontCase(InputCheckCase):
    """InputCheckCase (the press check, the typed stop) with FrontOps. `self.events` holds every
    event in order; `fresh()` starts a run from nothing (own fake HOME, the clock at NOON)."""

    def fresh(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name) / "home"
        for d in (common.jobs_dir(self.home), common.results_dir(self.home)):
            d.mkdir(parents=True)
        self.clock[0] = NOON
        self.events.clear()
        ph.prove_version(self.home)

    def fops(self, **kw):
        return self.ops(base=FrontOps, events=self.events, **kw)

    def run_kind(self, kind, capture=True, **kw):
        """One run of that kind on a fresh HOME. kw: the FrontOps options. capture: a run that
        raises logs an ERROR line; True swallows it in an assertLogs. Returns (ops, res)."""
        self.fresh()
        if kind == "sent":
            ops = self.fops(**kw)
            return ops, self.run_job(ops)
        if kind == "pre_press":
            return self.at_press(press_at(key=2.5, click=555.0), base=FrontOps,
                                 events=self.events, **kw)
        if kind == "typed_stop":
            return self.run_checked(type_return_sends, base=FrontOps, events=self.events, **kw)
        if kind == "dry":
            ops = self.fops(**kw)
            return ops, self.run_job(ops, dict(ph.job(), dry=True))
        if kind == "raises":
            ops = self.ops(base=BoomFrontOps, events=self.events, **kw)
            if not capture:  # the caller captures the log itself (assertLogs does not nest)
                return ops, self.run_job(ops)
            with self.assertLogs("lessons-sender", "ERROR"):
                res = self.run_job(ops)
            return ops, res
        raise AssertionError(kind)

    def fields(self, res):
        return (res["state"], res["code"], res["pressed"], res["wa_pk"])

    def restore_step(self, res):
        found = [s for s in res["steps"] if s["step"] == "restore_front"]
        self.assertEqual(len(found), 1, res["steps"])
        self.assertEqual(res["steps"][-1], found[0], "the restore step is the last step")
        return found[0]

    def restores(self, ops):
        return [e for e in self.events if e[0] == "restore_front"]


class WhereTheFrontIsReadTest(FrontCase):
    """Clause 1: read once, after the passing idle read, before lookup_chat."""

    def test_1a_front_app_is_called_once_after_the_passing_idle_read_and_before_lookup_chat(self):
        # three reads: two not idle (each followed by a sleep), the third passes
        ops = self.fops(readings=[reading(0.1), reading(0.2), ALL, ALL], front=[PREV, WA])
        res = self.run_job(ops)
        self.assertEqual(self.fields(res), ("sent", "ok", True, 77))
        kinds = [e[0] for e in self.events]
        self.assertEqual(kinds[:7], ["idle", "sleep", "idle", "sleep", "idle", "front_app",
                                     "lookup_chat"], kinds)
        before_lookup = kinds[:kinds.index("lookup_chat")]
        self.assertEqual(before_lookup.count("front_app"), 1, "one read before WhatsApp is touched")
        self.assertEqual(kinds.count("front_app"), 2, "that read, and the restore's one read after")
        self.assertGreater(kinds.index("front_app", kinds.index("lookup_chat")),
                           kinds.index("lookup_chat"))

    def test_1a_a_dry_job_reads_it_at_the_same_place(self):
        ops = self.fops(front=PREV)
        self.run_job(ops, dict(ph.job(), dry=True))
        kinds = [e[0] for e in self.events]
        self.assertEqual(kinds[:3], ["idle", "front_app", "lookup_chat"], kinds)

    def test_1b_a_run_refused_by_the_idle_wait_never_reads_it(self):
        ops = self.fops(readings=reading(0.1))
        res = self.run_job(ops)
        self.assertEqual(self.fields(res), ("failed", "user_active", False, None))
        self.assertEqual(steps(res), ["version", "idle"], "and so no restore_front step")
        self.assertEqual((ops.front_reads, ops.front_log), (0, []))
        self.assertNotIn("front_app", [e[0] for e in self.events])
        self.assertNotIn("restore_front", names(ops))

    def test_1b_an_unreadable_idle_never_reads_it_either(self):
        ops = self.fops()
        ops.idle_readings = None
        res = self.run_job(ops)
        self.assertEqual(res["code"], "idle_unreadable")
        self.assertEqual(steps(res), ["version", "idle"])
        self.assertEqual((ops.front_reads, ops.front_log), (0, []))

    def test_1c_a_front_app_that_raises_does_not_change_the_outcome(self):
        base_ops, base = self.run_kind("sent")
        self.assertEqual(self.fields(base), ("sent", "ok", True, 77))
        ops, res = self.run_kind("sent", front=RuntimeError("AX read blew up"))
        self.assertEqual(self.fields(res), self.fields(base))
        self.assertEqual(self.restore_step(res), {"step": "restore_front", "ok": False,
                                                  "code": "failed"})
        self.assertEqual(ops.front_reads, 1, "a failed first read ends the decision: no second read")
        self.assertEqual(self.restores(ops), [], "nothing known to restore, nothing set")
        self.assertEqual(self.result(), res)

    def test_1c_the_calls_of_a_run_whose_front_read_raises_equal_the_calls_without_the_restore(self):
        base_ops, _ = self.run_kind("sent")
        ops, _ = self.run_kind("sent", front=RuntimeError("x"))
        # the sender's own calls (everything but the restore) are the same list either way
        own = [n for n in names(base_ops) if n != "restore_front"]
        self.assertEqual([n for n in names(ops) if n != "restore_front"], own)

    def test_1c_a_front_read_that_returns_something_else_is_still_the_same_run(self):
        # the sender reads a pid or None; a fake that gives a name-like value is just a front app
        _, base = self.run_kind("sent")
        for bad in (None, "Safari", 0):
            with self.subTest(front=bad):
                _, res = self.run_kind("sent", front=bad)
                self.assertEqual(self.fields(res), self.fields(base))


class TheFiveOutcomesTest(FrontCase):
    """Clause 2 (and the brief ruling's items 3a and 3b): one pin per restore_front outcome,
    end to end through handle(), on a run that sends. The run itself is the same every time."""

    SENT = ("sent", "ok", True, 77)

    def outcome(self, code, ok, **kw):
        ops, res = self.run_kind("sent", **kw)
        self.assertEqual(self.fields(res), self.SENT)
        self.assertEqual(self.restore_step(res), {"step": "restore_front", "ok": ok, "code": code})
        self.assertEqual(self.result(), res, "the restore step is in the result that was written")
        return ops, res

    def test_ok_when_whatsapp_is_in_front_now_and_the_app_is_set_front(self):
        ops, _ = self.outcome("ok", True, front=[PREV, WA])
        self.assertEqual(ops.front_log[-3:], [("app_runs", PREV), "front_app",
                                              ("restore_front", PREV)])
        self.assertEqual(self.restores(ops), [("restore_front", PREV)], "once, on the old pid")
        self.assertEqual(names(ops)[-1], "restore_front", "after every call of the send itself")

    def test_not_needed_when_whatsapp_was_in_front_before(self):
        ops, _ = self.outcome("not_needed", True)  # the default front is WhatsApp's own pid
        self.assertEqual(ops.front_log, ["front_app"], "one read, no liveness check, no set")
        self.assertEqual(self.restores(ops), [])

    def test_app_gone_when_the_app_no_longer_runs(self):
        ops, _ = self.outcome("app_gone", True, front=[PREV, WA], alive=False)
        self.assertEqual(ops.front_log, ["front_app", ("app_runs", PREV)])
        self.assertEqual(self.restores(ops), [])
        self.assertEqual(ops.front_reads, 1, "the second read is not made for an app that is gone")

    def test_user_moved_when_another_app_is_in_front_now(self):
        ops, _ = self.outcome("user_moved", True, front=[PREV, OTHER])
        self.assertEqual(self.restores(ops), [], "the person's own choice is left alone")
        self.assertEqual(ops.front_reads, 2)

    def test_failed_when_the_first_read_gave_nothing(self):
        ops, _ = self.outcome("failed", False, front=None)
        self.assertEqual(ops.front_log, ["front_app"])
        self.assertEqual(self.restores(ops), [])

    def test_failed_when_the_set_does_not_return_ok(self):
        ops, _ = self.outcome("failed", False, front=[PREV, WA], restore_result=False)
        self.assertEqual(self.restores(ops), [("restore_front", PREV)])

    def test_failed_when_the_set_raises(self):
        ops, _ = self.outcome("failed", False, front=[PREV, WA],
                              restore_result=RuntimeError("AX set blew up"))
        self.assertEqual(self.restores(ops), [("restore_front", PREV)])

    def test_failed_when_the_liveness_check_raises(self):
        ops, _ = self.outcome("failed", False, front=[PREV, WA], alive=RuntimeError("x"))
        self.assertEqual(self.restores(ops), [])

    def test_3a_not_needed_when_the_app_in_front_now_is_the_one_from_before(self):
        ops, _ = self.outcome("not_needed", True, front=[PREV, PREV])
        self.assertEqual(self.restores(ops), [], "it is in front already: nothing to do")
        self.assertEqual(ops.front_log, ["front_app", ("app_runs", PREV), "front_app"])

    def test_3b_failed_when_the_second_read_gives_nothing(self):
        ops, _ = self.outcome("failed", False, front=[PREV, None])
        self.assertEqual(self.restores(ops), [], "a failed read cannot prove the person moved")

    def test_3b_failed_when_the_second_read_raises(self):
        ops, _ = self.outcome("failed", False, front=[PREV, RuntimeError("x")])
        self.assertEqual(self.restores(ops), [])

    def test_the_whatsapp_pid_is_the_one_the_ops_name(self):
        # the comparison is against ops.wa_process()["pid"], not a constant: with another pid for
        # WhatsApp the same front values mean other things
        other_wa = 9999
        for front, code, sets in (([PREV, other_wa], "ok", [("restore_front", PREV)]),
                                  ([other_wa, other_wa], "not_needed", []),
                                  ([WA, WA], "not_needed", [])):
            with self.subTest(front=front):
                self.fresh()
                ops = self.fops(front=front)
                ops.wa_process = lambda: {"pid": other_wa, "start": 1.0}
                res = self.run_job(ops)
                self.assertEqual(self.restore_step(res)["code"], code)
                self.assertEqual(self.restores(ops), sets)

    def test_a_wa_process_that_is_none_at_the_restore_changes_nothing(self):
        # round 4 pins A (round 3 m-1, survivors R5 and R11): the restore's own wa_process read is
        # None (the run's version reads still get the dict, or the run would stop at the version
        # guard). With the WhatsApp pid unknown nothing is known to be WhatsApp, so the second
        # read decides alone: another app is `user_moved`, the same app is `not_needed`, and
        # restore_front is never called. The run's own fields are those of the dict run.
        for second, code in ((OTHER, "user_moved"), (PREV, "not_needed")):
            with self.subTest(second_read=second):
                self.fresh()
                base_reads = []
                base_ops = self.fops(front=[PREV, second])
                real_base = base_ops.wa_process
                base_ops.wa_process = lambda: (base_reads.append(1), real_base())[1]
                base = self.run_job(base_ops)
                self.assertEqual(self.restore_step(base)["code"], code, "the dict run, as today")

                self.fresh()
                reads = []
                ops = self.fops(front=[PREV, second])
                real = ops.wa_process

                def wa_process():
                    reads.append(1)
                    self.events.append(("wa_process",))
                    return None if len(reads) == len(base_reads) else real()
                ops.wa_process = wa_process
                res = self.run_job(ops)
                self.assertEqual(self.fields(res), self.fields(base))
                self.assertEqual(self.fields(res), ("sent", "ok", True, 77))
                self.assertEqual(steps(res), steps(base))
                self.assertEqual(self.restore_step(res), {"step": "restore_front", "ok": True,
                                                          "code": code})
                self.assertEqual(self.restores(ops), [], "no restore_front call")
                self.assertNotIn("restore_front", names(ops))
                self.assertEqual(self.result(), res)
                # the fixture lands where it says: the None is the restore's own read, the run's last
                kinds = [e[0] for e in self.events]
                self.assertEqual(kinds[-3:], ["wa_process", "app_runs", "front_app"])
                self.assertEqual(len(reads), len(base_reads), "the same number of reads as the dict run")


class TheFiveRunKindsTest(FrontCase):
    """Clause 2: the app is put back after a sent run, a pre_press refusal, a typed stop that
    ends `unknown`, a dry stop, and run_send raising; before the result is written."""

    def check(self, kind, **kw):
        state, code, pressed, last = KINDS[kind]
        ops, res = self.run_kind(kind, front=[PREV, WA], **kw)
        self.assertEqual((res["state"], res["code"], res["pressed"]), (state, code, pressed), res)
        self.assertEqual(self.restores(ops), [("restore_front", PREV)], kind)
        self.assertEqual(names(ops)[-1], "restore_front", "after the run's own last call")
        return ops, res, last

    def test_a_sent_run(self):
        ops, res, last = self.check("sent")
        self.assertEqual(steps(res)[-2:], [last, "restore_front"])
        self.assertEqual(self.restore_step(res), {"step": "restore_front", "ok": True, "code": "ok"})
        self.assertEqual(self.result(), res)

    def test_a_pre_press_refusal(self):
        ops, res, last = self.check("pre_press")
        self.assertEqual(steps(res)[-2:], [last, "restore_front"])
        self.assertEqual(self.restore_step(res)["code"], "ok")
        self.assertNotIn("press_button", names(ops))
        self.assertEqual(self.result(), res)

    def test_a_typed_stop_that_ends_unknown(self):
        ops, res, last = self.check("typed_stop")
        self.assertEqual(steps(res)[-2:], [last, "restore_front"])
        self.assertEqual(self.restore_step(res)["code"], "ok")
        self.assertEqual(self.result(), res)

    def test_a_dry_stop(self):
        ops, res, last = self.check("dry")
        self.assertEqual(steps(res)[-2:], [last, "restore_front"])
        self.assertEqual(self.restore_step(res)["code"], "ok")
        self.assertEqual(self.result(), res)

    def test_run_send_raising_puts_the_app_back_and_logs_the_code(self):
        self.fresh()
        ops = self.ops(base=BoomFrontOps, events=self.events, front=[PREV, WA])
        with self.assertLogs("lessons-sender", "INFO") as logs:
            res = self.run_job(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "internal_error", False))
        self.assertEqual(self.restores(ops), [("restore_front", PREV)])
        self.assertNotIn("restore_front", steps(res), "the Run died: no step to attach it to")
        self.assertIn("INFO:lessons-sender:job 41: restore_front=ok", logs.output)
        self.assertEqual(self.result(), res)

    def test_run_send_raising_logs_the_failed_code_too(self):
        self.fresh()
        ops = self.ops(base=BoomFrontOps, events=self.events, front=[PREV, WA],
                       restore_result=False)
        with self.assertLogs("lessons-sender", "INFO") as logs:
            res = self.run_job(ops)
        self.assertEqual(res["code"], "internal_error")
        self.assertIn("INFO:lessons-sender:job 41: restore_front=failed", logs.output)

    def test_the_restore_runs_after_every_kind_that_got_past_the_wait(self):
        # the five kinds all got past the wait; the refused-by-wait run is pinned in 1b
        for kind in KINDS:
            with self.subTest(kind=kind):
                ops, res, _ = self.check(kind)
                self.assertEqual(self.result(), res)


class ARaisingRestoreChangesNothingTest(FrontCase):
    """Clause 3: state, code, pressed and wa_pk are the same with a no-op restore and with one
    that raises (or any other outcome), for a sent run and a refused run."""

    def test_a_sent_run(self):
        _, quiet = self.run_kind("sent", front=[PREV, WA])
        _, loud = self.run_kind("sent", front=[PREV, WA],
                                restore_result=RuntimeError("AX set blew up"))
        self.assertEqual(self.fields(quiet), ("sent", "ok", True, 77))
        self.assertEqual(self.fields(loud), self.fields(quiet))
        self.assertEqual(self.restore_step(quiet)["code"], "ok")
        self.assertEqual(self.restore_step(loud), {"step": "restore_front", "ok": False,
                                                   "code": "failed"})
        self.assertEqual(self.result(), loud)

    def test_a_refused_run(self):
        _, quiet = self.run_kind("pre_press", front=[PREV, WA])
        _, loud = self.run_kind("pre_press", front=[PREV, WA],
                                restore_result=RuntimeError("AX set blew up"))
        self.assertEqual(self.fields(quiet), ("failed", "user_input_during_send", False, None))
        self.assertEqual(self.fields(loud), self.fields(quiet))
        self.assertEqual(self.restore_step(loud)["code"], "failed")
        self.assertEqual(self.result(), loud)

    def test_every_way_the_restore_can_go_wrong_leaves_the_four_fields(self):
        wrong = {
            "front read raises": dict(front=RuntimeError("x")),
            "front is None": dict(front=None),
            "liveness raises": dict(front=[PREV, WA], alive=RuntimeError("x")),
            "second read raises": dict(front=[PREV, RuntimeError("x")]),
            "set returns False": dict(front=[PREV, WA], restore_result=False),
            "set raises": dict(front=[PREV, WA], restore_result=RuntimeError("x")),
            "the app is gone": dict(front=[PREV, WA], alive=False),
            "the person moved": dict(front=[PREV, OTHER]),
        }
        for kind in ("sent", "pre_press"):
            _, quiet = self.run_kind(kind, front=[PREV, WA])
            for name, kw in wrong.items():
                with self.subTest(kind=kind, restore=name):
                    _, res = self.run_kind(kind, **kw)
                    self.assertEqual(self.fields(res), self.fields(quiet))


class CodesNotNamesTest(FrontCase):
    """Clause 4: the front app carries a recognisable name (in its repr and str, and in the
    fake's side object); the name is in no step and no captured log line. The positive checks
    (the code is logged, the step is exactly the code) keep the negative one from passing on an
    empty capture."""

    def check(self, **kw):
        self.fresh()
        ops = self.fops(**kw)
        ops.side = dict(SIDE)
        with self.assertLogs("lessons-sender", "DEBUG") as logs:
            res = self.run_job(ops)
        blobs = [repr(res["steps"]), json.dumps(res), (common.results_dir(self.home) / "41.json").read_text(),
                 "\n".join(logs.output)]
        for secret in (*SIDE.values(), "Zebra", "zebranotes"):
            for blob in blobs:
                self.assertNotIn(secret, blob)
        return res, logs.output

    def test_the_name_is_in_no_step_and_no_log_line_for_each_outcome(self):
        pid = NamedPid(PREV)
        self.assertIn(NamedPid.NAME, f"{pid} {pid!r} {[pid]}", "the fixture can go red")
        cases = (
            ("ok", True, dict(front=[pid, WA])),
            ("user_moved", True, dict(front=[pid, OTHER])),
            ("app_gone", True, dict(front=[pid, WA], alive=False)),
            ("not_needed", True, dict(front=[pid, pid])),
            ("failed", False, dict(front=[pid, WA], restore_result=False)),
            ("failed", False, dict(front=[pid, None])),
        )
        for code, ok, kw in cases:
            with self.subTest(code=code, kw=sorted(kw)):
                res, lines = self.check(**kw)
                self.assertEqual(self.restore_step(res), {"step": "restore_front", "ok": ok,
                                                          "code": code})
                self.assertIn(f"INFO:lessons-sender:job 41: restore_front={code}", lines)

    def test_the_name_is_in_no_step_when_the_run_is_refused_or_raises(self):
        pid = NamedPid(PREV)
        for kind in ("pre_press", "typed_stop", "dry", "raises"):
            with self.subTest(kind=kind):
                with self.assertLogs("lessons-sender", "DEBUG") as logs:
                    ops, res = self.run_kind(kind, capture=False, front=[pid, WA])
                blobs = [repr(res), "\n".join(logs.output)]
                for blob in blobs:
                    self.assertNotIn(NamedPid.NAME, blob)
                    self.assertNotIn("Zebra", blob)
                self.assertTrue(any("restore_front=ok" in l for l in logs.output))

    def test_the_step_holds_exactly_step_ok_and_code(self):
        res, _ = self.check(front=[NamedPid(PREV), WA])
        self.assertEqual(sorted(self.restore_step(res)), ["code", "ok", "step"])


class RestoreNeverDecidesTheVersionProofTest(FrontCase):
    """Clause 6 (ruling on flagged item 4): a dry run that ends at its dry stop with every OTHER
    step ok records the version as proven whatever `restore_front` says; another step not ok
    still keeps it unproven."""

    UNPROVEN = "99.0.2"

    def proven(self):
        raw = json.loads(common.state_path(self.home).read_text())
        return [e["version"] for e in raw["proven"]]

    def dry(self, ops, **kw):
        self.fresh()
        self.assertNotEqual(self.UNPROVEN, ph.WA_VERSION, "fresh() proved the other version only")
        ops.version = self.UNPROVEN
        for k, v in kw.items():
            setattr(ops, k, v)
        res = self.handle(self.put(dict(ph.job(), dry=True)), ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("dry", "dry_stop", False))
        return res

    def other_steps_ok(self, res):
        other = [s for s in res["steps"] if s["step"] not in ("restore_front", "clear")]
        self.assertEqual([s["step"] for s in other if s.get("ok") is not True], [], res["steps"])
        self.assertEqual(res["steps"][0], {"step": "version", "ok": True, "code": "ok",
                                           "version": self.UNPROVEN, "proven": False})

    def test_6a_a_failed_restore_still_records_the_version_as_proven(self):
        for name, kw in (("set returns False", dict(front=[PREV, WA], restore_result=False)),
                         ("set raises", dict(front=[PREV, WA], restore_result=RuntimeError("x"))),
                         ("first read None", dict(front=None))):
            with self.subTest(name):
                res = self.dry(AgentOps(), **kw)
                self.other_steps_ok(res)
                self.assertEqual(steps(res)[-2:], ["dry_stop", "restore_front"])
                self.assertEqual(self.restore_step(res), {"step": "restore_front", "ok": False,
                                                          "code": "failed"})
                self.assertEqual([s for s in res["steps"] if s.get("ok") is not True],
                                 [{"step": "restore_front", "ok": False, "code": "failed"}],
                                 "restore_front is the one step not ok")
                self.assertEqual(self.proven(), [ph.WA_VERSION, self.UNPROVEN])
                self.assertTrue(vguard.is_proven(common.state_path(self.home), self.UNPROVEN))

    def test_6a_control_an_ok_restore_records_it_too(self):
        res = self.dry(AgentOps(), front=[PREV, WA])
        self.assertEqual(self.restore_step(res)["code"], "ok")
        self.assertTrue(vguard.is_proven(common.state_path(self.home), self.UNPROVEN))

    def test_6b_another_step_not_ok_still_does_not_prove_it_whatever_the_restore_says(self):
        for name, kw in (("restore ok", dict(front=[PREV, WA])),
                         ("restore failed", dict(front=[PREV, WA], restore_result=False))):
            with self.subTest(name):
                res = self.dry(SendLiveAfterClear(), **kw)
                clear = next(s for s in res["steps"] if s["step"] == "clear")
                self.assertEqual((clear["ok"], clear["code"]), (False, "clear_send_live"))
                self.other_steps_ok(res)
                self.assertEqual(self.restore_step(res)["ok"], name == "restore ok")
                self.assertEqual(self.proven(), [ph.WA_VERSION], "the state file is as it was")
                self.assertFalse(vguard.is_proven(common.state_path(self.home), self.UNPROVEN))



class RealOpsSeamTest(unittest.TestCase):
    """The agent's ops are RealOps in production; its three new methods hand the call to ax.py
    and give back what ax.py gave (as OpsSeamTest does for idle)."""

    def test_front_app_returns_what_ax_front_app_returns(self):
        sentinel = object()
        with mock.patch.object(ax, "front_app", return_value=sentinel) as m:
            self.assertIs(sender_mod.RealOps(Path("/nonexistent")).front_app(), sentinel)
        self.assertEqual(m.call_count, 1)

    def test_app_runs_passes_the_pid_and_returns_the_answer(self):
        sentinel = object()
        with mock.patch.object(ax, "app_runs", return_value=sentinel) as m:
            self.assertIs(sender_mod.RealOps(Path("/nonexistent")).app_runs(PREV), sentinel)
        m.assert_called_once_with(PREV)

    def test_restore_front_passes_the_pid_and_returns_the_answer(self):
        sentinel = object()
        with mock.patch.object(ax, "restore_front", return_value=sentinel) as m:
            self.assertIs(sender_mod.RealOps(Path("/nonexistent")).restore_front(PREV), sentinel)
        m.assert_called_once_with(PREV)

    def test_the_default_fake_front_is_whatsapp_itself(self):
        ops = ph.FakeOps()
        self.assertEqual(ops.front_app(), ops.wa_process()["pid"])
        self.assertEqual(ops.calls, [], "a read is not a call: existing flows assert their calls")


class RegistryAndDocTest(unittest.TestCase):
    """Clause 5: the board's allowlist, the scrub and docs/api.md."""

if __name__ == "__main__":
    unittest.main()
