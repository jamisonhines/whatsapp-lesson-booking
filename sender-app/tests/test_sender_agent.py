"""The sender agent: one job file at a time from jobs/, one result in results/. Ported from the
probe's AgentTest (end to end, rejected, duplicate id, rate limits, status file), plus the S2
rules: the pressing marker, restart to `unknown`, allow_jids, the recipient from the DB, and no
text, names or numbers in logs, results or the status file."""
from __future__ import annotations

import json
import logging
import os
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

import helpers
import sender_helpers as ph
from sender import agent, common, fence, status, vguard
from test_sender_flow import (SEND_PATH, Wa, blind_tree, draft_box, keys, names, step, steps,
                              unreadable_box)

NOON = datetime(2026, 10, 23, 12, 0, tzinfo=helpers.TEST_TZ).timestamp()


class AgentOps(Wa):
    """Wa plus lookup_chat, the DB read the agent does before the flow."""

    def __init__(self, rcpt=None, chat_error=None, **kw):
        super().__init__(**kw)
        self.rcpt, self.chat_error = rcpt or ph.rcpt(), chat_error

    def lookup_chat(self, jid):
        self.calls.append(("lookup_chat", jid))
        if self.chat_error:
            raise self.chat_error
        return dict(self.rcpt)


class Rng:
    def __init__(self, value=0.0):
        self.value, self.asked = value, []

    def uniform(self, a, b):
        self.asked.append((a, b))
        return self.value


class AgentCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name) / "home"
        for d in (common.jobs_dir(self.home), common.results_dir(self.home)):
            d.mkdir(parents=True)
        self.cfg = {"allow_jids": None}
        self.clock = [NOON]
        self.slept = []
        self.rng = Rng()
        ph.prove_version(self.home)

    def tearDown(self):
        self._tmp.cleanup()

    def put(self, body=None, name=None):
        body = ph.job() if body is None else body
        p = common.jobs_dir(self.home) / (name or f"job-{body['send_id']}.json")
        p.write_text(json.dumps(body))
        return p

    def sleep(self, s):
        self.slept.append(s)
        self.clock[0] += s

    def handle(self, path, ops):
        return agent.handle(path, self.cfg, ops, home=self.home, now=lambda: self.clock[0],
                            sleep=self.sleep, rng=self.rng)

    def result(self, sid="41"):
        return json.loads((common.results_dir(self.home) / f"{sid}.json").read_text())

    def marker(self, sid="41"):
        return common.results_dir(self.home) / f"pressing-{sid}"

    def sends(self):
        return fence.load(common.state_path(self.home))


class EndToEndTest(AgentCase):
    def test_job_end_to_end(self):
        p = self.put()
        ops = AgentOps()
        res = self.handle(p, ops)
        self.assertEqual((res["state"], res["code"], res["pressed"], res["wa_pk"]),
                         ("sent", "ok", True, 77))
        self.assertEqual(self.result(), res)
        self.assertFalse(p.exists())
        self.assertFalse(self.marker().exists())
        self.assertEqual(ops.calls[0], ("lookup_chat", ph.JID))
        self.assertEqual(os.stat(common.results_dir(self.home) / "41.json").st_mode & 0o777, 0o600)

    def test_rejected_job_is_removed_and_reported(self):
        p = self.put(dict(ph.job(), header_name="x"))
        ops = AgentOps()
        res = self.handle(p, ops)
        self.assertEqual((res["state"], res["code"], res["job_error"], res["pressed"]),
                         ("failed", "bad_job", "unknown_keys", False))
        self.assertEqual(self.result()["job_error"], "unknown_keys")
        self.assertFalse(p.exists())
        self.assertEqual(ops.calls, [])

    def test_bad_name_goes_to_last_rejected(self):
        p = self.put(name="job-a b.json")
        res = self.handle(p, AgentOps())
        self.assertEqual(res["job_error"], "bad_name")
        last = json.loads((common.results_dir(self.home) / "last-rejected.json").read_text())
        self.assertEqual(last["job_error"], "bad_name")
        self.assertFalse(p.exists())

    def test_a_job_whose_result_exists_is_ignored(self):
        self.handle(self.put(), AgentOps())
        before = self.result()
        p = self.put(ph.job(text="a second text"))
        ops = AgentOps()
        self.assertIsNone(self.handle(p, ops))
        self.assertEqual(ops.calls, [])
        self.assertEqual(self.result(), before)
        self.assertFalse(p.exists())

    def test_a_rejected_job_never_overwrites_a_result(self):
        self.handle(self.put(), AgentOps())
        before = self.result()
        self.handle(self.put(dict(ph.job(), extra=1)), AgentOps())
        self.assertEqual(self.result(), before)


