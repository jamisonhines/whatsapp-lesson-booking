"""Reach any chat, Task 7: the `spare` flag and the Air's WhatsApp relaunch.

On a spare Mac (config `spare: true`, set only by install.py --spare; the Air) the send's open
step may quit WhatsApp and open it again, once per send, when the open step would end ax_blind
or the search rung's press was ignored (search_press_ignored, measured on the Air when its
WhatsApp had run 28 hours and stopped taking presses). A search the step typed is cleared
first (a clear that fails is not a stop: the relaunch empties the search). Then the open step
starts again from its top with a fresh db_baseline, and the stray step may press the Chats tab
again (the relaunched WhatsApp opened on the Updates tab). Never on a Mac that is not spare
(the Pro, where WhatsApp is never quit), never after the fill, never in a create job.

The quit is WhatsApp > Quit WhatsApp pressed by AX (axnative.quit_whatsapp), then SIGTERM to
WhatsApp's own pid only after the quit wait; the open is `open -b` with a fixed argv. No
AppleScript, no posted event. Steps carry codes and counts only.

Fake AX only: nothing here touches AX, an event, a process or WhatsApp. Every label is a
planted secret."""
from __future__ import annotations

import json
import signal
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import sender_helpers as ph
from sender import agent, ax, axnative, common, sender
from test_sender_flow import step, steps
from test_sender_search import FIELD, OTHERS, calls, downs, dry, go, route
from test_sender_stray import CHATS_TAB, MENU_ITEM, StrayWa, acted
import test_sender_agent as ta

BLIND = {"ok": True, "frontmost": False, "truncated": False, "windows": 0, "elements": [],
         "blind": True}
RELAUNCH_MS = 20000


class RelaunchWa(StrayWa):
    """StrayWa (the recipient's row off screen by default) on a Mac that is spare (spare: the
    value RealOps.spare would hold). blind: every snapshot is blind until a relaunch
    (stays_blind: after it too); fill_blind: every snapshot after the first set_text is blind.
    relaunch: records the call, takes RELAUNCH_MS on the fake clock and answers relaunch_code;
    "ok" is a fresh WhatsApp: presses taken again, no search, no menu, another chat open and
    the sidebar on the Updates tab (the Air, live file). close_window: the test switch's call."""

    def __init__(self, spare=True, blind=False, stays_blind=False, fill_blind=False,
                 relaunch_code="ok", **kw):
        kw.setdefault("on_screen", False)
        super().__init__(**kw)
        self.spare, self.blind, self.stays_blind = spare, blind, stays_blind
        self.fill_blind, self.relaunch_code = fill_blind, relaunch_code
        self.recover_seen = []

    def ax_snapshot(self):
        self.recover_seen.append(getattr(self, "recover", True))
        if self.blind:
            self.calls.append("ax_snapshot")
            return dict(BLIND)
        return super().ax_snapshot()

    def set_text(self, path, text, before, how):
        code = super().set_text(path, text, before, how)
        if self.fill_blind:
            self.blind = True
        return code

    def relaunch(self):
        self.calls.append(("relaunch",))
        self.t += RELAUNCH_MS / 1000
        if self.relaunch_code == "ok":
            self.blind = self.stays_blind
            self.press_ignored = self.cancel_holds = False
            self.search, self.mode, self.open, self.menu = None, False, False, False
            self.tab = True
        return self.relaunch_code

    def close_window(self):
        self.calls.append(("close_window",))
        return "ok"


def relaunches(ops):
    return calls(ops, "relaunch")


def at(ops, call):
    return ops.calls.index(call)


def assert_codes_only(t, res):
    blob = json.dumps(res)
    for secret in OTHERS + (ph.HEADER, ph.DIGITS, ph.TEXT, MENU_ITEM, "Tab Bar", "Updates",
                            "Quit", "WhatsApp"):
        t.assertNotIn(secret, blob)
    for s in res["steps"]:
        if s["step"] == "relaunch":
            t.assertEqual(set(s), {"step", "ok", "code", "ms"})
            t.assertIn(s["code"], sender.RELAUNCH_CODES)
            t.assertIsInstance(s["ms"], int)


