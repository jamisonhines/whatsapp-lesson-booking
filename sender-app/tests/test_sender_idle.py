"""Round 2a: the idle reader (sender/idle.py) and the idle wait in agent._gated (D-2026-11-04-07).

Before the sender raises WhatsApp it waits until the Mac has had no keyboard or mouse input for
IDLE_MIN seconds (the `any` reading), at most IDLE_CAP seconds and never past the job's own
deadline. Not idle in time is `user_active`, an unreadable reading `idle_unreadable`; either
way WhatsApp is never touched. Every time comes from the injected `now` and `sleep`, and the
CoreGraphics call is always a fake here: no test reads the real clock of the keyboard.

Round 2b (PressCheckTest): right before the press, `before_press` reads the idle ages again and
refuses `user_input_during_send` when a key or a left click is younger than the time since the
wait passed (`key` and `click` only, never `any`).

The person came back (TouchedTest, CameBackTest): a dry run that failed before the fill, with any
input a person makes (a trackpad gesture too) younger than the passed wait, is `user_active`."""
from __future__ import annotations

import ast
import math
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import sender_helpers as ph
from sender import agent, ax, common, fence, idle, job
from sender import sender as sender_mod
from test_sender_agent import NOON, AgentCase, AgentOps, FakeNative
from test_sender_flow import blind_holding_view, blind_tree, names, steps, wa_tree

ALL = {"any": 999.0, "key": 999.0, "click": 999.0}
NO_WHATSAPP = ("lookup_chat", "make_frontmost", "open_url", "ax_snapshot", "set_text",
               "press_button", "wake", "row_act", "select_child", "click_row", "app_running",
               "db_baseline")


def reading(any_s):
    """A reading with three different values, so a swapped key reds."""
    return {"any": any_s, "key": 111.0, "click": 222.0}


class ReaderTest(unittest.TestCase):
    def fake_cg(self, values):
        calls = []

        def cg(state, evt):
            calls.append((state, evt))
            return values[evt]
        return cg, calls

    def test_the_three_hid_calls_map_to_any_key_click(self):
        cg, calls = self.fake_cg({0xFFFFFFFF: 1.5, 10: 7.25, 1: 42.0})
        self.assertEqual(idle.read(cg), {"any": 1.5, "key": 7.25, "click": 42.0})
        self.assertEqual(calls, [(1, 0xFFFFFFFF), (1, 10), (1, 1)])

    def test_the_default_function_is_loaded_through_the_ctypes_seam(self):
        cg, calls = self.fake_cg({0xFFFFFFFF: 0.5, 10: 1.0, 1: 2.0})
        with mock.patch.object(idle, "_cg_function", return_value=cg) as load:
            self.assertEqual(idle.read(), {"any": 0.5, "key": 1.0, "click": 2.0})
        self.assertEqual((load.call_count, calls), (1, [(1, 0xFFFFFFFF), (1, 10), (1, 1)]))

    def test_an_exception_is_none(self):
        def boom(state, evt):
            raise OSError("no CoreGraphics")
        self.assertIsNone(idle.read(boom))

    def test_a_missing_symbol_is_none(self):
        with mock.patch.object(idle, "_cg_function", side_effect=AttributeError("symbol")):
            self.assertIsNone(idle.read())

    def test_nan_is_none(self):
        cg, _ = self.fake_cg({0xFFFFFFFF: 5.0, 10: math.nan, 1: 5.0})
        self.assertIsNone(idle.read(cg))

    def test_a_negative_value_is_none(self):
        cg, _ = self.fake_cg({0xFFFFFFFF: 5.0, 10: 5.0, 1: -0.5})
        self.assertIsNone(idle.read(cg))

    def test_infinity_is_none(self):
        cg, _ = self.fake_cg({0xFFFFFFFF: math.inf, 10: 5.0, 1: 5.0})
        self.assertIsNone(idle.read(cg))

    def test_zero_is_a_reading(self):
        cg, _ = self.fake_cg({0xFFFFFFFF: 0.0, 10: 0.0, 1: 0.0})
        self.assertEqual(idle.read(cg), {"any": 0.0, "key": 0.0, "click": 0.0})


AGES = {10: 40.0, 1: 41.0, 3: 42.0, 5: 43.0, 6: 44.0, 22: 45.0, 29: 46.0}


class TouchedTest(unittest.TestCase):
    def age(self, **over):
        values = {**AGES, **{int(k[1:]): v for k, v in over.items()}}
        self.asked = []

        def cg(state, evt):
            self.asked.append((state, evt))
            return values[evt]
        return idle.touched(cg)

    def test_the_youngest_of_every_kind_of_input_a_person_makes(self):
        self.assertEqual(self.age(), 40.0)
        self.assertEqual(sorted(self.asked), [(1, e) for e in sorted(AGES)])
        for evt in AGES:  # each kind on its own; `any` (the sender's own keys reset it) is not asked
            with self.subTest(evt=evt):
                self.assertEqual(self.age(**{f"e{evt}": 0.5}), 0.5)

    def test_one_that_cannot_be_read_is_none(self):
        for bad in (math.nan, math.inf, -0.5, None, "soon"):
            for evt in AGES:
                with self.subTest(bad=bad, evt=evt):
                    self.assertIsNone(self.age(**{f"e{evt}": bad}))

        def boom(state, evt):
            raise OSError("no CoreGraphics")
        self.assertIsNone(idle.touched(boom))

    def test_the_default_function_is_loaded_through_the_ctypes_seam(self):
        with mock.patch.object(idle, "_cg_function", return_value=lambda s, e: AGES[e]):
            self.assertEqual(idle.touched(), 40.0)
        with mock.patch.object(idle, "_cg_function", side_effect=AttributeError("symbol")):
            self.assertIsNone(idle.touched())


class OpsSeamTest(unittest.TestCase):
    def test_real_ops_touched_returns_what_idle_touched_returns(self):
        with mock.patch.object(idle, "touched", return_value=4.5) as touched:
            self.assertEqual(sender_mod.RealOps(Path("/nonexistent")).touched(), 4.5)
        self.assertEqual(touched.call_count, 1)

    def test_real_ops_idle_returns_what_idle_read_returns(self):
        sentinel = {"any": 4.0, "key": 5.0, "click": 6.0}
        with mock.patch.object(idle, "read", return_value=sentinel) as read:
            self.assertIs(sender_mod.RealOps(Path("/nonexistent")).idle(), sentinel)
        self.assertEqual(read.call_count, 1)

    def test_the_default_fake_is_well_past_idle(self):
        ops = ph.FakeOps()
        self.assertGreater(ops.idle()["any"], agent.IDLE_MIN * 100)
        self.assertEqual(ops.calls, [])  # a read is not a call: existing flows assert their calls


class WaitCase(AgentCase):
    """AgentCase with the clock moved only by sleeps, and every event in one ordered list."""

    def setUp(self):
        super().setUp()
        self.events = []

    def sleep(self, s):
        self.events.append(("sleep", s))
        super().sleep(s)

    def ops(self, readings=None, base=AgentOps, **kw):
        test = self

        class Ops(base):
            def idle(self):
                r = super().idle()
                test.events.append(("idle", r.get("any") if isinstance(r, dict) else r))
                return r

            def lookup_chat(self, jid):
                test.events.append(("lookup_chat",))
                return super().lookup_chat(jid)
        ops = Ops(**kw)
        if readings is not None:
            ops.idle_readings = readings
        return ops

    def run_job(self, ops, body=None):
        return self.handle(self.put(body), ops)

    def sleeps(self):
        return [e[1] for e in self.events if e[0] == "sleep"]

    def reads(self):
        return [e for e in self.events if e[0] == "idle"]

    def wait_reads(self):
        """The reads of the wait itself: those before lookup_chat. Round 2b adds one more read
        at the press, after lookup_chat, in every flow that gets that far."""
        out = []
        for e in self.events:
            if e[0] == "lookup_chat":
                break
            if e[0] == "idle":
                out.append(e)
        return out


