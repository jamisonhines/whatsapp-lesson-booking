"""Contents check, part 2: reading the bubbles from the AX tree, time labels, the comparison.
Turn 3 retired the tests of the guessed two-element layout (a text element and a time label
per bubble); the measured reader's own tests are in test_turn3_reader.py."""
from __future__ import annotations

import unittest

from sender_helpers import el
from contents_helpers import T0, bubbles, chat_tree, hhmm, msgs, observed, tail_rows
from sender import contents

M = msgs((False, "Hello, is the lesson still on?"), (True, "Yes, 10:00 at the lift"),
         (False, "Great"), (True, "See you there"), (False, "Thanks!"))

# The same four messages as the DB stores them and as AX shows them (Reviewer M4).
NORM_DB = msgs((False, "Caf\u00e9 at 10"), (True, "See you\ntomorrow  "),
               (False, "\u10d9\u10d0\u10e0\u10d2\u10d8\u00a0\U0001f44d\U0001f3fd"),
               (True, "Cafe\u0301 ok"))
NORM_SCREEN = msgs((False, "Cafe\u0301 at 10"), (True, "See you tomorrow"),
                   (False, "\u200e\u10d9\u10d0\u10e0\u10d2\u10d8 \U0001f44d\U0001f3fd"),
                   (True, "Caf\u00e9 ok"))
# Reviewer M2: message text that ends in a time, or is only a time.
TIMES = msgs((False, "Hello"), (True, "See you at 9:30"), (False, "Price is 45.50"),
             (True, "9:30"))

class MinuteOfTest(unittest.TestCase):
    def test_24_hour_forms(self):
        for label, want in (("14:05", 845), ("00:00", 0), ("23:59", 1439), ("9:07", 547),
                            ("14.05", 845), ("14:05:33", 845)):
            with self.subTest(label=label):
                self.assertEqual(contents.minute_of(label), want)

    def test_12_hour_forms_and_the_noon_and_midnight_edges(self):
        for label, want in (("2:05 PM", 845), ("2:05 pm", 845), ("2:05PM", 845),
                            ("12:00 AM", 0), ("12:30 AM", 30), ("12:00 PM", 720),
                            ("11:59 PM", 1439), ("1:00 AM", 60), ("2:05 p.m.", 845)):
            with self.subTest(label=label):
                self.assertEqual(contents.minute_of(label), want)

    def test_narrow_no_break_space_before_pm(self):
        self.assertEqual(contents.minute_of("2:05 PM"), 845)
        self.assertEqual(contents.minute_of("‎2:05 PM"), 845)

    def test_day_and_date_prefixes_are_ignored(self):
        for label in ("Yesterday 14:05", "Mon, 2:05 PM", "10/23/26, 2:05 PM", "Today 14:05",
                      "\u10d2\u10e3\u10e8\u10d8\u10dc 14:05", "23.10.2026 14:05",
                      "2026-10-23 14:05", "Edited 14:05", "Sun. 2:05 PM"):
            with self.subTest(label=label):
                self.assertEqual(contents.minute_of(label), 845)

    def test_only_the_accepted_prefix_shapes(self):
        # Reviewer M2 and I2: one word, or one numeric date, may lead the time; nothing else.
        for label in ("See you at 9:30", "Price is 45.50", "Meeting at 14:05", "ok then 10.30",
                      "14:05 Edited", "Monday 23 October 2026 14:05", "14h05",
                      "23 October 14:05", "Mon, 23 Oct 14:05"):
            with self.subTest(label=label):
                self.assertIsNone(contents.minute_of(label))
        self.assertEqual(contents.minute_of("9:30"), 570)  # a label shape; structure decides

    def test_ticks_after_the_time(self):
        self.assertEqual(contents.minute_of("14:05 ✓✓"), 845)

    def test_not_a_time(self):
        for label in ("Hello", "24:00", "14:60", "13:00 PM", "0:30 AM", "", "Nika", None,
                      "Meeting at 14:05 tomorrow", "Today"):
            with self.subTest(label=label):
                self.assertIsNone(contents.minute_of(label))

    def test_minute_is_exact_not_rounded(self):
        self.assertNotEqual(contents.minute_of("14:05"), contents.minute_of("14:06"))
        self.assertNotEqual(contents.minute_of("2:05 AM"), contents.minute_of("2:05 PM"))