class BlindOpenTest(unittest.TestCase):
    def test_blind_open_on_spare_relaunches_once_then_opens(self):
        ops = RelaunchWa(blind=True, on_screen=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        self.assertEqual(steps(res)[:9], ["app_running", "db_baseline", "stray", "open_chat",
                                          "relaunch", "app_running", "db_baseline", "stray",
                                          "open_chat"])
        first, second = [s for s in res["steps"] if s["step"] == "open_chat"]
        self.assertEqual((first["ok"], first["code"]), (False, "ax_blind"))
        self.assertTrue(second["ok"])
        self.assertEqual(step(res, "relaunch"),
                         {"step": "relaunch", "ok": True, "code": "ok", "ms": RELAUNCH_MS})
        self.assertEqual(len(relaunches(ops)), 1)
        # a fresh DB baseline after the relaunch, before the open step's first look
        bases = [i for i, c in enumerate(ops.calls) if c == "db_baseline"]
        self.assertEqual(len(bases), 2)
        self.assertLess(at(ops, ("relaunch",)), bases[1])
        # the relaunched WhatsApp opened on the Updates tab: the stray step pressed Chats
        stray2 = [s for s in res["steps"] if s["step"] == "stray"][1]
        self.assertEqual((stray2["code"], stray2["closed"]), ("ok", "tab"))
        # nothing typed into a compose box before the relaunch
        fills = [i for i, c in enumerate(ops.calls) if isinstance(c, tuple)
                 and c[0] in ("set_text", "wake", "press_button")]
        self.assertTrue(fills)
        self.assertLess(at(ops, ("relaunch",)), fills[0])
        assert_codes_only(self, res)

    def test_relaunch_only_once(self):
        ops = RelaunchWa(blind=True, stays_blind=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "ax_blind"))
        self.assertEqual(len(relaunches(ops)), 1)
        self.assertEqual([s["code"] for s in res["steps"] if s["step"] == "open_chat"],
                         ["ax_blind", "ax_blind"])
        self.assertEqual(steps(res)[-1], "open_chat")
        assert_codes_only(self, res)

    def test_no_window_after_open_stops_ax_blind(self):
        ops = RelaunchWa(blind=True, relaunch_code="no_window")
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "ax_blind"))
        self.assertEqual(steps(res)[-1], "relaunch")
        self.assertEqual({k: step(res, "relaunch")[k] for k in ("ok", "code")},
                         {"ok": False, "code": "no_window"})
        self.assertEqual(len([s for s in res["steps"] if s["step"] == "open_chat"]), 1)
        assert_codes_only(self, res)

    def test_a_failed_quit_or_open_stops_with_the_open_steps_own_code(self):
        for code, want in (("quit_failed", "ax_blind"), ("open_failed", "app_not_running")):
            with self.subTest(code=code):
                ops = RelaunchWa(blind=True, relaunch_code=code)
                res = go(ops)
                self.assertEqual((res["state"], res["code"]), ("failed", want))
                self.assertEqual(step(res, "relaunch")["code"], code)
                self.assertEqual(steps(res)[-1], "relaunch")

    def test_db_unreadable_after_the_relaunch_stops(self):
        ops = RelaunchWa(blind=True)
        inner = ops.relaunch

        def relaunch():
            ops.baseline_error = OSError("planted")
            return inner()
        ops.relaunch = relaunch
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "db_unreadable"))
        self.assertEqual(steps(res)[-3:], ["relaunch", "app_running", "db_baseline"])


