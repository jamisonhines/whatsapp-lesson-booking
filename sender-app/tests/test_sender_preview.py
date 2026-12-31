"""A message with a link preview in the contents check (2026-12-30, the Air, WhatsApp 26.49.75).

WhatsApp puts the preview into the bubble's label: prefix, the whole text, comma space, the
preview's title, comma space, its summary, comma space, then the date middle and the time. The
check reads such a label only when what stands there is exactly what WhatsApp's DB holds for
that very message. Every text here is made up."""
from __future__ import annotations

import json
import sqlite3
import unittest

import sender_helpers as ph
from contents_helpers import T0, chat_tree, checked, msgs, tail_rows
from sender import contents, measure, status
from test_contents_db import TailCase

TITLE, SUMMARY = "Planted title, one", "Planted summary, with a comma"
TEXT = "See the page at 10:15, https://example.test/a and tell me"
NOON = 12 * 60 + 34
PRE = "q" * 18 + ", "
TAIL = ", Sent to Planted qq"


def label(*parts, time="12:34 PM", middle="", pre=PRE, tail=TAIL):
    """A bubble's label: the prefix, then each part and the middle set off by comma spaces."""
    return pre + ", ".join(parts) + ", " + middle + time + tail


class HoldsPreviewTest(unittest.TestCase):
    def h(self, lab, preview=(TITLE, SUMMARY), text=TEXT, minute=NOON, today=True):
        return contents.holds(lab, text, minute, today, preview)

    def test_the_exact_preview_reads_whole_today_and_earlier(self):
        self.assertEqual(self.h(label(TEXT, TITLE, SUMMARY)), "whole")
        self.assertEqual(self.h(label(TEXT, TITLE, SUMMARY, middle="December 29, at "),
                                today=False), "whole")

    def test_a_preview_with_no_summary_is_its_title_alone(self):
        self.assertEqual(self.h(label(TEXT, TITLE), preview=(TITLE, None)), "whole")

    def test_a_title_may_hold_a_time_or_a_comma_space(self):
        for title in ("Open 9:30 to 17:00", "Doors 12:34 PM", "One, two, three", "At 12:34, late"):
            with self.subTest(title=title):
                self.assertEqual(self.h(label(TEXT, title, SUMMARY), (title, SUMMARY)), "whole")
                # the same label without this message's preview to explain it is never whole
                self.assertNotEqual(self.h(label(TEXT, title, SUMMARY), None), "whole")
                self.assertNotEqual(self.h(label(TEXT, title, SUMMARY)), "whole")

    def test_a_label_without_the_preview_still_reads_as_before(self):
        self.assertEqual(self.h(label(TEXT)), "whole")

    def test_without_a_preview_in_the_db_it_stays_ambiguous(self):
        for none in (None, (), (None, None), ("", " ")):
            with self.subTest(preview=none):
                self.assertEqual(self.h(label(TEXT, TITLE, SUMMARY), none), "ambiguous")

    def test_anything_but_the_exact_preview_stays_ambiguous(self):
        for name, parts in {
                "another message's preview": (TEXT, "Other title", "Other summary"),
                "another title": (TEXT, "Other title", SUMMARY),
                "another summary": (TEXT, TITLE, "Other summary"),
                "extra text after it": (TEXT, TITLE, SUMMARY, "and more"),
                "extra text joined to it": (TEXT, TITLE, SUMMARY + " more"),
                "extra text before it": (TEXT, "and more", TITLE, SUMMARY),
                "the title alone": (TEXT, TITLE),
                "the summary alone": (TEXT, SUMMARY),
                "the other order": (TEXT, SUMMARY, TITLE),
                "another separator": (TEXT, TITLE + ": " + SUMMARY),
                "a longer message": (TEXT, "but call first", TITLE, SUMMARY),
                "twice": (TEXT, TITLE, SUMMARY, TITLE, SUMMARY)}.items():
            with self.subTest(name):
                self.assertEqual(self.h(label(*parts)), "ambiguous")

    def test_a_longer_message_this_text_starts_or_ends_is_not_whole(self):
        self.assertIsNone(self.h(label(TEXT + " today", TITLE, SUMMARY)))
        self.assertEqual(self.h(label("Hi", TEXT, TITLE, SUMMARY)), "ambiguous")

    def test_the_minute_the_middle_and_the_last_time_rules_stay(self):
        good = (TEXT, TITLE, SUMMARY)
        self.assertIsNone(self.h(label(*good, time="12:35 PM")))
        self.assertEqual(self.h(label(*good, middle="December 29, at ")), "ambiguous")
        self.assertEqual(self.h(label(*good), today=False), "ambiguous")
        self.assertEqual(self.h(label(*good, tail=", Sent 1:00 PM")), "ambiguous")

    def test_a_wrong_minute_is_refused_when_the_title_holds_the_right_one(self):
        title = "Doors 12:34 PM"
        self.assertNotEqual(self.h(label(TEXT, title, SUMMARY, time="12:35 PM"),
                                   (title, SUMMARY)), "whole")