class PressingMarkerTest(AgentCase):
    def test_marker_is_written_before_the_press_and_removed_after_the_result(self):
        seen = {}
        test = self

        class Look(AgentOps):
            def press_button(self, path, label):
                seen["marker"] = test.marker().exists()
                seen["result"] = (common.results_dir(test.home) / "41.json").exists()
                seen["sends"] = len(test.sends())
                return super().press_button(path, label)
        self.handle(self.put(), Look())
        self.assertEqual(seen, {"marker": True, "result": False, "sends": 1})
        self.assertFalse(self.marker().exists())
        self.assertEqual(self.result()["state"], "sent")

    def test_marker_holds_the_id_and_a_time_only(self):
        held = {}
        test = self

        class Look(AgentOps):
            def press_button(self, path, label):
                held.update(json.loads(test.marker().read_text()))
                return super().press_button(path, label)
        self.handle(self.put(), Look())
        self.assertEqual(set(held), {"send_id", "at"})
        self.assertEqual(held["send_id"], "41")

    def test_a_crash_after_the_marker_becomes_unknown_on_restart_and_is_never_pressed_again(self):
        class Crash(AgentOps):
            def press_button(self, path, label):
                super().press_button(path, label)
                raise KeyboardInterrupt  # the process dies right after the press
        p = self.put()
        with self.assertRaises(KeyboardInterrupt):
            self.handle(p, Crash())
        self.assertTrue(self.marker().exists())
        self.assertFalse((common.results_dir(self.home) / "41.json").exists())
        # launchd starts a fresh process: recovery first, then the same job again.
        self.assertEqual(agent.recover(self.home), ["41"])
        res = self.result()
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("unknown", "restart_after_press", True))
        self.assertFalse(self.marker().exists())
        p = self.put()
        ops = AgentOps()
        self.assertIsNone(self.handle(p, ops))
        self.assertEqual(keys(ops), [])
        self.assertEqual(self.result()["code"], "restart_after_press")

    def test_a_marker_without_a_result_is_never_pressed_even_without_a_restart(self):
        self.marker().write_text("{}")
        ops = AgentOps()
        res = self.handle(self.put(), ops)
        self.assertEqual((res["state"], res["code"]), ("unknown", "restart_after_press"))
        self.assertEqual(ops.calls, [])
        self.assertFalse(self.marker().exists())

    def test_recover_leaves_a_finished_result_alone(self):
        self.handle(self.put(), AgentOps())
        before = self.result()
        self.marker().write_text("{}")
        self.assertEqual(agent.recover(self.home), [])
        self.assertEqual(self.result(), before)
        self.assertFalse(self.marker().exists())

    def test_recover_ignores_other_files(self):
        (common.results_dir(self.home) / "pressing-a b").write_text("x")
        (common.results_dir(self.home) / "notes").write_text("x")
        self.assertEqual(agent.recover(self.home), [])

    def test_no_marker_no_press(self):
        class NoMarker(AgentOps):
            pass
        real = common.write_json_atomic

        def refuse(path, data, mode=0o600, **kw):
            if Path(path).name.startswith("pressing-"):
                raise OSError("disk full")
            return real(path, data, mode, **kw)
        common.write_json_atomic = refuse
        try:
            ops = NoMarker()
            with self.assertLogs("lessons-sender", "ERROR") as logs:
                res = self.handle(self.put(), ops)
        finally:
            common.write_json_atomic = real
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "marker_failed", False))
        self.assertEqual(keys(ops), [])
        self.assertEqual(ops.value, "")
        self.assertEqual(logs.output, ["ERROR:lessons-sender:job 41: pre-press write failed: OSError"])

    def test_marker_file_is_named_pressing_and_the_id(self):
        seen = []
        test = self

        class Look(AgentOps):
            def press_button(self, path, label):
                seen.extend(sorted(os.listdir(common.results_dir(test.home))))
                return super().press_button(path, label)
        self.handle(self.put(), Look())
        self.assertEqual(seen, ["pressing-41"])

    def test_a_failed_result_write_keeps_the_marker(self):
        real = common.write_json_atomic

        def refuse(path, data, mode=0o600, **kw):
            if Path(path).name == "41.json":
                raise OSError("disk full")
            return real(path, data, mode, **kw)
        common.write_json_atomic = refuse
        try:
            with self.assertRaises(OSError):
                self.handle(self.put(), AgentOps())
        finally:
            common.write_json_atomic = real
        self.assertTrue(self.marker().exists())
        self.assertEqual(agent.recover(self.home), ["41"])
        self.assertEqual(self.result()["state"], "unknown")

    def test_a_failure_before_the_press_leaves_no_marker(self):
        res = self.handle(self.put(), AgentOps(value="a draft"))
        self.assertEqual(res["code"], "box_not_empty")
        self.assertFalse(self.marker().exists())
        self.assertEqual(self.sends(), [])