class NotSpareTest(unittest.TestCase):
    """Review Focus 4: the Pro (not spare) never quits WhatsApp, whatever the code."""

    def test_not_spare_never_relaunches(self):
        for spare in (False, None, "yes", 1):
            with self.subTest(spare=spare):
                ops = RelaunchWa(spare=spare, blind=True)
                res = go(ops)
                self.assertEqual((res["state"], res["code"]), ("failed", "ax_blind"))
                self.assertEqual(relaunches(ops), [])
                self.assertNotIn("relaunch", steps(res))
        ops = RelaunchWa(blind=True)
        del ops.spare  # a fake without the attribute: as today
        res = go(ops)
        self.assertEqual((res["code"], relaunches(ops)), ("ax_blind", []))

    def test_press_ignored_on_not_spare_never_relaunches_and_chats_down_goes_on(self):
        ops = RelaunchWa(spare=False, press_ignored=True)
        res = go(ops)
        self.assertEqual(relaunches(ops), [])
        st = step(res, "open_chat")
        self.assertEqual(st["search"], "search_press_ignored")
        self.assertIn("chats_down", [r["rung"] for r in st["routes"]])
        self.assertTrue(downs(ops))
        self.assertTrue(step(res, "search_cleared")["ok"])
        self.assertEqual((res["state"], res["code"]), ("failed", "chat_not_open"))

    def test_blind_after_fill_never_relaunches(self):
        ops = RelaunchWa(on_screen=True, fill_blind=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "ax_blind"))
        self.assertEqual(relaunches(ops), [])
        self.assertEqual((step(res, "fill")["ok"], step(res, "fill")["code"]),
                         (False, "ax_blind"))
        self.assertNotIn("relaunch", steps(res))

    def test_too_late_for_the_job_never_relaunches(self):
        ops = RelaunchWa(blind=True)
        res = sender.run_send(dry(), ph.rcpt(url=False), ops, can_relaunch=lambda: False)
        self.assertEqual((res["state"], res["code"]), ("failed", "ax_blind"))
        self.assertEqual(relaunches(ops), [])
        self.assertEqual(step(res, "open_chat")["relaunch"], "too_late")
        ops = RelaunchWa(press_ignored=True)
        res = sender.run_send(dry(), ph.rcpt(url=False), ops, can_relaunch=lambda: False)
        self.assertEqual((res["state"], res["code"]), ("failed", "chat_not_open"))
        self.assertEqual(relaunches(ops), [])
        self.assertTrue(step(res, "search_cleared")["ok"])  # cleared as at every stop


class StaleAfterRelaunchTest(unittest.TestCase):
    """Final review M4: a job that would pass its age limit (job.MAX_AGE) within one more open
    step (STALE_AHEAD seconds) ends `stale` right after the relaunch, before the second open
    step, nothing typed: never a long run the board would report as maybe sent."""

    def test_stale_after_the_relaunch_ends_before_the_second_open_step(self):
        ops = RelaunchWa(blind=True, on_screen=True)
        asked = []

        def stale(ahead=0):
            asked.append(ahead)
            return True
        res = sender.run_send(dry(), ph.rcpt(url=False), ops, stale=stale)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "stale", False))
        self.assertEqual(steps(res)[-2:], ["relaunch", "expiry"])
        self.assertEqual({k: step(res, "expiry")[k] for k in ("ok", "code")},
                         {"ok": False, "code": "stale"})
        self.assertEqual(len([s for s in res["steps"] if s["step"] == "open_chat"]), 1)
        self.assertEqual(ops.calls.count("db_baseline"), 1)
        self.assertEqual(asked, [sender.STALE_AHEAD])
        self.assertEqual(sender.STALE_AHEAD, sender.OPEN_BUDGET)
        self.assertEqual(calls(ops, "set_text", "wake", "press_button"), [])
        assert_codes_only(self, res)

    def test_not_stale_the_second_open_step_runs(self):
        ops = RelaunchWa(blind=True, on_screen=True)
        res = sender.run_send(dry(), ph.rcpt(url=False), ops, stale=lambda ahead=0: False)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        self.assertNotIn("expiry", steps(res))


class PressIgnoredTest(unittest.TestCase):
    def test_press_ignored_on_spare_relaunches_once_then_opens(self):
        ops = RelaunchWa(press_ignored=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        self.assertEqual(len(relaunches(ops)), 1)
        first, second = [s for s in res["steps"] if s["step"] == "open_chat"]
        self.assertEqual((first["ok"], first["code"], first["search"]),
                         (False, "chat_not_open", "search_press_ignored"))
        # the ladder stopped at the ignored press: chats_down never scrolled before the relaunch
        self.assertNotIn("chats_down", [r["rung"] for r in first["routes"]])
        self.assertEqual(downs(ops), [])
        self.assertTrue(second["ok"])
        self.assertEqual(route(second, "search")["code"], "ok")
        self.assertEqual(steps(res)[3:10], ["open_chat", "search_cleared", "relaunch",
                                            "app_running", "db_baseline", "stray",
                                            "open_chat"])
        # ruling 4: the search the run typed into is cleared before the quit
        cancels = [i for i, c in enumerate(ops.calls) if c == ("cancel_search", tuple(FIELD))]
        self.assertLess(cancels[0], at(ops, ("relaunch",)))
        assert_codes_only(self, res)

    def test_the_chats_tab_is_pressed_after_the_relaunch_even_if_pressed_earlier(self):
        ops = RelaunchWa(press_ignored=True, tab=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        strays = [s for s in res["steps"] if s["step"] == "stray"]
        self.assertEqual([(s["code"], s["closed"]) for s in strays], [("ok", "tab"), ("ok", "tab")])
        tabs = [i for i, c in enumerate(ops.calls) if c in acted(ops, CHATS_TAB)]
        self.assertEqual(len(tabs), 2)
        self.assertLess(tabs[0], at(ops, ("relaunch",)))
        self.assertGreater(tabs[1], at(ops, ("relaunch",)))

    def test_a_clear_that_fails_before_the_quit_is_not_a_stop(self):
        ops = RelaunchWa(press_ignored=True, cancel_holds=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        cleared = [s for s in res["steps"] if s["step"] == "search_cleared"]
        self.assertEqual((cleared[0]["ok"], cleared[0]["code"]), (False, "search_not_cleared"))
        self.assertTrue(cleared[-1]["ok"])
        self.assertEqual(len(relaunches(ops)), 1)

    def test_a_failed_quit_after_a_failed_clear_stops_search_not_cleared(self):
        ops = RelaunchWa(press_ignored=True, cancel_holds=True, relaunch_code="quit_failed")
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "search_not_cleared"))
        ops = RelaunchWa(press_ignored=True, relaunch_code="quit_failed")
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "chat_not_open"))
        self.assertEqual(calls(ops, "set_text"), [])