class LinkPrefixTest(unittest.TestCase):
    """The label of a message with a preview starts with six more characters than its chat's
    plain ones: 20 for 14 outgoing, 15 for 9 incoming (three messages, 2026-12-30). The word of
    4 letters is the second part: comma spaces at 12 and 18 (outgoing)."""

    OUT, IN = "q" * 12 + ", ", "q" * 7 + ", "
    WORD = "Abcd, "

    def h(self, pre, *parts, preview=(TITLE, SUMMARY), today=True, middle="", **kw):
        return contents.holds(label(*(parts or (TEXT, TITLE, SUMMARY)), pre=pre, middle=middle, **kw),
                              TEXT, NOON, today, preview)

    def test_the_three_measured_labels_read_whole(self):
        long = ("T" * 67, "S" * 107)
        self.assertEqual((len(self.OUT + self.WORD), len(self.IN + self.WORD)), (20, 15))
        self.assertEqual(self.h(self.OUT + self.WORD, TEXT, *long, preview=long), "whole")
        self.assertEqual(self.h(self.IN + self.WORD, TEXT, TITLE, preview=(TITLE, None),
                                today=False, middle="December 9, at "), "whole")
        self.assertEqual(self.h(self.IN + self.WORD, today=False, middle="December 29, at "),
                         "whole")

    def test_a_plain_prefix_reads_as_before(self):
        for pre in (self.OUT, self.IN):
            with self.subTest(len(pre)):
                self.assertEqual(self.h(pre), "whole")
                self.assertEqual(self.h(pre, TEXT, preview=None), "whole")

    def test_any_other_extra_part_stays_ambiguous(self):
        for name, pre in {"three letters": "Abc, ", "five letters": "Abcde, ", "a digit": "Abc1, ",
                          "an underscore": "Abc_, ", "two words": "Ab c, ", "a dot": "Abc., ",
                          "nothing": ", ", "two extra parts": "Abcd, Abcd, ",
                          "a part before the word": "qq, Abcd, ", "a part after it": "Abcd, qq, ",
                          "a longer word": "qqqqqq, "}.items():
            with self.subTest(name):
                self.assertEqual(self.h(self.IN + pre), "ambiguous")

    def test_the_word_before_the_prefix_or_with_no_prefix_is_not_it(self):
        for pre in (self.WORD + self.IN, self.WORD + self.OUT, ", " + self.WORD):
            with self.subTest(pre):
                self.assertEqual(self.h(pre), "ambiguous")
        # as the first part it is itself a plain prefix, read by the first comma space as before
        self.assertEqual(self.h(self.WORD), "whole")

    def test_a_message_without_a_preview_never_reads_with_it(self):
        for none in (None, (None, None)):
            with self.subTest(preview=none):
                self.assertEqual(self.h(self.IN + self.WORD, TEXT, preview=none), "ambiguous")
                self.assertEqual(self.h(self.IN + self.WORD, preview=none), "ambiguous")

    def test_the_preview_must_stand_in_the_label_exactly(self):
        for name, parts in {"none shown": (TEXT,), "another": (TEXT, "Other title", SUMMARY),
                            "the title alone": (TEXT, TITLE),
                            "one more part": (TEXT, TITLE, SUMMARY, "and more")}.items():
            with self.subTest(name):
                self.assertEqual(self.h(self.IN + self.WORD, *parts), "ambiguous")

    def test_the_minute_the_middle_and_the_last_time_rules_stay(self):
        pre = self.IN + self.WORD
        self.assertIsNone(self.h(pre, time="12:35 PM"))
        self.assertEqual(self.h(pre, middle="December 29, at "), "ambiguous")
        self.assertEqual(self.h(pre, today=False), "ambiguous")
        self.assertEqual(self.h(pre, tail=", Sent 1:00 PM"), "ambiguous")