class WhereTheWaitRunsTest(WaitCase):
    def test_idle_is_read_after_the_fence_sleep_and_before_lookup_chat(self):
        fence.record(common.state_path(self.home), [], NOON - 5)  # a send 5 s ago: the gap waits
        res = self.run_job(self.ops(readings=ALL))
        self.assertEqual(res["code"], "ok")
        kinds = [e[0] for e in self.events]
        # the wait's read, then lookup_chat, then round 2b's read at the press
        self.assertEqual(kinds, ["sleep", "idle", "lookup_chat", "idle"])
        self.assertEqual(len(self.wait_reads()), 1)
        self.assertEqual(self.events[0][1], fence.MIN_GAP - 5 + fence.jitter(self.rng))

    def test_a_version_refusal_never_reads_idle(self):
        ops = self.ops(readings=ALL)
        ops.version = None
        res = self.run_job(ops)
        self.assertEqual(res["code"], "version_unreadable")
        self.assertEqual(ops.idle_reads, 0)
        self.assertNotIn("idle", steps(res))

    def test_an_unproven_version_never_reads_idle(self):
        ops = self.ops(readings=ALL)
        ops.version = "98.0.0"  # not the proven one
        res = self.run_job(ops)
        self.assertEqual(res["code"], "version_unproven")
        self.assertEqual(ops.idle_reads, 0)
        self.assertNotIn("idle", steps(res))

    def test_a_fence_refusal_never_reads_idle(self):
        fence.record(common.state_path(self.home), [NOON - 10 * i for i in range(1, fence.PER_HOUR + 1)],
                     NOON - 1)
        ops = self.ops(readings=ALL)
        res = self.run_job(ops)
        self.assertEqual(res["code"], "rate_hour")
        self.assertEqual(ops.idle_reads, 0)
        self.assertNotIn("idle", steps(res))

    def test_a_dry_job_reaches_the_wait(self):
        ops = self.ops(readings=ALL)
        res = self.run_job(ops, dict(ph.job(), dry=True))
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"))
        self.assertEqual(len(self.wait_reads()), 1)  # the wait's own read (the press adds one)
        self.assertEqual(ops.idle_reads, 2)
        self.assertIn("idle", steps(res))


class TheWaitTest(WaitCase):
    def test_idle_on_the_first_read_does_not_sleep(self):
        ops = self.ops(readings=reading(3.5))
        res = self.run_job(ops)
        st = next(s for s in res["steps"] if s["step"] == "idle")
        self.assertEqual((st["ok"], st["code"], st["waited_ms"]), (True, "ok", 0))
        self.assertEqual((self.sleeps(), len(self.wait_reads())), ([], 1))
        self.assertEqual(ops.idle_reads, 2)  # one at the press as well (round 2b)

    def test_idle_on_the_fourth_read_sleeps_three_half_seconds(self):
        ops = self.ops(readings=[reading(0.1), reading(0.2), reading(2.9), reading(3.0)])
        res = self.run_job(ops)
        self.assertEqual(res["code"], "ok")
        self.assertEqual(self.sleeps(), [0.5, 0.5, 0.5])
        self.assertEqual(len(self.wait_reads()), 4)
        self.assertEqual(ops.idle_reads, 5)  # the fourth passed the wait; the fifth is the press
        st = next(s for s in res["steps"] if s["step"] == "idle")
        self.assertEqual(st["waited_ms"], 1500)  # from the injected clock, driven away from 0

    def test_never_idle_ends_at_the_cap(self):
        ops = self.ops(readings=reading(0.1))
        res = self.run_job(ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "user_active"))
        self.assertEqual(self.sleeps(), [0.5] * 120)
        self.assertEqual(sum(self.sleeps()), agent.IDLE_CAP)
        self.assertEqual(ops.idle_reads, 121)  # the last read is at the cap; none after it
        self.assertEqual(self.events[-1][0], "idle")
        st = next(s for s in res["steps"] if s["step"] == "idle")
        self.assertEqual(st["waited_ms"], 60000)

    def test_a_deadline_before_the_cap_ends_user_active_with_no_read_after_it(self):
        # created 290 s before NOON: stale for any time after NOON + 10 s
        body = ph.job(created_at="2026-10-23T11:55:10+04:00")
        ops = self.ops(readings=reading(0.1))
        res = self.run_job(ops, body)
        self.assertEqual((res["state"], res["code"]), ("failed", "user_active"))
        self.assertTrue(job.is_stale(body, self.clock[0] + 0.5), "the next read would be late")
        self.assertFalse(job.is_stale(body, self.clock[0]), "the last read was in time")
        self.assertEqual(self.clock[0], NOON + 10)
        self.assertEqual(self.sleeps(), [0.5] * 20)
        self.assertEqual(ops.idle_reads, 21)
        self.assertLess(self.clock[0] - NOON, agent.IDLE_CAP)

    def test_the_boundary_is_three_seconds_inclusive(self):
        for any_s, idle_now in ((2.99, False), (3.0, True), (3.01, True)):
            with self.subTest(any_s=any_s):
                self.tearDown(); self.setUp(); self.events = []
                ops = self.ops(readings=[reading(any_s), reading(999.0)])
                res = self.run_job(ops)
                self.assertEqual(res["code"], "ok")
                self.assertEqual(self.sleeps(), [] if idle_now else [0.5])

    def test_only_the_any_reading_decides(self):
        ops = self.ops(readings={"any": 0.1, "key": 999.0, "click": 999.0})
        res = self.run_job(ops)
        self.assertEqual(res["code"], "user_active")
        self.tearDown(); self.setUp(); self.events = []
        res = self.run_job(self.ops(readings={"any": 5.0, "key": 0.1, "click": 0.1}))
        self.assertEqual(res["code"], "ok")


class NotIdleInTimeTest(WaitCase):
    def test_user_active_is_failed_with_the_step_and_no_whatsapp_call(self):
        ops = self.ops(readings=reading(0.1))
        res = self.run_job(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "user_active", False))
        self.assertEqual(self.result(), res)
        idle_step = res["steps"][-1]
        self.assertEqual((idle_step["step"], idle_step["ok"], idle_step["code"]),
                         ("idle", False, "user_active"))
        self.assertEqual(idle_step["waited_ms"], 60000)
        self.assertEqual(steps(res), ["version", "idle"])
        self.assertEqual(ops.calls, [])
        for forbidden in NO_WHATSAPP:
            self.assertNotIn(forbidden, names(ops))
        self.assertFalse(self.marker().exists())
        self.assertEqual(self.sends(), [], "a refused job is not counted by the fence")


class UnreadableTest(WaitCase):
    def test_none_on_the_first_read(self):
        ops = self.ops(readings=None)
        ops.idle_readings = None
        res = self.run_job(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "idle_unreadable", False))
        st = res["steps"][-1]
        self.assertEqual((st["step"], st["ok"], st["code"], st["waited_ms"]),
                         ("idle", False, "idle_unreadable", 0))
        self.assertEqual((ops.idle_reads, self.sleeps(), ops.calls), (1, [], []))

    def test_none_on_a_later_read_after_one_not_idle_read(self):
        ops = self.ops(readings=[reading(0.1), None, reading(999.0)])
        res = self.run_job(ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "idle_unreadable"))
        self.assertEqual(ops.idle_reads, 2, "no read after the unreadable one")
        self.assertEqual(self.sleeps(), [0.5])
        self.assertEqual(res["steps"][-1]["waited_ms"], 500)
        self.assertEqual(ops.calls, [])
        self.assertNotIn("lookup_chat", names(ops))

    def test_a_reading_without_a_usable_any_is_unreadable_not_idle(self):
        for bad in ({}, {"any": None}, {"any": "soon"}, {"any": math.nan}, {"any": -1.0}, [3.0], 5.0):
            with self.subTest(bad=bad):
                self.tearDown(); self.setUp(); self.events = []
                ops = self.ops(readings=bad)
                res = self.run_job(ops)
                self.assertEqual(res["code"], "idle_unreadable", bad)
                self.assertEqual(ops.calls, [])