class TestSwitchesTest(unittest.TestCase):
    def test_hard_recovery_turns_the_soft_reopens_off_for_the_run_only(self):
        ops = RelaunchWa(blind=True, on_screen=True)
        res = go(ops, job=dry(test=frozenset({"hard_recovery"})))
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        self.assertTrue(ops.recover_seen)
        self.assertEqual(set(ops.recover_seen), {False})
        self.assertIs(ops.recover, True)  # put back after the run
        ops = RelaunchWa(on_screen=True)
        go(ops)
        self.assertEqual(set(ops.recover_seen), {True})
        self.assertFalse(hasattr(ops, "recover"))

    def test_close_window_never_touches_a_mac_that_is_not_spare(self):
        for spare in (False, None, "yes"):
            with self.subTest(spare=spare):
                ops = RelaunchWa(spare=spare, on_screen=True)
                res = go(ops, job=dry(test=frozenset({"close_window", "hard_recovery"})))
                self.assertEqual(calls(ops, "close_window"), [])
                self.assertEqual(step(res, "close_window"),
                                 {"step": "close_window", "ok": False, "code": "not_spare"})
                self.assertIn("not_spare", sender.CLOSE_WINDOW_CODES)
                self.assertEqual(relaunches(ops), [])
                self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"))

    def test_close_window_closes_the_window_before_the_open_step(self):
        ops = RelaunchWa(on_screen=True)
        res = go(ops, job=dry(test=frozenset({"close_window"})))
        self.assertEqual(steps(res)[:4], ["app_running", "db_baseline", "close_window", "stray"])
        self.assertEqual(step(res, "close_window"),
                         {"step": "close_window", "ok": True, "code": "ok"})
        self.assertLess(at(ops, ("close_window",)), ops.calls.index("ax_snapshot"))
        ops = RelaunchWa(on_screen=True)
        res = go(ops)
        self.assertNotIn("close_window", steps(res))
        self.assertEqual(calls(ops, "close_window"), [])