M = msgs((False, "Hello"), (True, "Yes, at the lift"), (False, "Great"), (True, TEXT))


class CheckPreviewTest(unittest.TestCase):
    def go(self, screen_text, preview=(TITLE, SUMMARY), me=True, ts=0):
        screen = M[:3] + [(me, M[3][1] + ts, screen_text)]
        rows = tail_rows(M)
        rows[0] = rows[0] + (preview,)
        return checked(chat_tree(screen), M, rows=rows)

    def test_the_chat_matches_with_the_newest_messages_preview(self):
        r = self.go(", ".join((TEXT, TITLE, SUMMARY)))
        self.assertEqual((r["result"], r["matched"]), ("match", 4))

    def test_the_chat_matches_when_one_more_word_stands_after_the_prefix(self):
        whole = ", ".join((TEXT, TITLE, SUMMARY))
        for preview, result in (((TITLE, SUMMARY), "match"), ((TITLE, "Other"), "unavailable")):
            with self.subTest(result):
                snap = chat_tree(M[:3] + [(True, M[3][1], whole)])
                bubble = next(e for e in snap["elements"] if whole in str(e.get("desc")))
                bubble["desc"] = bubble["desc"].replace(TEXT, "Abcd, " + TEXT)
                rows = tail_rows(M)
                rows[0] = rows[0] + (preview,)
                self.assertEqual(checked(snap, M, rows=rows)["result"], result)

    def test_another_preview_is_text_ambiguous(self):
        r = self.go(", ".join((TEXT, TITLE, "Other summary")))
        self.assertEqual((r["result"], r["reason"], r["matched"]),
                         ("unavailable", "text_ambiguous", 3))

    def test_the_wrong_side_or_minute_never_matches(self):
        whole = ", ".join((TEXT, TITLE, SUMMARY))
        for kw in ({"me": False}, {"ts": 60}):
            with self.subTest(kw):
                self.assertEqual(self.go(whole, **kw)["result"], "mismatch")

    def test_a_chat_left_scrolled_up_below_a_preview_message_is_not_at_newest(self):
        screen = M[:3] + [(True, M[3][1], ", ".join((TEXT, TITLE, SUMMARY)))]
        db = M + [(False, M[3][1] + 300, "Newest one")]
        rows = tail_rows(db)
        rows[1] = rows[1] + ((TITLE, SUMMARY),)
        self.assertEqual(checked(chat_tree(screen), db, rows=rows)["result"], "not_at_newest")


class TailPreviewTest(TailCase):
    """status.recent_tail: which preview the DB holds for a message."""

    def rows(self, items, media=(TITLE,), mtype=7, drop=None):
        db = self.db([(1, 1, 1, T0, "other"), (2, 1, 1, T0 + 60, TEXT)], types={2: mtype})
        con = sqlite3.connect(db)
        for t in media:
            con.execute("INSERT INTO ZWAMEDIAITEM (ZMESSAGE, ZTITLE) VALUES (2, ?)", (t,))
        for m, t, s in items:
            con.execute("INSERT INTO ZWAMESSAGEDATAITEM (ZMESSAGE, ZTITLE, ZSUMMARY)"
                        " VALUES (?, ?, ?)", (m, t, s))
        if drop:
            con.execute("DROP TABLE " + drop)
        con.commit()
        con.close()
        return status.recent_tail(db, 1, 5)

    BARE = [(True, T0 + 60, "text", TEXT), (True, T0, "text", "other")]

    def test_the_messages_own_preview_is_a_fifth_field(self):
        # as measured: two links, two data items, only one of them with a title and a summary
        got = self.rows([(2, TITLE, SUMMARY), (2, None, None), (1, "Other", "Other")])
        self.assertEqual(got, [self.BARE[0] + ((TITLE, SUMMARY),), self.BARE[1]])

    def test_no_summary(self):
        self.assertEqual(self.rows([(2, TITLE, None)])[0][4], (TITLE, None))

    def test_a_preview_that_cannot_be_told_is_left_out(self):
        one = [(2, TITLE, SUMMARY)]
        for name, kw in {"another message's": dict(items=[(1, TITLE, SUMMARY)]),
                         "two previews": dict(items=one + [(2, "Second", None)]),
                         "the titles differ": dict(items=one, media=("Other",)),
                         "no media row": dict(items=one, media=()),
                         "no title": dict(items=[(2, None, SUMMARY)], media=(None,)),
                         "a summary that is not text": dict(items=[(2, TITLE, b"Planted")]),
                         "an empty summary that is not text": dict(items=[(2, TITLE, b"")]),
                         "a title that is not text": dict(items=[(2, b"Planted", SUMMARY)],
                                                          media=(b"Planted",)),
                         "a plain text row": dict(items=one, mtype=0),
                         "no data item table": dict(items=one, drop="ZWAMESSAGEDATAITEM"),
                         "no media table": dict(items=one, drop="ZWAMEDIAITEM")}.items():
            with self.subTest(name):
                self.assertEqual(self.rows(**kw), self.BARE)
            self.tearDown()
            self.setUp()


