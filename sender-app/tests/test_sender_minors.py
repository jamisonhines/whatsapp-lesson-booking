"""Reviewer minors on v1-send-s2 fixed in S2-fix: m1 (a header mismatch leaves the typed text
behind), m3 (64 KB job cap unpinned), m4 (open_row's row re-check untested), m5 (app_running's
uid scope unpinned), m6 (query_only unpinned), m9 (an exception before the marker leaves no
result). m2 and m7 are in test_sender_single_press, m8 in test_sender_expiry."""
from __future__ import annotations

import json
import sqlite3
import subprocess
import unittest
from pathlib import Path

import sender_helpers as ph
from sender import agent, ax, common, job, status
from test_sender_agent import AgentCase, AgentOps
from test_sender_flow import Wa, keys, names, run, step


class HeaderMismatchClearTest(unittest.TestCase):
    """m1: once the header no longer matches, chat_view fails with the same rule, so the old
    clear found nothing and the text stayed in that chat's draft."""

    def wrong_header(self):
        class WrongHeader(Wa):
            def ax_snapshot(self):
                t = super().ax_snapshot()
                if names(self).count("ax_snapshot") >= 4:
                    t["elements"][3] = dict(t["elements"][3], value="Wrong Person")
                return t
        return WrongHeader()

    def test_the_typed_text_is_cleared_after_a_header_mismatch(self):
        ops = self.wrong_header()
        res = run(ops)
        self.assertEqual(res["code"], "header_mismatch")
        self.assertEqual(keys(ops), [])
        # the fallback path empties the box, but the read-back has no chat view to locate Send
        # in, so the step is unverified (review I-2), never ok
        self.assertEqual((step(res, "clear")["ok"], step(res, "clear")["code"]),
                         (False, "clear_unverified"))
        self.assertEqual((ops.value, ops.model), ("", ""))

    def test_a_box_holding_someone_elses_text_is_never_cleared(self):
        class Other(Wa):
            def ax_snapshot(self):
                t = super().ax_snapshot()
                if names(self).count("ax_snapshot") >= 4:
                    t["elements"][3] = dict(t["elements"][3], value="Wrong Person")
                    t["elements"][4] = dict(t["elements"][4], value="their own draft")
                return t
        ops = Other()
        res = run(ops)
        self.assertEqual(step(res, "clear")["code"], "nothing_to_clear")
        self.assertNotIn(("set_text", (0, 1, 5), "", "value"), ops.calls)

    def test_two_boxes_with_the_text_are_left_alone(self):
        class Two(Wa):
            def ax_snapshot(self):
                t = super().ax_snapshot()
                if names(self).count("ax_snapshot") >= 4:
                    t["elements"][3] = dict(t["elements"][3], value="Wrong Person")
                    t["elements"].append(ph.el("AXTextField", 330, 300, 760, 40,
                                               value=ph.TEXT, path=[0, 1, 9]))
                return t
        ops = Two()
        res = run(ops)
        self.assertEqual(step(res, "clear")["code"], "nothing_to_clear")


class JobCapPinTest(unittest.TestCase):
    def test_the_job_file_cap_is_64_kb(self):
        # m3: the old tests used MAX_BYTES + 1, which moves with the constant.
        self.assertEqual(job.MAX_BYTES, 65536)
        with self.assertRaises(job.JobError) as e:
            job.parse(b" " * 65537, "41")
        self.assertEqual(e.exception.code, "too_large")


class OpenRowRecheckTest(unittest.TestCase):
    def test_the_row_must_still_carry_the_header_rule_when_re_read(self):
        # m4, moved from ax.open_row to the three ladder rungs that act on the row: each hands
        # its native call an is_target that re-reads the row's labels with the header rule.
        seen = {}

        class Native:
            def whatsapp_pid(self):
                return 4242

            def note(self, name, is_target):
                seen[name] = (is_target({"value": ph.HEADER}), is_target({"value": "Other Chat"}),
                              is_target({"value": "+999 555 00077"}))

            def row_act(self, pid, path, is_target, how, level):
                self.note("row_act", is_target)
                return "ok"

            def select_child(self, pid, path, is_target):
                self.note("select_child", is_target)
                return "ok", "AXSelectedRows", 2

            def click_row(self, pid, path, is_target):
                self.note("click_row", is_target)
                return "ok", 1
        n = Native()
        ax.row_act([0, 0, 1], ph.HEADER, ph.DIGITS, "press", 0, native=n)
        ax.select_child([0, 0, 1], ph.HEADER, ph.DIGITS, native=n)
        ax.click_row([0, 0, 1], ph.HEADER, ph.DIGITS, native=n)
        self.assertEqual(seen, {k: (True, False, False) for k in ("row_act", "select_child",
                                                                 "click_row")})


class AppRunningScopeTest(unittest.TestCase):
    def test_pgrep_is_scoped_to_this_users_uid(self):
        # m5: the instructor's own WhatsApp (another uid) must never count as running.
        calls = []
        real = subprocess.run

        def fake(args, **kw):
            calls.append(args)
            return subprocess.CompletedProcess(args, 1)
        subprocess.run = fake
        try:
            status.app_running(502)
            status.app_running()
        finally:
            subprocess.run = real
        self.assertEqual(calls[0], ["/usr/bin/pgrep", "-x", "-U", "502", "WhatsApp"])
        import os
        self.assertEqual(calls[1][3], str(os.getuid()))


class QueryOnlyTest(unittest.TestCase):
    def test_a_read_write_open_still_cannot_write(self):
        # m6: the snapshot copy is opened mode=rw; query_only is what keeps it read only.
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            db = ph.make_db(Path(d), [])
            con = status.connect_ro(db, status.REQUIRED_SEND, "mode=rw")
            try:
                with self.assertRaises(sqlite3.OperationalError):
                    con.execute("UPDATE ZWACHATSESSION SET ZPARTNERNAME = 'x'")
            finally:
                con.close()


class ExceptionBeforeTheMarkerTest(AgentCase):
    def test_an_exception_before_the_marker_writes_a_failed_result(self):
        # m9: the job was removed with no result, so the board saw a timeout (unknown).
        class Boom(AgentOps):
            def ax_snapshot(self):
                raise RuntimeError("AX blew up")
        with self.assertLogs("lessons-sender", "ERROR"):
            res = self.handle(self.put(), Boom())
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "internal_error", False))
        self.assertEqual(self.result()["code"], "internal_error")
        self.assertNotIn("AX blew up", json.dumps(self.result()))

    def test_an_exception_after_the_marker_is_unknown(self):
        class Boom(AgentOps):
            def press_button(self, path, label):
                raise RuntimeError("press blew up")
        with self.assertLogs("lessons-sender", "ERROR"):
            res = self.handle(self.put(), Boom())
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("unknown", "restart_after_press", True))
        self.assertFalse(self.marker().exists())


if __name__ == "__main__":
    unittest.main()