class QuitTest(unittest.TestCase):
    """axnative.quit_whatsapp: the menu item by AX, the quit wait, then SIGTERM to WhatsApp's
    own pid only."""
    PID = 4242

    def setUp(self):
        self.t = [0.0]
        self.pressed, self.kills = [], []
        self.alive = True
        self.dies_on = None  # "press" or "term": what ends the process

    def press(self, codes):
        codes = list(codes)

        def fn(pid, menu, item):
            self.pressed.append((pid, menu, item))
            code = codes.pop(0)
            if code == "ok" and self.dies_on == "press":
                self.alive = False
            return code
        return fn

    def kill(self, pid, sig):
        if sig == 0:
            if not self.alive:
                raise ProcessLookupError
            return
        self.kills.append((pid, sig, self.t[0]))
        if self.dies_on == "term":
            self.alive = False

    def sleep(self, s):
        self.t[0] += s

    def quit(self, codes, items=lambda pid, menu: None, pid_of=None):
        return axnative.quit_whatsapp(self.PID, wait=15, press=self.press(codes), items=items,
                                      kill=self.kill, pid_of=pid_of or (lambda: self.PID),
                                      sleep=self.sleep, clock=lambda: self.t[0])

    def test_the_measured_title_quits(self):
        self.dies_on = "press"
        self.assertEqual(self.quit(["ok"]), "ok")
        self.assertEqual(self.pressed, [(self.PID, "WhatsApp", "Quit WhatsApp")])
        self.assertEqual((axnative.APP_MENU, axnative.QUIT_TITLE), ("WhatsApp", "Quit WhatsApp"))
        self.assertEqual(self.kills, [])

    def test_the_title_read_live_is_the_fallback(self):
        self.dies_on = "press"
        read = ["About WhatsApp", "Settings\u2026", "Quit\u00a0WhatsApp"]
        self.assertEqual(self.quit(["no_item", "ok"], items=lambda pid, menu: list(read)), "ok")
        self.assertEqual([p[2] for p in self.pressed], ["Quit WhatsApp", "Quit\u00a0WhatsApp"])

    def test_pick_quit_title(self):
        self.assertEqual(axnative.pick_quit_title(["Hide WhatsApp", "Quit WhatsApp"]),
                         "Quit WhatsApp")
        self.assertEqual(axnative.pick_quit_title(["Quit\u00a0WhatsApp"]), "Quit\u00a0WhatsApp")
        for titles in (None, [], ["Quit WhatsApp", "Quit and Keep Windows"], ["Quitter"],
                       ["Hide WhatsApp"], [None, 3]):
            with self.subTest(titles=titles):
                self.assertIsNone(axnative.pick_quit_title(titles))

    def test_quit_menu_fails_falls_to_sigterm(self):
        for codes in (["disabled"], ["no_item"], ["no_menu"], ["ok"], ["failed"]):
            with self.subTest(codes=codes):
                self.setUp()
                self.dies_on = "term"
                self.assertEqual(self.quit(codes), "sigterm")
                self.assertEqual(len(self.kills), 1)
                pid, sig, when = self.kills[0]
                self.assertEqual((pid, sig), (self.PID, signal.SIGTERM))
                self.assertGreaterEqual(when, 15)  # only after the quit wait

    def test_a_process_that_outlives_sigterm_is_quit_failed(self):
        self.assertEqual(self.quit(["ok"]), "quit_failed")
        self.assertEqual(len(self.kills), 1)
        self.assertGreaterEqual(self.t[0], 30)

    def test_sigterm_goes_only_to_whatsapps_own_pid(self):
        self.assertEqual(self.quit(["ok"], pid_of=lambda: 999), "quit_failed")
        self.assertEqual(self.kills, [])
        self.assertEqual(self.quit(["ok"], pid_of=lambda: None), "quit_failed")
        self.assertEqual(self.kills, [])

    def test_a_press_that_raises_still_waits_then_sigterm(self):
        self.dies_on = "term"

        def boom(pid, menu, item):
            raise OSError("planted")
        got = axnative.quit_whatsapp(self.PID, wait=15, press=boom, kill=self.kill,
                                     pid_of=lambda: self.PID, sleep=self.sleep,
                                     clock=lambda: self.t[0])
        self.assertEqual(got, "sigterm")