class ObserveTest(unittest.TestCase):
    def test_whatever_sits_in_the_header_strip_is_not_a_bubble(self):
        # beside the conversation header (y 20 to 50), not wholly above it: a status line with a clock
        t = chat_tree(M)
        t["elements"] += [el("AXStaticText", 500, 22, 200, 20, value="Pinned announcement bar", path=[0, 1, 94]),
                          el("AXStaticText", 640, 26, 40, 12, value="9:00", path=[0, 1, 95])]
        reason, got = observed(t)
        self.assertEqual((reason, len(got)), (None, 5))

    def test_a_date_separator_without_a_time_is_ignored(self):
        sep = el("AXStaticText", 600, 70, 100, 20, value="Today", path=[0, 1, 90])
        reason, got = observed(chat_tree(M, extra=[sep]))
        self.assertIsNone(reason)
        self.assertEqual(len(got), 5)

    def test_no_bubbles(self):
        self.assertEqual(observed(chat_tree([])), ("no_bubbles", []))


class UnreadableLabelTest(unittest.TestCase):
    """Reviewer I2: a reading failure is never a mismatch. Turn 3: a known mark sits in the
    bubble's trailer and a label outside any bubble is no bubble; an unreadable time is
    test_turn3_reader's VerdictTest and HoldsTest."""

    def test_a_known_mark_inside_a_bubble_is_not_unreadable(self):
        reason, got = observed(chat_tree(M, edited=(1, 4)))
        self.assertEqual((reason, len(got)), (None, 5))

    def test_a_label_that_is_not_inside_a_bubble_is_not_a_bubble_part(self):
        # A date separator or a banner between bubbles: no bubble holds it.
        sep = el("AXStaticText", 600, 70, 100, 20, value="Monday 23 October 2026", path=[0, 1, 90])
        self.assertEqual(observed(chat_tree(M, extra=[sep]))[0], None)


def photo(y, path):
    """A photo bubble on screen: an image (not read) and its time label, held by no text."""
    return [el("AXImage", 340, y - 40, 200, 50, desc="Photo", path=[0, 1, path]),
            el("AXStaticText", 480, y, 55, 14, value="13:01", path=[0, 1, path + 1])]


class WindowTest(unittest.TestCase):
    """Reviewer M3, Dispatch ruling: only a non-text row inside the last-N window makes the
    look unavailable. Turn 3: a photo drawn as an image and a lone time is no bubble, so it
    never matters; a photo in the measured shape is test_turn3_reader's PhotoBubbleTest."""

    def test_a_photo_above_the_window_does_not_matter(self):
        # bubbles at y 100 to 420; the window (last 4) starts at the second bubble, y 170
        for y in (60, 152):
            with self.subTest(y=y):
                reason, got = observed(chat_tree(M, extra=photo(y, 96)))
                self.assertEqual((reason, len(got)), (None, 5))
                r = contents.verdict(contents.expected(tail_rows(M)), (reason, got))
                self.assertEqual(r["result"], "match")


# Reviewer I-1, probes P4c and P4d: an outgoing "ok" right before a longer outgoing message,
# in the same minute (P4c) or the next (P4d).
STACK_SAME = [(False, T0, "Hello there"), (True, T0 + 150, "ok"),
              (True, T0 + 152, "Bring your boots please"), (False, T0 + 300, "ok great"),
              (False, T0 + 450, "Thanks!")]
STACK_DIFF = [(False, T0, "Hello there"), (True, T0 + 150, "ok"),
              (True, T0 + 212, "Bring your boots please"), (False, T0 + 300, "ok great"),
              (False, T0 + 450, "Thanks!")]


class StackedBubblesTest(unittest.TestCase):
    """Reviewer I-1: bubbles stacked a few px apart. Turn 3: each bubble holds its own time in
    its description, so stacking never moves a time to another bubble."""

    def test_the_right_chat_matches_at_any_gap(self):
        for name, chat in (("P4c same minute", STACK_SAME), ("P4d other minute", STACK_DIFF)):
            for gap in (30, 4, 2, 0):
                with self.subTest(seq=name, gap=gap):
                    reason, got = observed(chat_tree(chat, gap=gap))
                    self.assertEqual((reason, len(got)), (None, 5))
                    r = contents.verdict(contents.expected(tail_rows(chat)), (reason, got))
                    self.assertEqual((r["result"], r["reason"], r["matched"]), ("match", "ok", 4))

    def test_the_wrong_chat_stacked_is_still_a_mismatch(self):
        other = [(me, ts, text + " x") for me, ts, text in STACK_SAME]
        for gap in (30, 2, 0):
            with self.subTest(gap=gap):
                r = contents.verdict(contents.expected(tail_rows(STACK_SAME)),
                                     observed(chat_tree(other, gap=gap)))
                self.assertEqual(r["result"], "mismatch")