class IdleInTimeTest(WaitCase):
    def test_the_step_order_of_a_real_send(self):
        ops = self.ops(readings=reading(999.0))
        res = self.run_job(ops)
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"))
        self.assertEqual(steps(res)[:4], ["version", "idle", "app_running", "db_baseline"])
        self.assertEqual(steps(res).count("idle"), 1)
        st = res["steps"][1]
        self.assertEqual(st, {"step": "idle", "ok": True, "code": "ok", "waited_ms": 0})
        self.assertIsInstance(st["waited_ms"], int)

    def test_the_step_order_of_a_dry_run(self):
        from test_sender_dry import DRY_STEPS
        res = self.run_job(self.ops(readings=reading(999.0)), dict(ph.job(), dry=True))
        self.assertEqual(steps(res), ["version", "idle"] + DRY_STEPS + ["restore_front"])  # round 3: the restore_front step ends the list

    def test_waited_ms_is_an_int_from_the_injected_clock(self):
        res = self.run_job(self.ops(readings=[reading(0.0), reading(0.0), reading(3.0)]))
        st = res["steps"][1]
        self.assertEqual(st["waited_ms"], 1000)
        self.assertIsInstance(st["waited_ms"], int)

    def test_a_recipient_refusal_keeps_the_passed_idle_step_before_it(self):
        from sender import status
        ops = self.ops(readings=reading(999.0), chat_error=status.ChatError("chat_not_found"))
        res = self.run_job(ops)
        self.assertEqual(res["code"], "chat_not_found")
        self.assertEqual(steps(res), ["version", "idle", "recipient", "restore_front"])  # round 3: the restore_front step ends the list
        self.assertEqual(res["steps"][1]["ok"], True)


LAG = 7.0   # seconds lookup_chat takes on the injected clock: the time between the wait and the press
STALE_BODY = dict(ph.job(), created_at="2026-10-23T11:55:10+04:00")  # stale after NOON + 10 s


def press_at(any_s=999.0, key=999.0, click=999.0):
    """The reading at the press; three different values so a swap reds."""
    return {"any": any_s, "key": key, "click": click}


class PressCase(WaitCase):
    """The wait passes on the first read; the press reads the second reading, LAG seconds later
    by the injected clock (lookup_chat moves it), so `since` at the press is exactly LAG."""

    def ops(self, readings=None, lag=LAG, **kw):
        ops = super().ops(readings=readings, **kw)
        inner = ops.lookup_chat

        def lookup(jid):
            self.clock[0] += lag
            return inner(jid)
        ops.lookup_chat = lookup
        return ops

    def at_press(self, press, body=None, lag=LAG, **kw):
        ops = self.ops(readings=[ALL, press], lag=lag, **kw)
        return ops, self.run_job(ops, body)

    def refused(self, ops, res):
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "user_input_during_send", False), res)
        self.assertNotIn("press_button", names(ops))
        pre = next(s for s in res["steps"] if s["step"] == "pre_press")
        self.assertEqual((pre["ok"], pre["code"]), (False, "user_input_during_send"))


class PressCheckTest(PressCase):
    def test_a_key_press_since_the_wait_refuses_a_click_above_it_does_not_save_it(self):
        # clause 2 (a): key 6.0 < since 7.0, click 555 above, any 888 above
        ops, res = self.at_press(press_at(any_s=888.0, key=6.0, click=555.0))
        self.refused(ops, res)

    def test_a_click_since_the_wait_refuses_a_key_above_it_does_not_save_it(self):
        # clause 2 (b)
        ops, res = self.at_press(press_at(any_s=888.0, key=555.0, click=6.0))
        self.refused(ops, res)

    def test_both_older_than_the_wait_pass_on_to_the_next_check(self):
        # clause 2 (c): key 13 and click 14 are older than since 12; the next check, the stale
        # one (the job is stale at the press, not at the wait), is the one that stops it
        ops, res = self.at_press(press_at(key=13.0, click=14.0), STALE_BODY, lag=12.0)
        self.assertEqual((res["state"], res["code"]), ("failed", "stale"))
        pre = next(s for s in res["steps"] if s["step"] == "pre_press")
        self.assertEqual((pre["ok"], pre["code"]), (False, "stale"))
        self.assertNotIn("press_button", names(ops))

    def test_the_check_runs_before_the_stale_check(self):
        # the same stale job, a key press this time: the new code wins over `stale`
        ops, res = self.at_press(press_at(key=1.0, click=14.0), STALE_BODY, lag=12.0)
        self.refused(ops, res)

    def test_a_dry_job_is_refused_the_same_way(self):
        # clause 2 (d)
        ops, res = self.at_press(press_at(key=6.0, click=555.0), dict(ph.job(), dry=True))
        self.refused(ops, res)
        self.assertNotEqual(res["code"], "dry_stop")

    def test_a_dry_job_without_input_still_stops_at_its_dry_stop(self):
        ops, res = self.at_press(press_at(key=555.0, click=666.0), dict(ph.job(), dry=True))
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"))

    def test_the_boundary_equal_to_since_is_not_refused(self):
        # clause 2 (e): since is exactly LAG (7.0); equal passes, a hair below refuses
        for name, press in (("key", press_at(key=LAG, click=555.0)),
                            ("click", press_at(key=555.0, click=LAG))):
            with self.subTest(equal=name):
                self.tearDown(); self.setUp(); self.events = []
                ops, res = self.at_press(press)
                self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
                self.assertIn("press_button", names(ops))
        for name, press in (("key", press_at(key=LAG - 0.001, click=555.0)),
                            ("click", press_at(key=555.0, click=LAG - 0.001))):
            with self.subTest(below=name):
                self.tearDown(); self.setUp(); self.events = []
                ops, res = self.at_press(press)
                self.refused(ops, res)

    def test_the_check_runs_before_the_version_recheck(self):
        # clause 2 (f): WhatsApp's version changes between the wait and the press
        for key, want in ((6.0, "user_input_during_send"), (555.0, "version_changed")):
            with self.subTest(key=key):
                self.tearDown(); self.setUp(); self.events = []
                ops = self.ops(readings=[ALL, press_at(key=key, click=666.0)])
                inner = ops.lookup_chat

                def lookup(jid, ops=ops, inner=inner):
                    ops.version = "100.0.0"
                    return inner(jid)
                ops.lookup_chat = lookup
                res = self.run_job(ops)
                self.assertEqual(res["code"], want)
                self.assertNotIn("press_button", names(ops))

    def test_any_is_never_used_for_the_check(self):
        # clause 5: the sender's own keys reset `any` (the bench); key and click are above since
        ops, res = self.at_press(press_at(any_s=0.1, key=555.0, click=666.0))
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
        self.assertIn("press_button", names(ops))

    def test_the_reference_is_the_clock_when_the_wait_passed_not_a_later_one(self):
        # clause 1: the wait passes at once (clock NOON), lookup_chat then takes LAG seconds. A
        # key press 6.5 s old at the press is 0.5 s after the wait passed: refused. Taking the
        # reference after lookup_chat would make since 0 and let it through.
        ops, res = self.at_press(press_at(key=LAG - 0.5, click=555.0))
        self.refused(ops, res)

    def test_the_reference_is_the_passing_read_not_the_start_of_the_wait(self):
        # clause 1, the other side: the wait sleeps 1.5 s before it passes (4th read), then
        # lookup_chat takes LAG. since is LAG (7.0) from the passing read. A key press 8.0 s old
        # is older than that: passes. Taking the reference at the start of the wait would make
        # since 8.5 and refuse it.
        ops = self.ops(readings=[reading(0.1), reading(0.2), reading(2.9), ALL,
                                 press_at(key=8.0, click=555.0)])
        res = self.run_job(ops)
        self.assertEqual(self.sleeps(), [0.5, 0.5, 0.5])
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
        self.assertEqual(ops.idle_reads, 5)

    def test_the_press_reads_idle_once_more_after_the_wait(self):
        ops, res = self.at_press(press_at(key=555.0, click=666.0))
        self.assertEqual(ops.idle_reads, 2)