class RealOpsRelaunchTest(unittest.TestCase):
    """RealOps.relaunch with axnative and the snapshot patched: no process is touched."""

    def ops(self):
        ops = sender.RealOps(spare=True)
        self.t = [0.0]
        ops.clock = lambda: self.t[0]
        ops.sleep = lambda s: self.t.__setitem__(0, self.t[0] + s)
        self.db_ok = True

        def base():
            if not self.db_ok:
                raise OSError("planted")
            return 10
        ops.db_baseline = base
        return ops

    def run_relaunch(self, ops, snaps, quit="ok", opened=True, pid=4242):
        snaps = list(snaps)
        self.snap_kw = []

        def snapshot(**kw):
            self.snap_kw.append(kw)
            return snaps.pop(0) if len(snaps) > 1 else snaps[0]
        with mock.patch.object(axnative, "whatsapp_pid", return_value=pid), \
                mock.patch.object(axnative, "quit_whatsapp", return_value=quit) as q, \
                mock.patch.object(axnative, "reopen_front", return_value=opened) as o, \
                mock.patch.object(ax, "snapshot", snapshot):
            code = ops.relaunch()
        return code, q, o

    def test_spare_is_strictly_true(self):
        self.assertIs(sender.RealOps().spare, False)
        self.assertIs(sender.RealOps(spare=True).spare, True)
        for v in ("yes", 1, None):
            self.assertIs(sender.RealOps(spare=v).spare, False)

    def test_ok_once_a_window_reads_and_the_db_reads(self):
        ops = self.ops()
        good = ph.good_tree()
        code, q, o = self.run_relaunch(ops, [BLIND, BLIND, good])
        self.assertEqual(code, "ok")
        q.assert_called_once_with(4242, wait=sender.RELAUNCH_QUIT_WAIT)
        o.assert_called_once_with()
        self.assertEqual(self.snap_kw, [{"recover": False}] * 3)
        self.assertEqual((sender.RELAUNCH_QUIT_WAIT, sender.RELAUNCH_WINDOW_WAIT), (15, 30))

    def test_no_window_after_open_is_no_window(self):
        ops = self.ops()
        code, _, o = self.run_relaunch(ops, [BLIND])
        self.assertEqual(code, "no_window")
        self.assertGreaterEqual(self.t[0], sender.RELAUNCH_WINDOW_WAIT)
        self.assertLess(self.t[0], sender.RELAUNCH_WINDOW_WAIT + 5)
        ops = self.ops()
        self.db_ok = False  # a window, but the DB never reads
        self.assertEqual(self.run_relaunch(ops, [ph.good_tree()])[0], "no_window")

    def test_quit_failed_never_opens(self):
        code, _, o = self.run_relaunch(self.ops(), [ph.good_tree()], quit="quit_failed")
        self.assertEqual(code, "quit_failed")
        o.assert_not_called()

    def test_open_failed(self):
        code, _, o = self.run_relaunch(self.ops(), [ph.good_tree()], opened=False)
        self.assertEqual(code, "open_failed")

    def test_no_whatsapp_running_is_only_opened(self):
        code, q, o = self.run_relaunch(self.ops(), [ph.good_tree()], pid=None)
        self.assertEqual(code, "ok")
        q.assert_not_called()
        o.assert_called_once_with()

    def test_ax_snapshot_follows_the_recover_switch(self):
        ops = sender.RealOps()
        with mock.patch.object(ax, "snapshot", return_value={}) as snap:
            ops.ax_snapshot()
            ops.recover = False
            ops.ax_snapshot()
        self.assertEqual(snap.call_args_list, [mock.call(recover=True), mock.call(recover=False)])

    def test_close_window_reaches_axnative(self):
        ops = sender.RealOps()
        with mock.patch.object(axnative, "whatsapp_pid", return_value=4242), \
                mock.patch.object(axnative, "close_window", return_value="ok") as cw:
            self.assertEqual(ops.close_window(), "ok")
        cw.assert_called_once_with(4242)
        with mock.patch.object(axnative, "whatsapp_pid", return_value=4242), \
                mock.patch.object(axnative, "close_window", return_value="planted"):
            self.assertEqual(ops.close_window(), "failed")


class SnapshotNoRecoveryTest(unittest.TestCase):
    def test_recover_false_reads_once_and_marks_blind(self):
        from test_sender_ax import FakeNative, NOWIN
        n = FakeNative([NOWIN])
        waits = []
        s = ax.snapshot(native=n, sleep=waits.append, recover=False)
        self.assertIs(s["blind"], True)
        self.assertEqual(n.calls, ["snapshot"])
        self.assertEqual((waits, s["recovery"]), ([], []))


