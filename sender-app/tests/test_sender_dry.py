"""Dry run (S2-fix, needed before the S6 rehearsal): optional job field `dry`, a strict boolean,
default false. A dry job runs every step up to the press (allowlist, expiry, fence caps and
gap, the DB lookup, open, fill, wake, header check, Send button, the pre-press checks), then
clears the box and writes a `dry_stop` result: state "dry", pressed false. It never presses,
never writes a pressing marker and never counts toward the fence."""
from __future__ import annotations

import json
import unittest

import sender_helpers as ph
from sender import common, job, sender
from test_sender_agent import NOON, AgentCase, AgentOps
from test_sender_flow import FLOW, Wa, keys, names, run, steps

DRY_STEPS = FLOW[:FLOW.index("pre_press") + 1] + ["clear", "dry_stop"]


def code(body):
    try:
        job.parse(json.dumps(body).encode(), "41")
    except job.JobError as e:
        return e.code
    return "accepted"


class DryFieldTest(unittest.TestCase):
    def test_absent_means_false(self):
        self.assertIs(job.parse(json.dumps(ph.job()).encode(), "41")["dry"], False)

    def test_true_and_false_are_accepted(self):
        for v in (True, False):
            with self.subTest(v=v):
                self.assertIs(job.parse(json.dumps(dict(ph.job(), dry=v)).encode(), "41")["dry"], v)

    def test_anything_but_a_boolean_is_refused(self):
        for v in ("true", "false", 1, 0, None, [], {}, "yes"):
            with self.subTest(v=v):
                self.assertEqual(code(dict(ph.job(), dry=v)), "bad_dry")

    def test_dry_is_the_only_optional_key(self):
        self.assertEqual(code(dict(ph.job(), dry=True, method="press")), "unknown_keys")
        body = dict(ph.job(), dry=True)
        del body["text"]
        self.assertEqual(code(body), "missing_keys")


class DryFlowTest(unittest.TestCase):
    def test_every_step_up_to_the_press_then_clear_and_stop(self):
        ops = Wa()
        gate = []
        res = run(ops, job=dict(ph.job(), dry=True), before_press=lambda: gate.append(1) or "ok")
        self.assertEqual((res["state"], res["code"], res["pressed"], res["wa_pk"]),
                         ("dry", "dry_stop", False, None))
        self.assertEqual(steps(res), DRY_STEPS)
        self.assertEqual(gate, [1])  # the pre-press checks ran
        self.assertEqual(keys(ops), [])
        self.assertNotIn("find_sent", names(ops))
        self.assertEqual((ops.value, ops.model), ("", ""))  # box and WhatsApp's draft empty
        self.assertTrue(res["steps"][-2]["ok"])

    def test_a_check_failing_before_the_press_fails_as_usual(self):
        ops = Wa(value="a draft")
        res = run(ops, job=dict(ph.job(), dry=True))
        self.assertEqual((res["state"], res["code"]), ("failed", "box_not_empty"))

    def test_a_refused_gate_is_reported_not_dry_stop(self):
        ops = Wa()
        res = run(ops, job=dict(ph.job(), dry=True), before_press=lambda: "rate_day")
        self.assertEqual((res["state"], res["code"]), ("failed", "rate_day"))

    def test_a_real_job_still_presses(self):
        ops = Wa()
        res = run(ops, job=dict(ph.job(), dry=False))
        self.assertEqual(res["code"], "ok")