class IdentifierPinTest(AgentCase):
    def test_folders_and_files_by_name(self):
        base = self.home / "Library/Application Support/lessons-sender"
        self.assertEqual(
            [common.app_support(self.home), common.jobs_dir(self.home),
             common.results_dir(self.home), common.config_path(self.home),
             common.state_path(self.home), common.status_path(self.home)],
            [base, base / "jobs", base / "results", base / "config.json", base / "state.json",
             base / "status.json"])
        self.assertEqual(common.wa_db_path(self.home), self.home / "Library/Group Containers/"
                         "group.net.whatsapp.WhatsApp.shared/ChatStorage.sqlite")

    def test_result_is_named_by_the_send_id(self):
        self.handle(self.put(ph.job(send_id="a-7")), AgentOps())
        self.assertEqual(sorted(os.listdir(common.results_dir(self.home))), ["a-7.json"])

    def test_send_button_identifier_and_day_zone(self):
        from sender import ax
        self.assertEqual(ax.SEND_ID, "ChatBar_SendButton")
        # The day cap counts the Mac's own days: NOON (08:00 UTC) is the 23rd in the tests'
        # zone and still the 22nd on a Mac set to UTC-12.
        self.assertEqual(common.local_day(NOON).isoformat(), "2026-10-23")
        with helpers.local_zone("<-12>12"):
            self.assertEqual(common.local_day(NOON).isoformat(), "2026-10-22")


class AllowJidsTest(AgentCase):
    def test_no_allowlist_sends(self):
        self.assertEqual(self.handle(self.put(), AgentOps())["state"], "sent")

    def test_listed_jid_sends(self):
        self.cfg = {"allow_jids": ["15550001111@s.whatsapp.net", ph.JID]}
        self.assertEqual(self.handle(self.put(), AgentOps())["state"], "sent")

    def test_unlisted_jid_is_refused_before_anything_happens(self):
        for i, allow in enumerate((["15550001111@s.whatsapp.net"], [])):
            with self.subTest(allow=allow):
                self.cfg = {"allow_jids": allow}
                ops = AgentOps()
                res = self.handle(self.put(ph.job(send_id=f"a{i}")), ops)
                self.assertEqual((res["state"], res["code"], res["pressed"]),
                                 ("failed", "not_allowed", False))
                self.assertEqual(ops.calls, [])
                self.assertEqual(self.sends(), [])

    def test_config_shape(self):
        self.assertEqual(common.validate_config({"allow_jids": None}), {"allow_jids": None})
        self.assertEqual(common.validate_config({"allow_jids": [ph.JID]}), {"allow_jids": [ph.JID]})
        for bad in ({}, {"allow_jids": ph.JID}, {"allow_jids": ["120363@g.us"]},
                    {"allow_jids": None, "extra": 1}, []):
            with self.assertRaises(common.ConfigError):
                common.validate_config(bad)


class RecipientFromDbTest(AgentCase):
    def test_unknown_chat_is_refused_before_any_ax(self):
        ops = AgentOps(chat_error=status.ChatError("chat_not_found"))
        res = self.handle(self.put(), ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "chat_not_found"))
        self.assertEqual(names(ops), ["lookup_chat"])

    def test_db_failure_in_the_lookup_is_refused(self):
        ops = AgentOps(chat_error=OSError("x"))
        res = self.handle(self.put(), ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "db_unreadable"))
        self.assertEqual(names(ops), ["lookup_chat"])

    def test_header_is_the_dbs_not_anything_in_the_job(self):
        # The DB knows the chat by another name: the flow looks for that name, so the open
        # chat showing ph.HEADER does not count and nothing is typed.
        ops = AgentOps(rcpt=ph.rcpt(header="Name In The DB"))
        res = self.handle(self.put(ph.job(text="Nika Client")), ops)
        self.assertEqual(res["code"], "chat_not_open")
        self.assertNotIn("set_text", names(ops))

    def test_real_lookup_reads_the_fixture_db(self):
        ph.make_db(self.home, [], chats={1: (ph.JID, "  Nika Client "), 2: ("15550001111@s.whatsapp.net", "B")})
        from sender import sender as snd
        ops = snd.RealOps(self.home)
        self.assertEqual(ops.lookup_chat(ph.JID), ph.rcpt())
        with self.assertRaises(status.ChatError):
            ops.lookup_chat("15550002222@s.whatsapp.net")


