"""Job expiry (Reviewer ruling on v1-send-s2, needed before S3 merges): a job older than 5
minutes by its own created_at, or dated in the future, is refused without typing: code
`stale`, result written. The same check runs again right before the press, so no press ever
happens later than created_at + 300 s, the number the board's S3 timeout is set against. A gap
wait that would cross that deadline refuses at once instead of sleeping (m8), and a gap longer
than the fence can ever ask for (a send time in the future: the clock moved back) refuses
`rate_clock`."""
from __future__ import annotations

import json

import sender_helpers as ph
from sender import common, fence, job
from test_sender_agent import NOON, AgentCase, AgentOps
from test_sender_flow import keys, names


def at(offset):
    """created_at `offset` seconds from NOON, written in another zone (UTC) on purpose."""
    from datetime import datetime, timezone
    return datetime.fromtimestamp(NOON + offset, timezone.utc).isoformat()


class ExpiryAtPickupTest(AgentCase):
    def refused(self, created_at):
        ops = AgentOps()
        res = self.handle(self.put(ph.job(created_at=created_at)), ops)
        return res, ops

    def test_a_job_older_than_5_minutes_is_refused_before_anything(self):
        res, ops = self.refused(at(-301))
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "stale", False))
        self.assertEqual(ops.calls, [])  # no lookup, no AX, nothing typed
        self.assertEqual(self.result()["code"], "stale")
        self.assertEqual(self.slept, [])
        self.assertEqual(self.sends(), [])

    def test_exactly_5_minutes_old_still_goes(self):
        res, _ = self.refused(at(-300))
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"))

    def test_a_job_dated_in_the_future_is_refused(self):
        for ahead in (1, 3600):
            with self.subTest(ahead=ahead):
                self.tearDown(); self.setUp()
                res, ops = self.refused(at(ahead))
                self.assertEqual((res["code"], res["pressed"]), ("stale", False))
                self.assertEqual(ops.calls, [])

    def test_a_job_dated_now_goes(self):
        res, _ = self.refused(at(0))
        self.assertEqual(res["code"], "ok")

    def test_the_zone_of_created_at_is_honoured(self):
        # 08:00 UTC is NOON in the tests' zone (helpers.TEST_ZONE, UTC+4): fresh. 12:00 UTC
        # would be 4 hours in the future.
        res, _ = self.refused("2026-10-23T08:00:00Z")
        self.assertEqual(res["code"], "ok")
        self.tearDown(); self.setUp()
        res, _ = self.refused("2026-10-23T12:00:00+00:00")
        self.assertEqual(res["code"], "stale")

    def test_stale_comes_before_the_allowlist_and_the_fence(self):
        self.cfg = {"allow_jids": []}
        res, _ = self.refused(at(-301))
        self.assertEqual(res["code"], "stale")
        # The version read leads every send's steps (vguard round); expiry is the first gate.
        self.assertEqual([s["step"] for s in res["steps"]], ["version", "expiry"])

    def test_max_age_is_300_seconds(self):
        self.assertEqual(job.MAX_AGE, 300)


class ExpiryBeforePressTest(AgentCase):
    def test_a_job_that_goes_stale_during_the_flow_is_not_pressed(self):
        test = self

        class Slow(AgentOps):
            def set_text(self, path, text, before, how):
                test.clock[0] += 291  # fresh at pickup (10 s old), 301 s old by the press
                return super().set_text(path, text, before, how)
        ops = Slow()
        res = self.handle(self.put(ph.job(created_at=at(-10))), ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "stale", False))
        self.assertEqual(keys(ops), [])
        self.assertEqual(ops.value, "")  # typed text cleared
        self.assertEqual(self.sends(), [])
        self.assertFalse(self.marker().exists())


class GapWaitBoundTest(AgentCase):
    def test_a_gap_that_would_cross_the_deadline_refuses_without_sleeping(self):
        fence.record(common.state_path(self.home), [], NOON - 5)  # gap ends NOON + 15
        ops = AgentOps()
        res = self.handle(self.put(ph.job(created_at=at(-290))), ops)
        self.assertEqual((res["code"], res["pressed"]), ("stale", False))
        self.assertEqual(self.slept, [])
        self.assertEqual(ops.calls, [])

    def test_a_gap_inside_the_deadline_is_waited(self):
        fence.record(common.state_path(self.home), [], NOON - 5)
        res = self.handle(self.put(ph.job(created_at=at(-200))), AgentOps())
        self.assertEqual(res["code"], "ok")
        self.assertEqual(self.slept, [15.0])

    def test_a_send_time_in_the_future_refuses_rate_clock(self):
        # m8: the clock moved back an hour; the old code slept 3620 s holding the job.
        fence.record(common.state_path(self.home), [], NOON + 3600)
        ops = AgentOps()
        res = self.handle(self.put(), ops)
        self.assertEqual((res["code"], res["pressed"]), ("rate_clock", False))
        self.assertEqual(self.slept, [])
        self.assertEqual(ops.calls, [])