class TruncatedSnapshotTest(unittest.TestCase):
    """Reviewer M-1: snapshot() stops at MAX_ELEMENTS and sets `truncated`. A snapshot that
    says it is incomplete is never read as the whole pane."""

    def test_a_truncated_snapshot_is_unavailable(self):
        t = chat_tree(M)
        t["truncated"] = True
        self.assertEqual(observed(t)[0], "snapshot_truncated")
        r = contents.verdict(contents.expected(tail_rows(M)), observed(t))
        self.assertEqual((r["result"], r["reason"]), ("unavailable", "snapshot_truncated"))

    def test_a_truncated_snapshot_that_lost_the_newest_bubble_is_not_a_mismatch(self):
        # The Reviewer's P3: the last element (the newest bubble's time) did not fit.
        t = chat_tree(M)
        t["elements"].pop()
        t["truncated"] = True
        r = contents.verdict(contents.expected(tail_rows(M)), observed(t))
        self.assertEqual((r["result"], r["reason"]), ("unavailable", "snapshot_truncated"))

    def test_a_complete_snapshot_still_matches(self):
        t = chat_tree(M)
        t["truncated"] = False
        r = contents.verdict(contents.expected(tail_rows(M)), observed(t))
        self.assertEqual(r["result"], "match")

class ExpectedTest(unittest.TestCase):
    def test_last_n_oldest_first_with_side_and_local_minute(self):
        reason, got = contents.expected(tail_rows(M))
        self.assertIsNone(reason)
        self.assertEqual(len(got), contents.N)
        self.assertEqual([s for s, _, _, _ in got], ["out", "in", "out", "in"])
        self.assertEqual(got[-1][1], "Thanks!")

    def test_too_few_messages(self):
        self.assertEqual(contents.expected(tail_rows(M[:3])), ("few_expected", []))

    def test_a_media_or_deleted_row_in_the_window_is_not_read(self):
        for kind in ("image", "deleted", "audio", "sticker"):
            rows = tail_rows(M)
            rows[1] = (rows[1][0], rows[1][1], kind, "a caption")
            with self.subTest(kind=kind):
                self.assertEqual(contents.expected(rows), ("non_text_tail", []))

    def test_a_media_row_older_than_the_window_does_not_matter(self):
        rows = tail_rows(M)
        rows.append((False, T0 - 5000, "image", None))
        self.assertIsNone(contents.expected(rows)[0])

    def test_a_row_without_a_time_is_not_read(self):
        # Reviewer M5: a NULL ZMESSAGEDATE in the window. Read, it would raise in fromtimestamp.
        rows = tail_rows(M)
        rows[2] = (rows[2][0], None, "text", rows[2][3])
        self.assertEqual(contents.expected(rows), ("non_text_tail", []))

    def test_a_text_row_without_text(self):
        rows = tail_rows(M)
        rows[0] = (rows[0][0], rows[0][1], "text", None)
        self.assertEqual(contents.expected(rows)[0], "non_text_tail")