class Blind(AgentOps):
    """WhatsApp on a desktop not shown: the raise works, Accessibility lists no window."""

    def ax_snapshot(self):
        return blind_tree(super().ax_snapshot())


class LateBlind(AgentOps):
    """The window goes away once the text has been set."""
    gone = False

    def set_text(self, *a, **k):
        rc = super().set_text(*a, **k)
        self.gone = True
        return rc

    def ax_snapshot(self):
        snap = super().ax_snapshot()
        return blind_tree(snap) if self.gone else snap


class CameBackTest(PressCase):
    """The run of 2026-12-30 22:39: someone touched the trackpad 6 s into the dry run, WhatsApp's
    window was then on a desktop not shown, and the run ended `ax_blind`, a failed check."""

    DRY = dict(ph.job(), dry=True)

    def blind(self, age, body=None, base=Blind, **kw):
        ops = self.ops(readings=ALL, base=base, **kw)
        ops.touched_age = age
        return ops, self.run_job(ops, body or self.DRY)

    def test_input_since_the_wait_makes_the_failed_dry_run_interrupted(self):
        ops, res = self.blind(LAG - 0.001)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "user_active", False))
        self.assertEqual(self.result(), res)
        self.assertNotIn("fill", steps(res))
        # the code it had is kept, after the run's own steps
        self.assertEqual(res["steps"][-2:], [
            {"step": "person_back", "ok": False, "code": "ax_blind"},
            {"step": "restore_front", "ok": True, "code": "not_needed"}])
        self.assertEqual(ops.touched_reads, 1)

    def test_a_trial_too(self):
        _, res = self.blind(1.0, dict(self.DRY, trial=True))
        self.assertEqual((res["state"], res["code"]), ("failed", "user_active"))

    def test_nobody_there_or_only_before_the_wait_passed_stays_failed(self):
        # since is exactly LAG: an input as old as that, or older, came before the run
        for age in (LAG, LAG + 3, 999.0):
            with self.subTest(age=age):
                self.tearDown(); self.setUp(); self.events = []
                _, res = self.blind(age)
                self.assertEqual((res["state"], res["code"]), ("failed", "ax_blind"))
                self.assertNotIn("person_back", steps(res))

    def test_unreadable_stays_failed(self):
        for age in (None, math.nan, -1.0, "soon", RuntimeError("no reading")):
            with self.subTest(age=age):
                self.tearDown(); self.setUp(); self.events = []
                _, res = self.blind(age)
                self.assertEqual((res["state"], res["code"]), ("failed", "ax_blind"))

    def test_a_real_send_is_never_changed_and_never_asked(self):
        ops, res = self.blind(0.1, ph.job())
        self.assertEqual((res["state"], res["code"]), ("failed", "ax_blind"))
        self.assertEqual((ops.touched_reads, "person_back" in steps(res)), (0, False))

    def test_a_touch_while_the_text_is_typed_is_interrupted_too(self):
        # before_press is never reached when the window goes away at the fill
        for age, code in ((0.5, "user_active"), (999.0, "ax_blind")):
            with self.subTest(age=age):
                self.tearDown(); self.setUp(); self.events = []
                _, res = self.blind(age, base=LateBlind)
                self.assertIn("fill", steps(res))
                self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", code, False))

    def test_a_real_send_that_fails_at_the_fill_keeps_its_code(self):
        ops, res = self.blind(0.5, ph.job(), base=LateBlind)
        self.assertEqual((res["state"], res["code"]), ("failed", "ax_blind"))
        self.assertEqual(ops.touched_reads, 0)

    def test_a_key_seen_at_the_press_is_interrupted_with_its_code_kept(self):
        ops = self.ops(readings=[ALL, press_at(key=1.0)])
        ops.touched_age = 1.0
        res = self.run_job(ops, self.DRY)
        self.assertEqual((res["state"], res["code"]), ("failed", "user_active"))
        self.assertIn({"step": "person_back", "ok": False, "code": "user_input_during_send"}, res["steps"])

    def test_a_dry_run_that_got_to_its_stop_passes_whoever_is_there(self):
        ops = self.ops(readings=ALL)
        ops.touched_age = 0.1
        res = self.run_job(ops, self.DRY)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"))
        self.assertEqual(ops.touched_reads, 0)

    def test_a_run_the_dry_fence_refused_stays_refused(self):
        def run_send(j, rcpt, ops, **kw):
            ops.press_button([0, 1, 6], "Send")
            return sender_mod.Run(j["send_id"]).done("failed", "ax_blind")
        with mock.patch.object(agent.sender, "run_send", run_send):
            ops, res = self.blind(0.1)
        self.assertEqual((res["state"], res["code"]), ("failed", "press_refused"))
        self.assertEqual(ops.touched_reads, 0)


class PressUnreadableTest(PressCase):
    def test_none_at_the_press_is_unreadable_not_idle(self):
        # clause 3
        ops, res = self.at_press(None)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "idle_unreadable", False))
        pre = next(s for s in res["steps"] if s["step"] == "pre_press")
        self.assertEqual((pre["ok"], pre["code"]), (False, "idle_unreadable"))
        self.assertNotIn("press_button", names(ops))

    def test_a_nan_click_at_the_press_is_unreadable_not_idle(self):
        ops, res = self.at_press(press_at(key=555.0, click=math.nan))
        self.assertEqual((res["state"], res["code"]), ("failed", "idle_unreadable"))
        self.assertNotIn("press_button", names(ops))

    def test_other_unusable_readings_are_unreadable_too(self):
        bad = ({"any": 999.0, "key": 555.0}, {"any": 999.0, "click": 555.0},
               press_at(key=-1.0, click=555.0), press_at(key=555.0, click=math.inf),
               press_at(key=math.nan, click=555.0), press_at(key="soon", click=555.0),
               press_at(key=555.0, click=None), [555.0, 666.0], 5.0)
        for b in bad:
            with self.subTest(bad=b):
                self.tearDown(); self.setUp(); self.events = []
                ops, res = self.at_press(b)
                self.assertEqual(res["code"], "idle_unreadable", b)
                self.assertNotIn("press_button", names(ops))


class PressRefusalEndsSafelyTest(PressCase):
    def test_a_key_press_at_the_press_ends_failed_cleared_and_unpressed(self):
        # clause 4: end to end through handle(), from the fake's own call list
        ops, res = self.at_press(press_at(any_s=888.0, key=2.5, click=555.0))
        self.assertEqual(self.result(), res)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "user_input_during_send", False))
        self.assertEqual(steps(res)[:2], ["version", "idle"])
        # round 2 I-1: the input check is now the last step; the pre_press and clear pins moved
        # back by one index and still assert the same two steps
        self.assertEqual(steps(res)[-4:], ["pre_press", "clear", "input_check", "restore_front"])  # round 3: the restore_front step ends the list
        pre = res["steps"][-4]  # round 3: one further back, the restore_front step is the last
        self.assertEqual((pre["ok"], pre["code"]), (False, "user_input_during_send"))
        self.assertEqual(res["steps"][-3]["ok"], True)
        self.assertEqual(res["steps"][-2], {"step": "input_check", "ok": True, "code": "no_change"})
        self.assertEqual(res["steps"][-1], {"step": "restore_front", "ok": True, "code": "not_needed"})
        self.assertNotIn("press_button", names(ops))
        self.assertNotIn("find_sent", names(ops))
        self.assertIn("wake", names(ops), "the sender had filled the box before the gate")
        self.assertEqual(ops.value, "", "tidy() cleared the box the sender filled")
        self.assertFalse(self.marker().exists())
        self.assertEqual(self.sends(), [], "a refusal at the gate is not counted by the fence")
        self.assertEqual(ops.idle_reads, 2)

    def test_the_same_run_without_input_sends(self):
        ops, res = self.at_press(press_at(key=555.0, click=666.0))
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("sent", "ok", True))
        self.assertEqual(steps(res)[-4:], ["pre_press", "send", "db_confirm", "restore_front"])  # round 3: the restore_front step ends the list


TYPED = TEXT = ph.TEXT