class FenceInAgentTest(AgentCase):
    def seed(self, times):
        fence.record(common.state_path(self.home), times[:-1], times[-1])

    def test_day_cap_refuses_before_anything_happens(self):
        self.seed([NOON - 11 * 3600 + i * 900 for i in range(40)])
        ops = AgentOps()
        res = self.handle(self.put(), ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "rate_day", False))
        self.assertEqual(ops.calls, [])
        self.assertEqual(len(self.sends()), 40)

    def test_hour_cap_refuses(self):
        self.seed([NOON - 3500 + i * 150 for i in range(20)])
        ops = AgentOps()
        res = self.handle(self.put(), ops)
        self.assertEqual(res["code"], "rate_hour")
        self.assertEqual(ops.calls, [])

    def test_39_today_and_19_this_hour_still_send(self):
        self.seed([NOON - 11 * 3600 + i * 600 for i in range(20)]
                  + [NOON - 3500 + i * 150 for i in range(19)])
        self.assertEqual(self.handle(self.put(), AgentOps())["state"], "sent")
        self.assertEqual(len(self.sends()), 40)

    def test_gap_waits_20_seconds_plus_the_random_part_before_anything_happens(self):
        self.seed([NOON - 5])
        self.rng = Rng(7.5)
        seen = []
        test = self

        class Look(AgentOps):
            def lookup_chat(self, jid):
                seen.append(list(test.slept))
                return super().lookup_chat(jid)
        res = self.handle(self.put(), Look())
        self.assertEqual(res["state"], "sent")
        self.assertEqual(seen, [[22.5]])
        self.assertEqual(self.rng.asked, [(0, 10)])
        self.assertEqual(self.sends()[-1], NOON + 22.5)

    def test_no_wait_after_a_long_pause(self):
        self.seed([NOON - 31])
        self.rng = Rng(10)
        self.handle(self.put(), AgentOps())
        self.assertEqual(self.slept, [])

    def test_unreadable_state_refuses(self):
        common.state_path(self.home).write_text("{not json")
        ops = AgentOps()
        res = self.handle(self.put(), ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "rate_state_unreadable"))
        self.assertEqual(ops.calls, [])

    def test_a_press_counts_even_when_its_outcome_is_unknown(self):
        self.handle(self.put(), AgentOps(press="press_failed"))
        self.assertEqual(self.result()["state"], "unknown")
        self.assertEqual(len(self.sends()), 1)

    def test_runs_stopped_before_the_press_do_not_count(self):
        for i, kw in enumerate((dict(value="draft"), dict(wake_registers=False), dict(running=False))):
            self.handle(self.put(ph.job(send_id=f"s{i}")), AgentOps(**kw))
        self.assertEqual(self.sends(), [])

    def test_second_job_right_after_a_send_waits_out_the_gap(self):
        self.handle(self.put(ph.job(send_id="a")), AgentOps())
        self.clock[0] += 3
        self.rng = Rng(4)
        self.handle(self.put(ph.job(send_id="b")), AgentOps())
        self.assertEqual(self.slept, [21])
        a, b = self.sends()
        self.assertGreaterEqual(b - a, fence.MIN_GAP + 4)


class FakeNative:
    def __init__(self, trusted=True):
        self.value = trusted

    def trusted(self):
        return self.value


def snap_fn(running=True):
    return lambda home: status.snapshot(home, running=lambda: running, console=lambda: False)


class StatusFileTest(AgentCase):
    def test_status_file(self):
        ph.make_db(self.home, [(1, 1, 0, int(NOON) - 10, "secret words")])
        snap = agent.write_status(self.home, started="2026-10-23T12:00:00+04:00",
                                  native=FakeNative(True), snap=snap_fn(),
                                  last={"send_id": "41", "state": "sent", "code": "ok",
                                        "finished": "x"})
        on_disk = json.loads(common.status_path(self.home).read_text())
        self.assertEqual(on_disk, snap)
        for k in ("updated", "app_running", "db_found", "db_readable", "ax_trusted", "runner",
                  "agent_started", "last_send"):
            self.assertIn(k, on_disk)
        self.assertEqual((on_disk["app_running"], on_disk["db_readable"], on_disk["ax_trusted"],
                          on_disk["runner"]), (True, True, True, "python"))
        self.assertEqual(on_disk["last_send"], {"send_id": "41", "state": "sent", "code": "ok",
                                                "finished": "x"})
        self.assertNotIn("secret words", json.dumps(on_disk))

    def test_last_send_keeps_only_id_state_code_and_time(self):
        snap = agent.write_status(self.home, native=FakeNative(), snap=snap_fn(),
                                  last=dict(ph.job(), state="sent", code="ok", finished="t",
                                            steps=[{"x": 1}]))
        self.assertEqual(set(snap["last_send"]), {"send_id", "state", "code", "finished"})


