"""I2 (Reviewer, v1-send-s2): the pre-press gate compares the box to the job text exactly.

No difference is allowed: none is proven to be one WhatsApp itself makes (the direction marks
the probe saw were in header labels, never in the compose box). The gate is three reads of the
box, each exact: the fill read-back, the wake's live check before its keys, and header_check's
compose box. Line breaks, Georgian, emoji and ZWJ sequences each get a test. Only _clear stays
lenient on purpose: it empties a box that holds this job's text, however altered."""
from __future__ import annotations

import unittest

import sender_helpers as ph
from sender import ax
from test_sender_flow import BOX_PATH, Wa, keys, names, run, step

GEORGIAN = "გამარჯობა, ხვალ 10:00-ზე შეხვედრა ბაზაზე"
FAMILY = "\U0001F468‍\U0001F469‍\U0001F467"  # man ZWJ woman ZWJ girl
MULTI = "გამარჯობა!\nLesson at 10:00 \U0001F3C2\n\nSee you " + FAMILY

# (job text, what the box shows instead): each pair is equal after the old _norm.
ALTERED = {
    "line break collapsed": ("Line one\nLine two", "Line one Line two"),
    "blank line collapsed": ("Line one\n\nLine two", "Line one\nLine two"),
    "trailing newline dropped": ("See you\n", "See you"),
    "NFKC compatibility forms": ("Price 10² ﬁne", "Price 102 fine"),
    "Georgian double space": ("გამარჯობა,  ხვალ", "გამარჯობა, ხვალ"),
    "Georgian no-break space": ("გამარჯობა, ხვალ", "გამარჯობა, ხვალ"),
    "Georgian trailing space": (GEORGIAN + " ", GEORGIAN),
    "emoji next to a no-break space": ("Thanks \U0001F64F see you", "Thanks \U0001F64F see you"),
    "ZWJ dropped": (FAMILY, "\U0001F468\U0001F469\U0001F467"),
    "ZWJ dropped inside a sentence": ("Family " + FAMILY + " ok", "Family \U0001F468\U0001F469\U0001F467 ok"),
    "direction mark added": (ph.TEXT, "‎" + ph.TEXT),
    "multi-line Georgian and emoji flattened": (MULTI, " ".join(MULTI.split())),
}
EXACT = {"Georgian": GEORGIAN, "multi-line": "Line one\nLine two", "ZWJ family": FAMILY,
         "all of it": MULTI, "emoji with skin tone": "\U0001F44D\U0001F3FD thanks"}


class NormWouldHaveMatchedTest(unittest.TestCase):
    def test_every_pair_was_equal_under_the_old_normalised_compare(self):
        # So each ALTERED case below can only go red on an exact compare.
        for name, (job, box) in ALTERED.items():
            with self.subTest(name):
                self.assertNotEqual(job, box)
                self.assertEqual(ax._norm(job), ax._norm(box))


CATEGORY = {
    "line_breaks": ("line break collapsed", "blank line collapsed", "trailing newline dropped",
                    "multi-line Georgian and emoji flattened"),
    "georgian": ("Georgian double space", "Georgian no-break space", "Georgian trailing space",
                 "multi-line Georgian and emoji flattened"),
    "emoji": ("emoji next to a no-break space", "multi-line Georgian and emoji flattened"),
    "zwj": ("ZWJ dropped", "ZWJ dropped inside a sentence"),
    "other": ("NFKC compatibility forms", "direction mark added"),
}


class HeaderCheckExactTest(unittest.TestCase):
    def assert_refused(self, category):
        for name in CATEGORY[category]:
            job, box = ALTERED[name]
            with self.subTest(name):
                self.assertEqual(ax.header_check(ph.good_tree(text=box), ph.HEADER, job,
                                                 ph.DIGITS)[:2], (False, "box_mismatch"))

    def test_every_altered_case_is_in_a_category(self):
        self.assertEqual({n for v in CATEGORY.values() for n in v}, set(ALTERED))

    def test_line_breaks_must_match(self):
        self.assert_refused("line_breaks")

    def test_georgian_must_match(self):
        self.assert_refused("georgian")

    def test_emoji_must_match(self):
        self.assert_refused("emoji")

    def test_zwj_sequences_must_match(self):
        self.assert_refused("zwj")

    def test_compatibility_forms_and_marks_must_match(self):
        self.assert_refused("other")

    def test_the_exact_text_passes(self):
        for name, text in EXACT.items():
            with self.subTest(name):
                self.assertEqual(ax.header_check(ph.good_tree(text=text), ph.HEADER, text,
                                                 ph.DIGITS)[:2], (True, "ok"))


class WakeCheckExactTest(unittest.TestCase):
    def check_for(self, text):
        got = {}

        class Native:
            def whatsapp_pid(self):
                return 4242

            def wake_box(self, pid, path, check):
                got["check"] = check
                return "ok", "focused"
        ax.wake(BOX_PATH, text, native=Native())
        return got["check"]

    def test_the_wake_keys_only_go_into_a_box_holding_exactly_the_text(self):
        for name, (job, box) in ALTERED.items():
            with self.subTest(name):
                check = self.check_for(job)
                self.assertFalse(check({"value": box}))
                self.assertTrue(check({"value": job}))


class FlowExactTest(unittest.TestCase):
    def test_a_fill_that_lands_altered_is_never_pressed_and_is_cleared(self):
        for name, (job, box) in ALTERED.items():
            with self.subTest(name):
                ops = Wa(mangle=lambda t, box=box: box)
                res = run(ops, job=ph.job(text=job))
                self.assertEqual(keys(ops), [])
                self.assertEqual((res["state"], res["code"]), ("failed", "fill_failed"))
                self.assertEqual(ops.value, "")  # _clear still empties it
                self.assertNotIn(("wake", tuple(BOX_PATH), job), ops.calls)  # only the clear's

    def test_a_box_altered_by_the_wake_is_never_pressed(self):
        for name, (job, box) in ALTERED.items():
            with self.subTest(name):
                ops = Wa(wake_mangle=lambda t, box=box: box)
                res = run(ops, job=ph.job(text=job))
                self.assertEqual(keys(ops), [])
                self.assertEqual((res["state"], res["code"]), ("failed", "header_mismatch"))
                self.assertEqual(step(res, "header_check")["code"], "box_mismatch")

    def test_exact_text_is_sent(self):
        for name, text in EXACT.items():
            with self.subTest(name):
                ops = Wa()
                res = run(ops, job=ph.job(text=text))
                self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
                self.assertEqual(ops.sent_text, text)


if __name__ == "__main__":
    unittest.main()