class InputCheckCase(PressCase):
    """Round 2 I-1 (D-2026-11-05-01): after the press check refuses `user_input_during_send`
    the run looks at WhatsApp's DB and the box before it says nothing went out. The press
    reading is the fake's second idle read: `touch(ops)` changes the world at that moment, as
    the person's keys would (Reviewer probes P2 and P3)."""

    def run_checked(self, touch=None, outbound=False, body=None, snapshot=None, **ops_kw):
        ops = self.ops(readings=[ALL, press_at(key=2.5, click=555.0)], lag=LAG, **ops_kw)
        inner_lookup = ops.lookup_chat
        ops.outbound = outbound
        order = ops.order = []
        real_read, real_sleep, real_snap = ops.outbound_since, ops.sleep, ops.ax_snapshot
        ops.outbound_since = lambda b, c: (order.append("read"), real_read(b, c))[1]
        ops.sleep = lambda secs: (order.append(("sleep", secs)), real_sleep(secs))[1]
        real_idle = ops.idle
        state = {"typed": False}

        def idle():
            r = real_idle()
            if ops.idle_reads == 2 and touch is not None:
                touch(ops)
                state["typed"] = True
            return r
        ops.idle = idle

        def snap():
            t = real_snap()
            if state["typed"] and snapshot is not None:
                t = snapshot(t)
            return t
        ops.ax_snapshot = snap
        del inner_lookup
        return ops, self.run_job(ops, body)

    def input_check(self, res):
        return [s for s in res["steps"] if s["step"] == "input_check"]

    def maybe_sent(self, ops, res, code, **kw):
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("unknown", "user_input_maybe_sent", False), res)
        self.assertEqual(self.input_check(res), [{"step": "input_check", "ok": False, "code": code}])
        self.assertEqual(steps(res)[-4:], ["pre_press", "clear", "input_check", "restore_front"])  # round 3: the restore_front step ends the list
        self.assertNotIn("press_button", names(ops))  # clause 6
        self.assertNotIn("pressed", [s["step"] for s in res["steps"]])
        self.assertEqual(self.result(res["send_id"]), res)

    def snaps(self, ops):
        return names(ops).count("ax_snapshot")


def type_return_sends(ops):
    """P3: the person's Return at the press sends the client's text: the box empties, the text
    is recorded as sent, and a new outgoing row (a different text is just as good) is in the DB."""
    ops.sent_text, ops.value, ops.model = ph.TEXT, "", ""
    ops.outbound = True


def type_letters(ops):
    """P2: the person's letters land after the client's text."""
    ops.value = ops.model = ph.TEXT + "asdf"


def box_without_string(**kw):
    def fn(t):
        t = dict(t, elements=[dict(e, value=None, **kw) if e.get("role") == "AXTextArea" else e
                              for e in t["elements"]])
        return t
    return fn


def box_with(**kw):
    """The compose box as AX reports it after the person's keys: any fields, a string value too."""
    def fn(t):
        return dict(t, elements=[dict(e, **kw) if e.get("role") == "AXTextArea" else e
                                 for e in t["elements"]])
    return fn


READS = sender_mod.CONFIRM_SECONDS + 1  # the confirm loop's reads: one more than its sleeps


class StaleAndUnreadableDoNotCheckTest(InputCheckCase):
    def test_a_stale_refusal_makes_no_outbound_read_and_no_extra_snapshot(self):
        # clause 1: the same stale job the PressCheckTest uses; its own code, as today
        ops, res = self.at_press(press_at(key=13.0, click=14.0), STALE_BODY, lag=12.0)
        self.assertEqual((res["state"], res["code"]), ("failed", "stale"))
        self.assertEqual(steps(res)[-3:], ["pre_press", "clear", "restore_front"])  # round 3: the restore_front step ends the list
        self.assertEqual(ops.outbound_reads, 0)
        self.assertNotIn("outbound_since", names(ops))
        self.assertEqual(self.input_check(res), [])
        stale_snaps = self.snaps(ops)
        # the typed stop takes exactly one snapshot more than this refusal does
        ops2, res2 = self.run_checked(body=dict(ph.job(), send_id="42"))
        self.assertEqual(res2["code"], "user_input_during_send")
        self.assertEqual(self.snaps(ops2), stale_snaps + 1)

    def test_idle_unreadable_at_the_press_makes_no_outbound_read(self):
        ops, res = self.at_press(None)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "idle_unreadable", False))
        self.assertEqual(ops.outbound_reads, 0)
        self.assertEqual(self.input_check(res), [])
        self.assertEqual(steps(res)[-3:], ["pre_press", "clear", "restore_front"])  # round 3: the restore_front step ends the list