class AgentIdentityTest(unittest.TestCase):
    def test_runner(self):
        self.assertEqual(agent.runner("/Applications/Lessons Sender.app/Contents/MacOS/lessons-sender"),
                         "app")
        self.assertEqual(agent.runner("/Library/Developer/CommandLineTools/usr/bin/python3"), "python")

    def test_restart_when_grant_appears_or_db_stays_unreadable(self):
        blind = {"db_found": True, "db_readable": False, "ax_trusted": False}
        self.assertEqual(agent.should_restart({**blind, "ax_trusted": True}, False, 10), "ax_granted")
        self.assertIsNone(agent.should_restart(blind, False, agent.BLIND_RESTART - 1))
        self.assertEqual(agent.should_restart(blind, False, agent.BLIND_RESTART), "db_unreadable")
        healthy = {"db_found": True, "db_readable": True, "ax_trusted": True}
        self.assertIsNone(agent.should_restart(healthy, True, 10 ** 6))


class ServeTest(AgentCase):
    def serve(self, ops, loops, **kw):
        return agent.serve(self.cfg, ops, home=self.home, native=FakeNative(), snap=snap_fn(),
                           now=lambda: self.clock[0], sleep=self.sleep, rng=self.rng,
                           loops=loops, **kw)

    def test_recovers_then_handles_one_job_per_loop_and_writes_status(self):
        (common.results_dir(self.home) / "pressing-7").write_text("{}")
        self.put(ph.job(send_id="a"))
        self.clock[0] += 1
        self.put(ph.job(send_id="b"))
        os.utime(common.jobs_dir(self.home) / "job-a.json", (NOON - 10, NOON - 10))
        os.utime(common.jobs_dir(self.home) / "job-b.json", (NOON - 5, NOON - 5))
        self.serve(AgentOps(), loops=1)
        self.assertEqual(self.result("7")["code"], "restart_after_press")
        self.assertEqual(self.result("a")["state"], "sent")
        self.assertFalse((common.results_dir(self.home) / "b.json").exists())
        st = json.loads(common.status_path(self.home).read_text())
        self.assertEqual(st["last_send"]["send_id"], "a")

    def test_restart_reason_ends_the_loop(self):
        class Untrusted(FakeNative):
            def __init__(self):
                self.n = 0

            def trusted(self):
                self.n += 1
                return self.n > 1
        native = Untrusted()
        out = agent.serve(self.cfg, AgentOps(), home=self.home, native=native, snap=snap_fn(),
                          now=lambda: self.clock[0], sleep=self.sleep, rng=self.rng, loops=20,
                          was_trusted=False)
        self.assertEqual(out, "ax_granted")


class SendLiveAfterClear(AgentOps):
    """The clear's wake does not reach WhatsApp's own draft: the box reads empty and Send stays
    live behind it, so the clear's read-back says clear_send_live. Every earlier wake (the fill's)
    registers as usual; only the wake that writes "" is left unregistered."""

    def wake(self, path, text):
        if text != "":
            return super().wake(path, text)
        self.calls.append(("wake", tuple(path), text))
        self.wakes.append(text)
        return "ok", "focused"


class UnreadableAfterClear(AgentOps):
    """The clear itself runs clean; the snapshot after its wake (the read-back) shows a box AX
    says nothing about (no value, no count): clear_unverified. Only the look after the clear's
    wake is changed."""

    def __init__(self, **kw):
        super().__init__(**kw)
        self.cleared = False

    def wake(self, path, text):
        out = super().wake(path, text)
        self.cleared = self.cleared or text == ""
        return out

    def ax_snapshot(self):
        snap = super().ax_snapshot()
        return unreadable_box(snap) if self.cleared else snap


class DraftAfterClear(UnreadableAfterClear):
    """The clear itself runs clean; the snapshot after its wake shows the compose box holding
    visible text the clear did not write: clear_box_not_empty. Only the look after the clear's
    wake is changed (the box reads a draft, nothing else; the model is empty, so no Send)."""

    def ax_snapshot(self):
        snap = Wa.ax_snapshot(self)
        return draft_box(snap) if self.cleared else snap