class DryAgentTest(AgentCase):
    def test_a_dry_job_never_presses_never_marks_never_counts(self):
        seen = []
        test = self

        class Look(AgentOps):
            def wake(self, path, text):
                seen.append(test.marker().exists())
                return super().wake(path, text)
        ops = Look()
        res = self.handle(self.put(dict(ph.job(), dry=True)), ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("dry", "dry_stop", False))
        self.assertEqual(keys(ops), [])
        self.assertEqual(self.sends(), [])
        self.assertEqual(seen, [False, False])  # no marker at the fill's wake nor the clear's
        self.assertFalse(self.marker().exists())
        self.assertEqual(self.result()["code"], "dry_stop")

    def test_dry_runs_repeat_without_waiting_or_counting(self):
        for i in range(5):
            res = self.handle(self.put(dict(ph.job(send_id=f"d{i}"), dry=True)), AgentOps())
            self.assertEqual(res["code"], "dry_stop")
        self.assertEqual(self.sends(), [])
        self.assertEqual(self.slept, [])

    def test_a_dry_job_is_held_to_expiry_and_the_allowlist(self):
        from datetime import datetime, timezone
        old = datetime.fromtimestamp(NOON - 301, timezone.utc).isoformat()
        res = self.handle(self.put(dict(ph.job(created_at=old), dry=True)), AgentOps())
        self.assertEqual(res["code"], "stale")
        self.cfg = {"allow_jids": ["15550001111@s.whatsapp.net"]}
        res = self.handle(self.put(dict(ph.job(send_id="42"), dry=True)), AgentOps())
        self.assertEqual(res["code"], "not_allowed")

    def test_the_caps_still_decide_at_the_press_of_a_dry_job(self):
        # The day filled while the dry job was typing (another process): a real job would be
        # refused at the press, so the dry run reports the same.
        from sender import fence
        test = self
        day = [NOON - 3 * 3600 + i * 60 for i in range(40)]

        class Other(AgentOps):
            def set_text(self, path, text, before, how):
                if not test.sends():
                    fence.record(common.state_path(test.home), day[:-1], day[-1])
                return super().set_text(path, text, before, how)
        ops = Other()
        res = self.handle(self.put(dict(ph.job(), dry=True)), ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "rate_day"))
        self.assertEqual(len(self.sends()), 40)

    def test_a_dry_job_goes_stale_at_the_press_like_a_real_one(self):
        test = self

        class Slow(AgentOps):
            def set_text(self, path, text, before, how):
                test.clock[0] += 301
                return super().set_text(path, text, before, how)
        res = self.handle(self.put(dict(ph.job(), dry=True)), Slow())
        self.assertEqual(res["code"], "stale")


class DryRecordsTheHeaderPlaceTest(AgentCase):
    """m-b (Reviewer, v1-send-s2-fix): whether real Catalyst frames put the header inside the
    box's x-band cannot be known without the app. The S6 dry run answers it, so the dry result
    must say, for the header check, whether the header was found above a box and whether it was
    the pane's top labelled element. Asked for a short and for a long chat name."""

    NAMES = ("Mo", "Nika Client", "Nika Client Zermatt Ski School Group Lesson Parents Bristol "
             "Autumn Season 2026 and a few more words to make it long")

    def test_the_dry_result_records_header_at_pane_top_for_short_and_long_names(self):
        for name in self.NAMES:
            with self.subTest(name=name[:12], length=len(name)):
                from test_sender_flow import wa_tree

                class Open(Wa):
                    def ax_snapshot(self_inner):
                        self_inner.calls.append("ax_snapshot")
                        return wa_tree(self_inner.value, bool(self_inner.model), header=name)
                res = run(Open(), job=dict(ph.job(), dry=True), rcpt=ph.rcpt(header=name))
                self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"))
                diag = next(s for s in res["steps"] if s["step"] == "header_check")["compose"]
                self.assertIs(diag["header_seen"], True)
                self.assertIs(diag["header_above_a_box"], True)
                self.assertIs(diag["header_at_pane_top"], True)

    def test_it_survives_into_the_result_file_the_board_reads(self):
        res = self.handle(self.put(dict(ph.job(), dry=True)), AgentOps())
        self.assertEqual(res["code"], "dry_stop")
        stored = self.result()
        diag = next(s for s in stored["steps"] if s["step"] == "header_check")["compose"]
        self.assertIs(diag["header_at_pane_top"], True)
        self.assertIs(diag["header_above_a_box"], True)
        blob = json.dumps(stored)
        for secret in (ph.HEADER, ph.DIGITS, ph.TEXT):
            self.assertNotIn(secret, blob)  # booleans only, never the name


if __name__ == "__main__":
    unittest.main()