class InputCheckOutcomesTest(InputCheckCase):
    def test_b_a_return_that_sent_the_text_ends_unknown_new_outbound(self):
        # clause 4 (b), probe P3; no snapshot is taken after the row is found
        ops, res = self.run_checked(type_return_sends, body=dict(ph.job(), send_id="42"))
        self.assertEqual(self.result("42"), res)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("unknown", "user_input_maybe_sent", False))
        self.assertEqual(self.input_check(res), [{"step": "input_check", "ok": False,
                                                  "code": "new_outbound"}])
        self.assertNotIn("press_button", names(ops))
        self.assertEqual(ops.sent_text, ph.TEXT, "the fake recorded the person's Return as the send")
        after = ops.calls[ops.calls.index(("outbound_since", 10, ph.CHAT_PK)):]
        self.assertNotIn("ax_snapshot", after, "found a row: no look at the box")
        self.assertEqual(ops.calls.count(("outbound_since", 10, ph.CHAT_PK)), 1)

    def test_b_a_new_row_with_other_text_counts_too(self):
        ops, res = self.run_checked(lambda o: setattr(o, "outbound", True))
        self.maybe_sent(ops, res, "new_outbound")

    def test_d_letters_in_the_box_end_unknown_box_changed(self):
        # clause 4 (d), probe P2: the job text plus "asdf"; the sender leaves that box alone
        ops, res = self.run_checked(type_letters)
        self.maybe_sent(ops, res, "box_changed")
        self.assertEqual(ops.value, ph.TEXT + "asdf", "the sender did not touch the box")
        self.assertEqual(ops.outbound_reads, READS)  # round 2 I-1b: the confirm window, not 3

    def test_d_a_box_with_other_text_only_is_changed_too(self):
        ops, res = self.run_checked(lambda o: setattr(o, "value", "hello"))
        self.maybe_sent(ops, res, "box_changed")

    def test_d_a_box_with_no_string_but_characters_is_changed(self):
        ops, res = self.run_checked(lambda o: None, snapshot=box_without_string(nchars=5))
        self.maybe_sent(ops, res, "box_changed")

    def test_a_a_read_that_raises_ends_unknown_db_unreadable(self):
        # clause 4 (a): on the first read; no snapshot and no further read
        ops, res = self.run_checked(outbound=RuntimeError("db gone"))
        self.maybe_sent(ops, res, "db_unreadable")
        self.assertEqual(ops.outbound_reads, 1)
        self.assertEqual(ops.order[ops.order.index("read"):], ["read"])

    def test_a_a_read_that_raises_on_the_second_read_still_ends_unknown(self):
        ops, res = self.run_checked(outbound=[False, RuntimeError("db gone")])
        self.maybe_sent(ops, res, "db_unreadable")
        self.assertEqual(ops.outbound_reads, 2)

    def test_c_a_blind_look_ends_unknown_box_unreadable(self):
        ops, res = self.run_checked(lambda o: None, snapshot=lambda t: blind_tree(t))
        self.maybe_sent(ops, res, "box_unreadable")

    def test_c_no_compose_box_found_ends_unknown_box_unreadable(self):
        ops, res = self.run_checked(lambda o: None,
                                    snapshot=lambda t: dict(t, elements=[
                                        e for e in t["elements"] if e.get("role") != "AXTextArea"]))
        self.maybe_sent(ops, res, "box_unreadable")

    def test_c_a_box_with_no_proof_either_way_ends_unknown_box_unreadable(self):
        ops, res = self.run_checked(lambda o: None, snapshot=box_without_string())
        self.maybe_sent(ops, res, "box_unreadable")

    def test_e_nothing_changed_ends_failed_exactly_as_before(self):
        # clause 4 (e): a box with a string that is only spaces counts as empty after _norm
        ops, res = self.run_checked(lambda o: None)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "user_input_during_send", False))
        self.assertEqual(self.input_check(res), [{"step": "input_check", "ok": True, "code": "no_change"}])
        self.assertNotIn("press_button", names(ops))
        self.assertEqual(ops.value, "")
        self.assertEqual(ops.outbound_reads, READS)  # round 2 I-1b: the confirm window, not 3

    def test_e_a_box_of_only_spaces_is_empty(self):
        ops, res = self.run_checked(lambda o: setattr(o, "value", " \u00a0 "))
        self.assertEqual((res["state"], res["code"]), ("failed", "user_input_during_send"))
        self.assertEqual(self.input_check(res)[0]["code"], "no_change")

    def test_e_the_empty_box_the_real_app_shows_is_empty(self):
        # WhatsApp's empty box answers no string, error -25212, count 0
        ops, res = self.run_checked(lambda o: None,
                                    snapshot=box_without_string(nchars=0, value_err=-25212))
        self.assertEqual((res["state"], res["code"]), ("failed", "user_input_during_send"))
        self.assertEqual(self.input_check(res)[0]["code"], "no_change")

    def test_i1b_a_string_box_with_no_visible_character_and_a_larger_count_is_unreadable(self):
        # round 2 I-1b clause 1 (a), the Reviewer's P1: the letters were typed, AX reports "" but
        # counts 7 characters. box_state calls that unreadable; it must not read as no_change.
        ops, res = self.run_checked(lambda o: None, snapshot=box_with(value="", nchars=7))
        self.maybe_sent(ops, res, "box_unreadable")

    def test_i1b_a_direction_mark_box_with_a_larger_count_is_unreadable(self):
        # the Reviewer's P1b: only a left-to-right mark shows, the count is 7
        ops, res = self.run_checked(lambda o: None, snapshot=box_with(value="\u200e", nchars=7))
        self.maybe_sent(ops, res, "box_unreadable")

    def test_i1b_the_placeholder_as_the_value_with_a_zero_count_is_empty(self):
        # clause 1 (b), the Reviewer's P2 / m-1: WhatsApp's empty box, nothing typed
        ops, res = self.run_checked(
            lambda o: None,
            snapshot=box_with(value="Type a message", placeholder="Type a message", nchars=0))
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "user_input_during_send", False))
        self.assertEqual(self.input_check(res), [{"step": "input_check", "ok": True, "code": "no_change"}])

    def test_i1b_a_box_of_only_a_direction_mark_with_a_count_of_one_is_empty(self):
        # clause 1 (c), m-4's M3 shape: U+200E is shown as nothing and counted as one
        ops, res = self.run_checked(lambda o: None, snapshot=box_with(value="\u200e", nchars=1))
        self.assertEqual((res["state"], res["code"]), ("failed", "user_input_during_send"))
        self.assertEqual(self.input_check(res), [{"step": "input_check", "ok": True, "code": "no_change"}])

    def test_i1b_visible_text_with_a_count_is_still_box_changed(self):
        # clause 1 (d): the letters-in-the-box shape through box_state, with a count
        ops, res = self.run_checked(lambda o: None, snapshot=box_with(value="asdf", nchars=4))
        self.maybe_sent(ops, res, "box_changed")

    def test_a_new_row_wins_over_a_changed_box(self):
        # (b) is checked before (d): both true, the row decides
        def both(o):
            type_letters(o)
            o.outbound = True
        ops, res = self.run_checked(both)
        self.maybe_sent(ops, res, "new_outbound")


class InputCheckReadsTest(InputCheckCase):
    def test_a_row_that_shows_on_the_second_read_is_2_reads_and_1_sleep(self):
        # clause 3
        ops, res = self.run_checked(outbound=[False, True])
        self.maybe_sent(ops, res, "new_outbound")
        tail = ops.order[ops.order.index("read"):]
        self.assertEqual(tail, ["read", ("sleep", 1), "read"])
        self.assertEqual(ops.outbound_reads, 2)

    def test_no_row_is_the_confirm_window_in_reads_and_sleeps(self):
        # round 2 I-1b clause 2 (b): the confirm loop's shape, CONFIRM_SECONDS + 1 reads and
        # CONFIRM_SECONDS sleeps (was 3 reads and 2 sleeps), one second apart
        ops, res = self.run_checked(outbound=False)
        self.assertEqual(res["code"], "user_input_during_send")
        tail = ops.order[ops.order.index("read"):]
        self.assertEqual(tail, ["read"] + [("sleep", 1), "read"] * sender_mod.CONFIRM_SECONDS)
        self.assertEqual(ops.outbound_reads, sender_mod.CONFIRM_SECONDS + 1)
        self.assertEqual(sum(1 for x in tail if x == ("sleep", 1)), sender_mod.CONFIRM_SECONDS)
        self.assertGreater(ops.outbound_reads, 3, "the old window was 3 reads")

    def test_a_row_that_shows_on_the_fourth_read_ends_unknown_new_outbound(self):
        # clause 2 (a), the Reviewer's P4: the old window (3 reads) ended this `failed`
        ops, res = self.run_checked(outbound=[False, False, False, True])
        self.maybe_sent(ops, res, "new_outbound")
        tail = ops.order[ops.order.index("read"):]
        self.assertEqual(tail, ["read", ("sleep", 1)] * 3 + ["read"])
        self.assertEqual(ops.outbound_reads, 4)

    def test_a_row_on_the_last_read_still_counts(self):
        # the deadline is checked after the read, as the confirm loop does: the 31st read is made
        ops, res = self.run_checked(outbound=[False] * sender_mod.CONFIRM_SECONDS + [True])
        self.maybe_sent(ops, res, "new_outbound")
        self.assertEqual(ops.outbound_reads, sender_mod.CONFIRM_SECONDS + 1)

    def test_a_read_that_raises_late_in_the_window_ends_unknown_db_unreadable(self):
        # clause 2 (d): a raise on any read, here the fifth
        ops, res = self.run_checked(outbound=[False] * 4 + [RuntimeError("db gone")])
        self.maybe_sent(ops, res, "db_unreadable")
        self.assertEqual(ops.outbound_reads, 5)

    def test_a_read_that_raises_on_the_last_read_ends_unknown_db_unreadable(self):
        ops, res = self.run_checked(
            outbound=[False] * sender_mod.CONFIRM_SECONDS + [RuntimeError("db gone")])
        self.maybe_sent(ops, res, "db_unreadable")
        self.assertEqual(ops.outbound_reads, sender_mod.CONFIRM_SECONDS + 1)

    def test_a_read_that_raises_on_any_read_of_the_window_ends_unknown_db_unreadable(self):
        # round 4 pins A (X3/X15): clause 2 (d), "a read that raises on any read still ends
        # db_unreadable". Every read index of the window: False before it, a raise on it only.
        for k in range(1, sender_mod.CONFIRM_SECONDS + 2):
            with self.subTest(raises_on_read=k):
                self.clock[0], self.slept, self.events = NOON, [], []  # a fresh run each time
                # the raise is on read k only: every other read, before and after, says False (the
                # fake repeats its last item, so a trailing raise would raise again on read k + 1)
                outbound = [False] * (k - 1) + [RuntimeError("db gone")] \
                    + [False] * sender_mod.CONFIRM_SECONDS
                ops, res = self.run_checked(outbound=outbound, body=dict(ph.job(), send_id=f"x{k}"))
                self.maybe_sent(ops, res, "db_unreadable")
                self.assertEqual((res["state"], res["code"]), ("unknown", "user_input_maybe_sent"))
                self.assertEqual(ops.outbound_reads, k, "no read after the one that raised")

    def test_input_check_reads_is_gone(self):
        # one number for "did it go out": the old constant must not come back beside it
        self.assertFalse(hasattr(sender_mod, "INPUT_CHECK_READS"))

    def test_a_row_on_the_first_read_is_1_read_and_no_sleep(self):
        ops, res = self.run_checked(outbound=True)
        self.assertEqual(ops.order[ops.order.index("read"):], ["read"])

    def test_the_read_is_given_the_runs_baseline_and_chat(self):
        ops, _ = self.run_checked(outbound=False)
        self.assertEqual([c for c in ops.calls if c[0] == "outbound_since"] if False else
                         [c for c in ops.calls if isinstance(c, tuple) and c[0] == "outbound_since"],
                         [("outbound_since", ops.baseline, ph.CHAT_PK)] * READS)