class WakeFailsAtClear(AgentOps):
    """The clear's write empties the box and the wake that writes "" is refused with `code`
    (default box_not_focused): the clear's step reads wake_<code>. Every earlier wake (the
    fill's) registers as usual."""

    def __init__(self, code="box_not_focused", **kw):
        super().__init__(**kw)
        self.code = code

    def wake(self, path, text):
        if text != "":
            return super().wake(path, text)
        self.calls.append(("wake", tuple(path), text))
        return self.code, None


class SetFailsAtClear(AgentOps):
    """The clear's own AX write fails (set_failed, a real SET_CODE): the box still holds the
    draft and the clear step reads set_failed. Every earlier write (the fill's) lands as usual."""

    def set_text(self, path, text, before, how):
        if text != "":
            return super().set_text(path, text, before, how)
        self.calls.append(("set_text", tuple(path), text, how))
        return "set_failed"


class BlindAtClear(AgentOps):
    """The clear's first look is blind (ax_blind). A clean dry run takes eight snapshots at the
    agent and the seventh is the clear's first (the eighth its read-back), so snapshot BLIND_AT
    (1-based, counted from the fake's first) is the one that is blind; the pin asserts the clear
    is the only step that met it, so a drifted count fails loudly, never silently."""

    # 7, was 6: already_open with WhatsApp behind now raises it and takes one fresh look first
    # (ruling B of D-2026-11-10-06, D-2026-11-10-07 clause 2)
    BLIND_AT = 7

    def __init__(self, **kw):
        super().__init__(**kw)
        self.snaps = 0

    def ax_snapshot(self):
        self.snaps += 1
        snap = super().ax_snapshot()
        return blind_tree(snap) if self.snaps == self.BLIND_AT else snap