class VerdictTest(unittest.TestCase):
    def v(self, screen, db=M, **kw):
        return contents.verdict(contents.expected(tail_rows(db)), observed(chat_tree(screen, **kw)))

    def test_the_right_chat_matches(self):
        r = self.v(M)
        self.assertEqual((r["result"], r["reason"], r["matched"]), ("match", "ok", 4))

    def test_more_bubbles_than_n_only_the_last_n_count(self):
        self.assertEqual(self.v(M)["observed"], 5)

    def test_same_name_other_chat_different_text_is_a_mismatch(self):
        other = msgs((False, "Hi"), (True, "Order is ready"), (False, "ok"), (True, "pickup at 5"),
                     (False, "Thanks!"))
        r = self.v(other)  # the last message agrees, the three before it do not
        self.assertEqual((r["result"], r["matched"]), ("mismatch", 1))

    def test_one_text_differs(self):
        scr = list(M)
        scr[3] = (scr[3][0], scr[3][1], "See you there!")
        r = self.v(scr)
        self.assertEqual((r["result"], r["matched"]), ("mismatch", 3))

    def test_same_texts_other_order(self):
        scr = [M[0], M[1], M[3], M[2], M[4]]
        scr = [(me, ts, text) for (_, ts, _), (me, _, text) in zip(M, scr)]
        self.assertEqual(self.v(scr)["result"], "mismatch")

    def test_same_texts_other_side(self):
        scr = [(not me, ts, text) for me, ts, text in M]
        r = self.v(scr)
        self.assertEqual((r["result"], r["matched"]), ("mismatch", 0))

    def test_one_minute_off_is_a_mismatch(self):
        scr = [(me, ts + (60 if i == 4 else 0), text) for i, (me, ts, text) in enumerate(M)]
        r = self.v(scr)
        self.assertEqual((r["result"], r["matched"]), ("mismatch", 3))

    def test_same_minute_different_seconds_match(self):
        import time
        base = T0 - T0 % 60 + 600  # an exact minute
        ms = [(me, base + i * 120 + (5 if i % 2 else 55), text) for i, (me, _, text) in enumerate(M)]
        scr = [(me, base + i * 120 + (57 if i % 2 else 1), text) for i, (me, _, text) in enumerate(ms)]
        self.assertEqual(self.v(scr, db=ms)["result"], "match")

    def test_minute_boundary_59_and_00_seconds_are_different_minutes(self):
        base = T0 - T0 % 60 + 600
        db = [(me, base + 120 * i + (59 if i == 4 else 0), t) for i, (me, _, t) in enumerate(M)]
        scr = [(me, base + 120 * i + (60 if i == 4 else 0), t) for i, (me, _, t) in enumerate(M)]
        self.assertEqual(self.v(scr, db=db)["result"], "mismatch")

    def test_12_and_24_hour_screens_both_match(self):
        self.assertEqual(self.v(M, fmt="12")["result"], "match")
        self.assertEqual(self.v(M, fmt="24")["result"], "match")

    def test_a_day_word_before_the_time_does_not_match(self):
        # D-2026-11-09-02: an earlier-dated middle is only the measured 26.7.2 shape, so a day word
        # in front of the time ("Yesterday 14:05") makes the middle no date shape: unread, never match
        r = self.v(M, label=lambda ts: "Yesterday " + hhmm(ts))
        self.assertEqual((r["result"], r["reason"]), ("unavailable", "text_ambiguous"))

    def test_unavailable_reasons(self):
        self.assertEqual(self.v(M, db=M[:3])["reason"], "few_expected")
        self.assertEqual(self.v(M[:3])["reason"], "few_observed")
        self.assertEqual(self.v([])["reason"], "no_bubbles")
        media = tail_rows(M)
        media[0] = (media[0][0], media[0][1], "image", None)
        r = contents.verdict(contents.expected(media), observed(chat_tree(M)))
        self.assertEqual((r["result"], r["reason"]), ("unavailable", "non_text_tail"))

    def test_db_and_screen_that_differ_only_by_unicode_normalisation_match(self):
        # Reviewer M4. Each side carries forms only normalisation makes equal: NFC against NFD,
        # a newline and trailing spaces, a no-break space, a direction mark. Georgian letters
        # have no canonical decomposition (NFC == NFD), so the accents are Latin.
        r = self.v(NORM_SCREEN, db=NORM_DB)
        self.assertEqual((r["result"], r["matched"]), ("match", 4))

    def test_messages_that_end_in_a_time_are_messages(self):
        # Reviewer M2: the right chat whose last messages end in a time, or are only a time.
        r = self.v(TIMES, db=TIMES)
        self.assertEqual((r["result"], r["reason"], r["matched"]), ("match", "ok", 4))
        r = self.v(TIMES, db=TIMES, fmt="12")
        self.assertEqual((r["result"], r["matched"]), ("match", 4))

    def test_the_record_holds_codes_and_counts_only(self):
        r = self.v(M)
        for v in r.values():
            self.assertIsInstance(v, (str, int))
        self.assertNotIn("Thanks", repr(r))


if __name__ == "__main__":
    unittest.main()