class InputCheckDryTest(InputCheckCase):
    def test_a_dry_job_with_a_changed_box_ends_unknown_never_dry(self):
        # clause 5
        ops, res = self.run_checked(type_letters, body=dict(ph.job(), dry=True))
        self.maybe_sent(ops, res, "box_changed")
        self.assertNotEqual(res["state"], "dry")

    def test_a_dry_job_with_a_new_row_ends_unknown(self):
        ops, res = self.run_checked(type_return_sends, body=dict(ph.job(), dry=True))
        self.maybe_sent(ops, res, "new_outbound")

    def test_a_dry_job_with_nothing_changed_ends_failed_as_before(self):
        ops, res = self.run_checked(lambda o: None, body=dict(ph.job(), dry=True))
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "user_input_during_send", False))
        self.assertEqual(self.input_check(res)[0]["code"], "no_change")
        self.assertNotIn("press_button", names(ops))


# ---- round 2 pins 6 (tests only): the survivors of both round 2 gates and the I-1 proof ----

CAPS = (("rate_hour", [NOON - 10 * i for i in range(1, fence.PER_HOUR + 1)]),
        # the day cap reached by sends older than an hour, so the hour cap stays clear
        ("rate_day", [NOON - 3700 - 10 * i for i in range(fence.DAY_CAP)]))


def reach_cap_at_lookup(case, ops, sends):
    """Another process's sends land between the wait and the press: the start-of-job fence check
    has passed, the one at the press sees the cap (fence.record keeps `proven`)."""
    inner = ops.lookup_chat

    def lookup(jid):
        fence.record(common.state_path(case.home), sends, NOON - 1)
        return inner(jid)
    ops.lookup_chat = lookup


class DryCapNeverBeatsTheKeyPressTest(PressCase):
    """FG1 (first gate m-7, 2b proof S-1): the press check runs before the dry job's cap check."""

    def run_dry(self, sends, press):
        self.tearDown(); self.setUp(); self.events = []
        ops = self.ops(readings=[ALL, press], lag=LAG)
        reach_cap_at_lookup(self, ops, sends)
        return ops, self.run_job(ops, dict(ph.job(), dry=True))

    def test_a_reached_cap_and_a_key_press_at_the_press_end_user_input_during_send(self):
        for cap, sends in CAPS:
            with self.subTest(cap=cap):
                ops, res = self.run_dry(sends, press_at(key=6.0, click=555.0))
                self.assertEqual(fence.check(self.sends(), self.clock[0]), cap,
                                 "the fixture: the cap is reached when the press check runs")
                self.refused(ops, res)
                self.assertNotEqual(res["code"], cap)
                self.assertEqual(ops.outbound_reads, READS)  # the typed stop's confirm window ran
                self.assertIn("outbound_since", names(ops))

    def test_the_same_cap_without_a_key_press_ends_with_the_cap_code(self):
        # the control: the cap fixture is live, so only the press check's order separates the two
        for cap, sends in CAPS:
            with self.subTest(cap=cap):
                ops, res = self.run_dry(sends, press_at(key=555.0, click=666.0))
                self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", cap, False))
                pre = next(s for s in res["steps"] if s["step"] == "pre_press")
                self.assertEqual((pre["ok"], pre["code"]), (False, cap))
                self.assertEqual(ops.outbound_reads, 0)
                self.assertNotIn("press_button", names(ops))


class RealOpsIdleUnreadableTest(unittest.TestCase):
    def test_real_ops_idle_is_none_when_the_reader_gives_none(self):
        # m-5: a fake idle.read, never the real CoreGraphics call
        with mock.patch.object(idle, "read", return_value=None) as read:
            self.assertIsNone(sender_mod.RealOps(Path("/nonexistent")).idle())
        self.assertEqual(read.call_count, 1)


class ZeroAgeAtThePressTest(PressCase):
    """m-6: an age of exactly 0.0 is a reading (a key pressed this instant), not an unreadable one."""

    def test_the_input_ages_accept_exactly_zero(self):
        self.assertEqual(agent._input_ages({"any": 5.0, "key": 0.0, "click": 0.0}), (0.0, 0.0))
        self.assertEqual(agent._input_ages({"any": 5.0, "key": 0.0, "click": 3.0}), (0.0, 3.0))
        self.assertEqual(agent._input_ages({"any": 5.0, "key": 3.0, "click": 0.0}), (3.0, 0.0))

    def test_a_key_age_of_exactly_zero_ends_user_input_during_send_not_idle_unreadable(self):
        ops, res = self.at_press(press_at(any_s=888.0, key=0.0, click=555.0))
        self.refused(ops, res)
        self.assertNotEqual(res["code"], "idle_unreadable")

    def test_a_click_age_of_exactly_zero_ends_user_input_during_send_not_idle_unreadable(self):
        ops, res = self.at_press(press_at(any_s=888.0, key=555.0, click=0.0))
        self.refused(ops, res)
        self.assertNotEqual(res["code"], "idle_unreadable")


def snaps_of_a_refusal_at_the_gate(case):
    """Snapshots a refusal at the gate takes without looking at the DB and the box: the typed stop
    (user_input_during_send, nothing changed) takes exactly one more, for its look at the box.
    Read from the typed stop, so it holds whatever the other refusals do."""
    case.tearDown(); case.setUp(); case.events = []
    ops, res = case.run_checked(body=dict(ph.job(), send_id="42"))
    assert res["code"] == "user_input_during_send", res["code"]
    return case.snaps(ops) - 1


class OtherPressRefusalsDoNotCheckTest(InputCheckCase):
    """Clause 1 gap (I-1 proof): only user_input_during_send looks at the DB and the box. A
    refusal of version_changed, of a fence code or of the marker write ends `failed` with its
    own code, makes no outbound read and takes no snapshot more than the stale refusal does."""

    def key_clean(self):
        return self.ops(readings=[ALL, press_at(key=555.0, click=666.0)], lag=LAG)

    def assert_own_code(self, ops, res, code, ref):
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", code, False))
        pre = next(s for s in res["steps"] if s["step"] == "pre_press")
        self.assertEqual((pre["ok"], pre["code"]), (False, code))
        self.assertEqual(steps(res)[-3:], ["pre_press", "clear", "restore_front"])  # round 3: the restore_front step ends the list
        self.assertEqual(self.input_check(res), [])
        self.assertEqual(ops.outbound_reads, 0)
        self.assertNotIn("outbound_since", names(ops))
        self.assertEqual(self.snaps(ops), ref, "no snapshot more than any other refusal takes")
        self.assertNotIn("press_button", names(ops))

    def fresh(self):
        self.tearDown(); self.setUp(); self.events = []

    def test_version_changed(self):
        ref = snaps_of_a_refusal_at_the_gate(self)
        self.fresh()
        ops = self.key_clean()
        inner = ops.lookup_chat

        def lookup(jid):
            ops.version = "100.0.0"  # WhatsApp updated between the wait and the press
            return inner(jid)
        ops.lookup_chat = lookup
        res = self.run_job(ops)
        self.assert_own_code(ops, res, "version_changed", ref)

    def test_a_fence_code(self):
        ref = snaps_of_a_refusal_at_the_gate(self)
        for cap, sends in CAPS:
            with self.subTest(cap=cap):
                self.fresh()
                ops = self.key_clean()
                reach_cap_at_lookup(self, ops, sends)
                res = self.run_job(ops)
                self.assert_own_code(ops, res, cap, ref)
                self.assertEqual(self.sends(), sends + [NOON - 1], "nothing was reserved")

    def test_the_marker_write_already_there(self):
        ref = snaps_of_a_refusal_at_the_gate(self)
        self.fresh()
        ops = self.key_clean()
        inner = ops.lookup_chat

        def lookup(jid):
            self.marker().write_text("{}")  # another run's marker, created before ours
            return inner(jid)
        ops.lookup_chat = lookup
        res = self.run_job(ops)
        self.assert_own_code(ops, res, "marker_exists", ref)

    def test_the_marker_write_failing(self):
        ref = snaps_of_a_refusal_at_the_gate(self)
        self.fresh()
        ops = self.key_clean()
        real = common.write_json_atomic

        def write(path, *a, **kw):
            if Path(path).name.startswith("pressing-"):
                raise OSError("disk full")
            return real(path, *a, **kw)
        with mock.patch.object(common, "write_json_atomic", write):
            res = self.run_job(ops)
        self.assert_own_code(ops, res, "marker_failed", ref)