class DryProofNeedsAVerifiedClearTest(AgentCase):
    """Reviewer verdict 2026-11-04-v1-review-clear-check, Minor m-3: the agent records a dry
    proof (agent._send) only when every step is ok, the clear included. The three runs below are
    the same dry job on a version with no proof on record and differ only in how the clear's
    read-back reads: Send still showing, unreadable, clean (the control). Each docstring names
    the mutation that must turn it red (all in agent._send)."""

    UNPROVEN = "99.0.2"

    def dry(self, ops, sid="41"):
        self.assertNotEqual(self.UNPROVEN, ph.WA_VERSION, "setUp proved the other version only")
        ops.version = self.UNPROVEN
        res = self.handle(self.put(dict(ph.job(send_id=sid), dry=True)), ops)
        return res, step(res, "clear")

    def proven_versions(self):
        """The versions in the fake HOME's state file, read from the file itself."""
        raw = json.loads(common.state_path(self.home).read_text())
        return [e["version"] for e in raw["proven"]]

    def fresh_home(self):
        """A new fake HOME with its own state file (ph.WA_VERSION proven, nothing else) and the
        clock back at its start, so a proof one subtest records cannot turn another red."""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name) / "home"
        for d in (common.jobs_dir(self.home), common.results_dir(self.home)):
            d.mkdir(parents=True)
        self.clock[0] = NOON
        ph.prove_version(self.home)

    def assert_run_unchanged(self, res, ops, sid="41"):
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("dry", "dry_stop", False))
        # round 3: the restore_front step is appended after the run's own last step
        self.assertEqual(steps(res)[-2:], ["dry_stop", "restore_front"])
        self.assertEqual(keys(ops), [], "Send never pressed")
        self.assertFalse(self.marker(sid).exists())
        self.assertEqual(self.sends(), [], "a dry run never counts toward the fence")
        self.assertEqual(self.result(sid), res)

    def assert_other_steps_ok(self, res):
        """Every step but the clear is ok, so the clear is the one reason a proof could be
        refused (GL-009 item 1: the version step included)."""
        other = [s for s in res["steps"] if s["step"] != "clear"]
        self.assertTrue(other)
        self.assertEqual([s["step"] for s in other if s.get("ok") is not True], [], res["steps"])
        self.assertEqual(res["steps"][0], {"step": "version", "ok": True, "code": "ok",
                                           "version": self.UNPROVEN, "proven": False})

    def test_dry_proof_refused_when_the_clear_reads_send_live(self):
        """Mutations that must turn it red: the `clear` step skipped in the all(...) of
        agent._send (st.get("ok") is True for st in steps if st.get("step") != "clear"); the
        all(...) removed; the proof recorded on any dry_stop."""
        ops = SendLiveAfterClear()
        res, clear = self.dry(ops)
        self.assert_run_unchanged(res, ops)
        self.assert_other_steps_ok(res)
        self.assertEqual(clear, {"step": "clear", "ok": False, "code": "clear_send_live",
                                 "send_button": True})
        self.assertEqual(ops.value, "", "the box itself reads empty")
        self.assertEqual(ops.model, ph.TEXT, "WhatsApp's own draft still holds the text")
        self.assertNotIn(self.UNPROVEN, self.proven_versions())
        self.assertFalse(vguard.is_proven(common.state_path(self.home), self.UNPROVEN))
        self.assertEqual(self.proven_versions(), [ph.WA_VERSION], "the state file is as it was")

    def test_dry_proof_refused_when_the_clear_is_unverified(self):
        """Mutations that must turn it red: as for the send-live pin (the clear step skipped in
        the all(...), the all(...) removed, the proof recorded on any dry_stop)."""
        ops = UnreadableAfterClear()
        res, clear = self.dry(ops)
        self.assert_run_unchanged(res, ops)
        self.assert_other_steps_ok(res)
        self.assertEqual(clear, {"step": "clear", "ok": False, "code": "clear_unverified",
                                 "send_button": False})
        self.assertEqual(ops.value, "", "the clear itself ran")
        self.assertNotIn(self.UNPROVEN, self.proven_versions())
        self.assertFalse(vguard.is_proven(common.state_path(self.home), self.UNPROVEN))
        self.assertEqual(self.proven_versions(), [ph.WA_VERSION], "the state file is as it was")

    def test_dry_proof_recorded_when_the_clear_reads_back_clean(self):
        """The control: the same dry run with a clean read-back is proven, so the two pins above
        differ from it only in the read-back and can go red (GL-009 item 5). Mutation that must
        turn it red: the proof never recorded (the `vguard.prove` call removed)."""
        ops = AgentOps()
        res, clear = self.dry(ops)
        self.assert_run_unchanged(res, ops)
        self.assert_other_steps_ok(res)
        self.assertEqual(clear, {"step": "clear", "ok": True, "code": "ok",
                                 "send_button": False})
        self.assertEqual(self.proven_versions(), [ph.WA_VERSION, self.UNPROVEN])
        self.assertTrue(vguard.is_proven(common.state_path(self.home), self.UNPROVEN))
        entry = json.loads(common.state_path(self.home).read_text())["proven"][-1]
        self.assertEqual(entry["send_id"], "41", "the proving dry run's id")

    def trial_dry(self, ops, sid="41"):
        ops.version = self.UNPROVEN
        return self.handle(self.put(dict(ph.job(send_id=sid), dry=True, trial=True)), ops)

    def test_trial_dry_stop_never_proves_version(self):
        """A repair's trial: the clean dry run of the control below, marked trial, proves
        nothing; the same job without the mark, on the same state file, then proves."""
        ops = AgentOps()
        with self.assertLogs(level="INFO") as logs:
            res = self.trial_dry(ops)
        self.assert_run_unchanged(res, ops)
        self.assert_other_steps_ok(res)
        self.assertIs(step(res, "clear")["ok"], True)
        self.assertIn("job 41: trial, version not proven", "\n".join(logs.output))
        self.assertEqual(self.proven_versions(), [ph.WA_VERSION], "the state file is as it was")
        self.assertFalse(vguard.is_proven(common.state_path(self.home), self.UNPROVEN))
        self.dry(AgentOps(), "42")
        self.assertTrue(vguard.is_proven(common.state_path(self.home), self.UNPROVEN))

    def test_trial_runs_every_dry_step(self):
        trial = self.trial_dry(AgentOps())
        self.fresh_home()
        plain, _ = self.dry(AgentOps())
        self.assertEqual(steps(trial), steps(plain))

    def test_dry_proof_refused_on_any_failed_step(self):
        """Review of the m-3 proof round (survivors B3, B9, B10), pins 3 proof round (S1, S2): the
        agent records a dry proof only when EVERY step is ok, so a clear that fails for any code
        proves nothing, not only the two codes pinned above. One subtest per remaining failed-clear
        mode, each the control's dry job on the unproven version differing from it only in how the
        clear fails, and each on its own fake HOME and state file (fresh_home), so a proof recorded
        under a mutation turns only its own subtest red. Mutations that must turn the matching
        subtest red (all in agent._send): the all(...) skipping the clear step only for that code,
        i.e. st.get("ok") is True or st.get("code") == X, with X clear_box_not_empty (B3), the
        wake_ prefix (B9) or wake_keys_failed alone (S2, a wake code other than the first),
        ax_blind (B10) or set_failed (S1, the clear's own AX write failing)."""
        modes = (
            ("box not empty", DraftAfterClear(),
             {"step": "clear", "ok": False, "code": "clear_box_not_empty", "send_button": False},
             ""),
            ("wake failed", WakeFailsAtClear(),
             {"step": "clear", "ok": False, "code": "wake_box_not_focused"}, ""),
            ("wake failed, keys", WakeFailsAtClear(code="keys_failed"),
             {"step": "clear", "ok": False, "code": "wake_keys_failed"}, ""),
            ("blind tree", BlindAtClear(),
             {"step": "clear", "ok": False, "code": "ax_blind"}, ph.TEXT),
            ("clear write failed", SetFailsAtClear(),
             {"step": "clear", "ok": False, "code": "set_failed"}, ph.TEXT),
        )
        homes = []
        for i, (name, ops, expected, box_value) in enumerate(modes):
            with self.subTest(name):
                sid = f"b{i}"
                self.fresh_home()
                homes.append(self.home)
                self.assertEqual(self.proven_versions(), [ph.WA_VERSION],
                                 "this subtest starts from a state no other subtest wrote to")
                res, clear = self.dry(ops, sid)
                self.assert_run_unchanged(res, ops, sid)
                self.assert_other_steps_ok(res)
                self.assertEqual(clear, expected)
                self.assertEqual(ops.value, box_value)
                self.assertNotIn(self.UNPROVEN, self.proven_versions())
                self.assertFalse(vguard.is_proven(common.state_path(self.home), self.UNPROVEN))
                self.assertEqual(self.proven_versions(), [ph.WA_VERSION],
                                 "the state file is as it was")
        self.assertEqual(len(set(homes)), len(modes), "one fake HOME per subtest, none shared")


class MainTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_missing_or_bad_config_stops_with_2(self):
        with self.assertLogs("lessons-sender", "ERROR"):
            self.assertEqual(agent.main(home=self.home, loops=0), 2)
        common.app_support(self.home).mkdir(parents=True, exist_ok=True)
        common.config_path(self.home).write_text('{"allow_jids": "everyone"}')
        with self.assertLogs("lessons-sender", "ERROR"):
            self.assertEqual(agent.main(home=self.home, loops=0), 2)

    def test_folders_are_made_private_and_a_linked_folder_is_refused(self):
        common.app_support(self.home).mkdir(parents=True)
        common.config_path(self.home).write_text('{"allow_jids": null}')
        self.assertEqual(agent.main(home=self.home, loops=0, native=FakeNative(),
                                    snap=snap_fn()), 0)
        for d in (common.app_support(self.home), common.jobs_dir(self.home),
                  common.results_dir(self.home)):
            self.assertEqual(os.stat(d).st_mode & 0o777, 0o700, d)
        os.rmdir(common.jobs_dir(self.home))
        other = self.home / "elsewhere"
        other.mkdir()
        common.jobs_dir(self.home).symlink_to(other)
        with self.assertLogs("lessons-sender", "ERROR"):
            self.assertEqual(agent.main(home=self.home, loops=0), 2)


class NoTextAnywhereTest(AgentCase):
    SECRETS = (ph.TEXT, "Gamarjoba", ph.HEADER, ph.DIGITS, ph.JID, "Other Chat", "my own draft",
               "999 555")

    def test_logs_results_status_and_state_hold_no_text_names_or_numbers(self):
        cases = [AgentOps(), AgentOps(value="my own draft"), AgentOps(press="press_failed"),
                 AgentOps(wake_registers=False), AgentOps(open=False, url_opens=False),
                 AgentOps(chat_error=status.ChatError("chat_not_found"))]
        with self.assertLogs("lessons-sender", "DEBUG") as logs:
            for i, ops in enumerate(cases):
                self.clock[0] += 120
                self.handle(self.put(ph.job(send_id=f"j{i}")), ops)
            self.handle(self.put(dict(ph.job(send_id="bad"), extra=ph.HEADER)), AgentOps())
            self.handle(self.put(ph.job(send_id="long", text=ph.TEXT * 200)), AgentOps())
            (common.results_dir(self.home) / "pressing-z").write_text("{}")
            agent.recover(self.home)
            agent.write_status(self.home, native=FakeNative(), snap=snap_fn(),
                               last=self.result("j0"))
        blobs = ["\n".join(logs.output)]
        for p in common.app_support(self.home).rglob("*"):
            if p.is_file():
                blobs.append(p.read_text())
        self.assertGreater(len(blobs), 8)
        for b in blobs:
            for secret in self.SECRETS:
                self.assertNotIn(secret, b)


if __name__ == "__main__":
    unittest.main()
