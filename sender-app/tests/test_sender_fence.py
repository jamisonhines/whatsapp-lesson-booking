"""The sender's own fence, independent of the board: a day cap of 40 (a day in the Mac's own
time zone), a gap of 20 seconds plus 0 to 10 seconds of random wait between sends, at most 20
per hour."""
from __future__ import annotations

import json
import os
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import helpers
import sender_helpers  # noqa: F401
from sender import common, fence

# 2026-10-23 12:00 in the tests' own zone (helpers.TEST_ZONE, UTC+4), the zone the process
# runs in. The fixture's zone is spelled out, so a code that ignored the Mac's zone would fail.
NOON = datetime(2026, 10, 23, 12, 0, tzinfo=helpers.TEST_TZ).timestamp()
MIDNIGHT = datetime(2026, 10, 24, 0, 0, tzinfo=helpers.TEST_TZ).timestamp()


class LimitsTest(unittest.TestCase):
    def test_the_numbers(self):
        self.assertEqual((fence.DAY_CAP, fence.MIN_GAP, fence.JITTER, fence.PER_HOUR),
                         (40, 20, 10, 20))

    def test_day_cap_is_40_per_day(self):
        spread = [NOON - 11 * 3600 + i * 600 for i in range(39)]  # all on 2026-10-23
        self.assertEqual(fence.check(spread, NOON), "ok")
        self.assertEqual(fence.check(spread + [NOON - 7200], NOON), "rate_day")

    def test_day_turns_at_midnight_in_the_zone(self):
        late = [MIDNIGHT - 2 * 3600 - i * 300 for i in range(40)]  # the evening of the 23rd
        self.assertEqual(fence.check(late, MIDNIGHT - 60), "rate_day")
        self.assertEqual(fence.check(late, MIDNIGHT + 60), "ok")

    def test_the_day_is_the_macs_own_day(self):
        # 2026-10-23 21:30 UTC: already the 24th at UTC+4, still the 23rd at UTC-5.
        t = datetime(2026, 10, 23, 21, 30, tzinfo=timezone.utc).timestamp()
        self.assertEqual(common.local_day(t), date(2026, 10, 24))
        with helpers.local_zone("<-05>5"):
            self.assertEqual(common.local_day(t), date(2026, 10, 23))
        self.assertEqual(common.local_day(t), date(2026, 10, 24))

    def test_day_cap_follows_the_macs_zone(self):
        # 40 sends on the evening of the 23rd on a Mac set to UTC-5: at 23:59 there they all
        # count; two minutes later it is the 24th there and none of them does.
        evening = datetime(2026, 10, 23, 20, 0, tzinfo=timezone(timedelta(hours=-5))).timestamp()
        sends = [evening + i * 60 for i in range(40)]
        just_before = datetime(2026, 10, 23, 23, 59, tzinfo=timezone(timedelta(hours=-5))).timestamp()
        with helpers.local_zone("<-05>5"):
            self.assertEqual(fence.check(sends, just_before), "rate_day")
            self.assertEqual(fence.check(sends, just_before + 120), "ok")

    def test_hour_cap_is_20_in_any_60_minutes(self):
        hour = [NOON - 3500 + i * 100 for i in range(19)]
        self.assertEqual(fence.check(hour, NOON), "ok")
        self.assertEqual(fence.check(hour + [NOON - 30], NOON), "rate_hour")
        self.assertEqual(fence.check(hour + [NOON - 3601], NOON), "ok")

    def test_sends_31_to_59_minutes_ago_still_count_for_the_hour(self):
        late = [NOON - 3540 + i * 60 for i in range(20)]  # 59 down to 40 minutes ago
        self.assertEqual(fence.check(late, NOON), "rate_hour")

    def test_gap_is_20_seconds_plus_the_random_part(self):
        self.assertEqual(fence.wait_for_gap([], NOON, 7.5), 0)
        self.assertEqual(fence.wait_for_gap([NOON - 5], NOON, 7.5), 22.5)
        self.assertEqual(fence.wait_for_gap([NOON - 100, NOON - 5], NOON, 0), 15)
        self.assertEqual(fence.wait_for_gap([NOON - 40], NOON, 10), 0)
        self.assertEqual(fence.wait_for_gap([NOON - 25], NOON, 10), 5)

    def test_jitter_is_drawn_from_0_to_10_seconds(self):
        asked = []

        class Rng:
            def uniform(self, a, b):
                asked.append((a, b))
                return 3.0
        self.assertEqual(fence.jitter(Rng()), 3.0)
        self.assertEqual(asked, [(0, 10)])


class StateFileTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.p = Path(self._tmp.name) / "state.json"

    def tearDown(self):
        self._tmp.cleanup()

    def test_missing_file_is_no_sends(self):
        self.assertEqual(fence.load(self.p), [])

    def test_record_then_load(self):
        fence.record(self.p, [], NOON)
        fence.record(self.p, fence.load(self.p), NOON + 30)
        self.assertEqual(fence.load(self.p), [NOON, NOON + 30])
        self.assertEqual(os.stat(self.p).st_mode & 0o777, 0o600)

    def test_record_keeps_two_days(self):
        fence.record(self.p, [NOON - 3 * 86400, NOON - 3600], NOON)
        self.assertEqual(fence.load(self.p), [NOON - 3600, NOON])

    def test_an_unreadable_state_refuses_rather_than_resetting_the_count(self):
        for body in ("{", "[]", '{"sends": "x"}', '{"sends": [1, "x"]}', '{"sends": [true]}'):
            with self.subTest(body=body):
                self.p.write_text(body)
                with self.assertRaises(fence.StateError):
                    fence.load(self.p)

    def test_state_holds_times_only(self):
        fence.record(self.p, [], NOON)
        self.assertEqual(set(json.loads(self.p.read_text())), {"sends"})


if __name__ == "__main__":
    unittest.main()