class MeasurePreviewTest(unittest.TestCase):
    """The measure block shows the preview's make-up in the label, label-free."""

    def block(self, *parts, preview=(TITLE, SUMMARY)):
        snap = chat_tree(M[:3] + [(True, M[3][1], ", ".join((TEXT,) + parts))])
        rows = tail_rows(M)
        if preview:
            rows[0] = rows[0] + (preview,)
        return measure.build(snap, ph.rcpt(), rows)

    def one(self, *parts, **kw):
        p = self.block(*parts, **kw)["grammar"]["messages"][0]["preview"]
        self.assertEqual(p["columns"], ["el", "parts", "gaps", "left"])
        self.assertEqual((p["title_len"], p["summary_len"]), (len(TITLE), len(SUMMARY)))
        self.assertEqual(len(p["holders"]), 1)
        return p["holders"][0][1:]

    def test_title_and_summary_in_order_with_their_separators(self):
        # the last gap is the comma space and the fixture's earlier-date middle ("March 7, at ")
        self.assertEqual(self.one(TITLE, SUMMARY),
                         [[["title", 2, len(TITLE)],
                           ["summary", 4 + len(TITLE), len(SUMMARY)]],
                          [[2, "comma_space"], [2, "comma_space"], [14, "comma_space"]], 18])

    def test_the_other_order_and_a_part_not_there_show(self):
        parts, gaps, _ = self.one(SUMMARY, TITLE)
        self.assertEqual([p[0] for p in parts], ["summary", "title"])
        parts, gaps, left = self.one("unknown words", SUMMARY)
        self.assertEqual([p[0] for p in parts], ["summary"])
        self.assertEqual((gaps[0], left), ([17, "comma_space"], 31))

    def test_a_title_that_holds_a_time_does_not_end_the_preview(self):
        title = "Open 9:30, daily"
        p = self.block(title, SUMMARY, preview=(title, SUMMARY))
        h = p["grammar"]["messages"][0]["preview"]["holders"][0]
        self.assertEqual([x[0] for x in h[1]], ["title", "summary"])
        self.assertEqual(h[3], 18)

    def test_the_prefix_shows_how_many_comma_spaces_and_where(self):
        snap = chat_tree(M)
        bubble = next(e for e in snap["elements"] if TEXT in str(e.get("desc")))
        for more, want in (("", [1, [12]]), ("Abcd, ", [2, [12, 18]]),
                           ("a, " * 12, [13, [12, 15, 18, 21, 24, 27, 30, 33]])):
            with self.subTest(want):
                was = bubble["desc"]
                bubble["desc"] = was.replace(TEXT, more + TEXT)
                g = measure.build(snap, ph.rcpt(), tail_rows(M))["grammar"]
                bubble["desc"] = was
                row = dict(zip(g["holder_columns"], g["messages"][0]["holders"][0]))
                self.assertEqual(row["before_commas"], want)
                self.assertIs(row["in_column"], True)

    def test_no_preview_in_the_db_no_block(self):
        self.assertNotIn("preview", self.block(TITLE, preview=None)["grammar"]["messages"][0])

    def test_no_text_in_the_block(self):
        blob = json.dumps(self.block(TITLE, SUMMARY)).lower()
        for secret in (TITLE, SUMMARY, TEXT, "planted", "example"):
            self.assertNotIn(secret.lower(), blob)


if __name__ == "__main__":
    unittest.main()