class AgentTest(ta.AgentCase):
    """The agent builds RealOps with spare from the config, and a relaunch by the sender itself
    (same WhatsApp version) is not a version change at the pre-press gate."""

    def test_main_passes_spare_from_the_config(self):
        for body, want in (('{"allow_jids": null, "spare": true}', True),
                           ('{"allow_jids": null}', False)):
            with self.subTest(body=body):
                tmp = tempfile.TemporaryDirectory()
                self.addCleanup(tmp.cleanup)
                home = Path(tmp.name)
                common.app_support(home).mkdir(parents=True)
                common.config_path(home).write_text(body)
                built = []
                with mock.patch.object(agent, "serve",
                                       lambda cfg, ops, **kw: built.append(ops)), \
                        self.assertLogs("lessons-sender", "INFO"):
                    self.assertEqual(agent.main(home=home, loops=0), 0)
                self.assertIs(built[0].spare, want)

    def ops(self, version_after=None):
        class Ops(RelaunchWa, ta.AgentOps):
            pass
        ops = Ops(blind=True, on_screen=True)
        ops.proc = dict(ph.WA_PROCESS)
        ops.wa_process = lambda: dict(ops.proc)
        inner = ops.relaunch

        def relaunch():
            ops.proc = {"pid": 5151, "start": ph.WA_PROCESS["start"] + 60}
            if version_after:
                ops.version = version_after
            return inner()
        ops.relaunch = relaunch
        return ops

    def test_a_relaunch_on_the_same_version_reaches_the_dry_stop(self):
        ops = self.ops()
        res = self.handle(self.put(dict(ph.job(), dry=True)), ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        self.assertEqual(len(relaunches(ops)), 1)
        self.assertEqual(step(res, "pre_press")["ok"], True)

    def test_a_relaunch_onto_another_version_stops_version_changed_at_once(self):
        ops = self.ops(version_after="100.0.0")
        res = self.handle(self.put(dict(ph.job(), dry=True)), ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "version_changed"))
        self.assertEqual([s["step"] for s in res["steps"]][-2:], ["relaunch", "restore_front"])
        self.assertEqual(len([s for s in res["steps"] if s["step"] == "open_chat"]), 1)
        self.assertEqual(calls(ops, "set_text"), [])

    def test_no_relaunch_when_the_job_could_not_finish_in_time(self):
        ops = self.ops()
        inner = ops.lookup_chat

        def lookup(jid):
            # the job is this old when its open step starts: plus RELAUNCH_NEEDS, over MAX_AGE
            self.clock[0] = ph.created_ts(ph.job()) + 300 - sender.RELAUNCH_NEEDS + 1
            return inner(jid)
        ops.lookup_chat = lookup
        res = self.handle(self.put(dict(ph.job(), dry=True)), ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "ax_blind"))
        self.assertEqual(relaunches(ops), [])
        self.assertEqual(step(res, "open_chat")["relaunch"], "too_late")
        self.assertEqual(sender.RELAUNCH_NEEDS, 2 * 15 + 30 + sender.OPEN_CEILING)

    def test_a_job_too_old_for_another_open_step_ends_stale_after_the_relaunch(self):
        ops = self.ops()
        inner = ops.relaunch

        def relaunch():
            # the relaunch took the job past the point where one more open step still fits
            self.clock[0] = ph.created_ts(ph.job()) + 300 - sender.STALE_AHEAD + 1
            return inner()
        ops.relaunch = relaunch
        res = self.handle(self.put(dict(ph.job(), dry=True)), ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "stale"))
        self.assertEqual(len(relaunches(ops)), 1)
        self.assertEqual([s["step"] for s in res["steps"]][-3:],
                         ["relaunch", "expiry", "restore_front"])
        self.assertEqual(len([s for s in res["steps"] if s["step"] == "open_chat"]), 1)
        self.assertEqual(calls(ops, "set_text"), [])

    def test_a_create_job_never_relaunches(self):
        """A create job on a spare Mac whose WhatsApp reads blind: it never reaches a send's
        open step (run_send, _open_chat) and never asks for the relaunch."""
        import test_agent_create as tc
        case = tc.CreateCase()
        case.setUp()
        self.addCleanup(case.tearDown)
        ops = self.ops()
        reached = []
        with mock.patch.object(sender, "run_send", lambda *a, **k: reached.append("run_send")), \
                mock.patch.object(sender, "_open_chat",
                                  lambda *a, **k: reached.append("_open_chat")):
            for dry_job in (True, None):
                with self.subTest(dry=dry_job):
                    res = case.handle(case.put(tc.create_body(dry=dry_job)), ops,
                                      tc.FakeMaker(out=tc.DRY_OK if dry_job else None))
                    self.assertIn(res["state"], ("made", "dry", "failed"))
                    (common.results_dir(case.home) / f"{tc.CID}.json").unlink()
        self.assertEqual(reached, [])
        self.assertEqual(relaunches(ops), [])

    def test_a_restart_nobody_asked_for_is_still_version_changed(self):
        ops = self.ops()
        ops.spare = False  # no relaunch by the sender: the process changes on its own
        ops.blind = False
        inner = ops.lookup_chat

        def lookup(jid):
            ops.proc = {"pid": 5151, "start": ph.WA_PROCESS["start"] + 60}
            return inner(jid)
        ops.lookup_chat = lookup
        res = self.handle(self.put(dict(ph.job(), dry=True)), ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "version_changed"))


if __name__ == "__main__":
    unittest.main()