PHONE_NAME = "+" + ph.DIGITS            # the configured name is the number itself
PHONE_LABEL = "+999 555 00077"          # what the header shows: the same digits, spaced


class PhoneWa(AgentOps):
    """A phone-number chat: the header carries the recipient's digits, not the configured name."""

    def ax_snapshot(self):
        self.calls.append("ax_snapshot")
        return wa_tree(self.value, bool(self.model), header=PHONE_LABEL, send_label=self.send_label)


class InputCheckBoxReadTest(InputCheckCase):
    def test_4k_a_blind_snapshot_still_holding_the_view_and_an_empty_box_is_unreadable(self):
        # the fixture clears every other check: the view, an empty box; only the blind marks differ
        marked = blind_holding_view(wa_tree("", False))
        ok, _, box = ax.chat_view(marked, ph.HEADER, ph.DIGITS)
        self.assertTrue(ok, "the blind snapshot still holds the chat view")
        self.assertEqual(ax.box_state(box), "empty")
        self.assertIs(ax.is_blind(marked), True)
        # blind only for the input check's own look (after its reads), not for the clear's read-backs
        seen = []
        ops, res = self.run_checked(
            seen.append, snapshot=lambda t: blind_holding_view(t) if seen[0].outbound_reads else t)
        self.maybe_sent(ops, res, "box_unreadable")
        # the same run without the blind marks reads the empty box: failed, no_change
        self.tearDown(); self.setUp(); self.events = []
        ops, res = self.run_checked(lambda o: None)
        self.assertEqual(self.input_check(res), [{"step": "input_check", "ok": True,
                                                  "code": "no_change"}])

    def test_4l_a_phone_number_chat_with_a_clean_empty_box_ends_failed_no_change(self):
        rcpt = ph.rcpt(header=PHONE_NAME)
        tree = wa_tree("", False, header=PHONE_LABEL)
        ok, _, box = ax.chat_view(tree, PHONE_NAME, ph.DIGITS)
        self.assertTrue(ok, "the header matches by the digits")
        self.assertEqual(ax.box_state(box), "empty")
        self.assertFalse(ax.chat_view(tree, PHONE_NAME, "")[0], "and by nothing else")
        ops, res = self.run_checked(lambda o: None, base=PhoneWa, rcpt=rcpt)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "user_input_during_send", False), res)
        self.assertEqual(self.input_check(res), [{"step": "input_check", "ok": True,
                                                  "code": "no_change"}])
        self.assertNotIn("press_button", names(ops))


class InputCheckUsesTheRunsBaselineTest(InputCheckCase):
    def test_m2_the_check_reads_with_the_run_baseline_not_a_fresh_one(self):
        # db_baseline grows by one on every call: 10 at the start of the run, 11 on a second call.
        # The person's row is pk 11 in this chat: above 10, not above 11.
        rows = [(11, ph.CHAT_PK)]
        ops, res = self.run_checked(
            lambda o: None, baseline_step=1,
            outbound=lambda baseline, chat: any(pk > baseline and c == chat for pk, c in rows))
        self.maybe_sent(ops, res, "new_outbound")
        self.assertEqual(ops.calls.count("db_baseline"), 1, "the run reads its baseline once")
        self.assertEqual([c for c in ops.calls if isinstance(c, tuple) and c[0] == "outbound_since"],
                         [("outbound_since", 10, ph.CHAT_PK)])

    def test_m2_the_fixture_goes_red_on_a_fresh_baseline(self):
        # the other side: with the row at pk 11 and the baseline asked again (11), no row is newer
        ops = ph.FakeOps(baseline_step=1)
        self.assertEqual((ops.db_baseline(), ops.db_baseline()), (10, 11))
        ops.outbound = lambda baseline, chat: any(pk > baseline for pk in (11,))
        self.assertIs(ops.outbound_since(10, ph.CHAT_PK), True)
        self.assertIs(ops.outbound_since(11, ph.CHAT_PK), False)


class InputCheckSnapshotOrderTest(InputCheckCase):
    def test_m4_the_box_snapshot_comes_after_the_last_database_read(self):
        ops, res = self.run_checked(outbound=False, snapshot=lambda t: t, touch=lambda o: None)
        self.assertEqual(res["code"], "user_input_during_send")
        reads = [i for i, c in enumerate(ops.calls)
                 if isinstance(c, tuple) and c[0] == "outbound_since"]
        self.assertEqual(len(reads), READS)
        first, last = reads[0], reads[-1]
        self.assertNotIn("ax_snapshot", ops.calls[first:last], "no look at the box inside the window")
        self.assertEqual(ops.calls[last + 1:].count("ax_snapshot"), 1,
                         "the one look at the box comes after the last read")
        self.assertEqual(ops.calls[-1], "ax_snapshot")


class WaitPassedThenSenderErrorTest(WaitCase):
    def test_a_lookup_chat_that_raises_anything_keeps_the_passed_idle_step(self):
        # 2a proof survivor 21b: a non-ChatError exception after the wait passed
        ops = self.ops(readings=reading(999.0), chat_error=RuntimeError("db gone"))
        res = self.run_job(ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "db_unreadable"))
        self.assertEqual(steps(res), ["version", "idle", "recipient", "restore_front"])  # round 3: the restore_front step ends the list
        self.assertEqual(res["steps"][1], {"step": "idle", "ok": True, "code": "ok", "waited_ms": 0})
        rec = res["steps"][2]
        self.assertEqual((rec["ok"], rec["code"], rec["error"]), (False, "db_unreadable", "RuntimeError"))


class IdleModuleImportsTest(unittest.TestCase):
    def test_idle_py_imports_nothing_from_tools(self):
        # 2a thin clause 1: the installer does not ship tools/, so the module copies its constants
        tree = ast.parse(Path(idle.__file__).read_text())
        imported = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported |= {a.name for a in node.names}
            elif isinstance(node, ast.ImportFrom):
                imported.add(("." * node.level) + (node.module or ""))
        self.assertTrue({"ctypes", "ctypes.util", "math"} <= imported, imported)
        for name in imported:
            self.assertNotEqual(name.split(".")[0], "tools", name)
            self.assertNotIn("tools", name.split("."), name)


class MainWiresTheRealReaderTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def test_main_builds_real_ops_whose_idle_reaches_the_reader(self):
        common.app_support(self.home).mkdir(parents=True)
        common.config_path(self.home).write_text('{"allow_jids": null}')
        built = []
        sentinel = {"any": 8.0, "key": 9.0, "click": 10.0}

        def serve(cfg, ops, **kw):
            built.append(ops)
        with mock.patch.object(agent, "serve", serve), \
                mock.patch.object(idle, "read", return_value=sentinel) as read:
            self.assertEqual(agent.main(home=self.home, loops=0, native=FakeNative()), 0)
            self.assertIsInstance(built[0], sender_mod.RealOps)
            self.assertIs(built[0].idle(), sentinel)
        self.assertEqual(read.call_count, 1)


if __name__ == "__main__":
    unittest.main()
