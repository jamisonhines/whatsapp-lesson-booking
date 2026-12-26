"""Real-data name check (brief 2026-10-25, REQ 2 and REQ 3).

REQ 2: a counted group row (ZSESSIONTYPE 1) with an empty or NULL subject may show a header the
sender cannot predict, so it cannot be ruled out as a clash. It no longer refuses name_unknown:
it makes the recipient's name not unique (name_unique False), the path a clash takes, so the
contents check is mandatory with no names-only fallback (D-2026-10-24-01).

REQ 3: every other counted row whose header cannot be told still refuses name_unknown.

The REAL lookup and the REAL DB tail over fixture DBs, a fake screen (BubbleWa)."""
from __future__ import annotations

import json
import unittest

import sender_helpers as ph
from sender import agent, common, sender, status
from test_sender_contents import M, BubbleWa
from test_sender_flow import keys, names, step
from test_sender_lid import LID_O, DbCase
from test_sender_same_name import Agent

R = {1: (ph.JID, ph.HEADER)}
EMPTY_GROUP = ("120363000000000071@g.us", "", 1)
NULL_GROUP = ("120363000000000072@g.us", None, 1)
LOOKS = ("contents", "contents_filled", "contents_press")


class SubjectlessGroupLookupTest(DbCase):
    def test_an_empty_or_null_subject_makes_the_name_not_unique_instead_of_refusing(self):
        for label, group in (("empty", EMPTY_GROUP), ("NULL", NULL_GROUP)):
            with self.subTest(subject=label):
                self.assertEqual(self.refused({**R, 2: group}), "name_not_unique")

    def test_a_subject_that_cleans_to_nothing_is_no_subject(self):
        for subject in (" ", "‎", "‮⁦"):
            with self.subTest(subject=subject):
                self.assertEqual(self.refused({**R, 2: (EMPTY_GROUP[0], subject, 1)}),
                                 "name_not_unique")

    def test_both_subjectless_groups_together(self):
        r = self.lookup({**R, 2: EMPTY_GROUP, 3: NULL_GROUP})
        self.assertEqual(r, ph.rcpt(name_unique=False))

    def test_a_named_group_does_not_touch_the_flag(self):
        self.assertEqual(self.lookup({**R, 2: (EMPTY_GROUP[0], "Ski Group", 1)}), ph.rcpt())

    def test_a_subjectless_group_does_not_hide_another_rows_unknown_header(self):
        # Order does not matter: an unnamed @lid chat refuses whether it comes before or after.
        for chats in ({**R, 2: EMPTY_GROUP, 3: (LID_O, None)},
                      {**R, 2: (LID_O, None), 3: EMPTY_GROUP}):
            with self.subTest(chats=sorted(chats)):
                self.assertEqual(self.refused(chats), "name_unknown")

    def test_a_removed_subjectless_group_counts_for_nothing(self):
        self.assertEqual(self.lookup({**R, 2: (EMPTY_GROUP[0], "", 1, 1)}), ph.rcpt())

    def test_a_group_recipient_without_a_subject_is_still_header_unknown(self):
        # The recipient itself is not "another chat": its own header must be told.
        with self.assertRaises(status.ChatError) as e:
            self.lookup({**R, 2: EMPTY_GROUP}, jid=EMPTY_GROUP[0])
        self.assertEqual(e.exception.code, "header_unknown")


class StillRefusedTest(DbCase):
    """REQ 3: every other counted row whose header cannot be told still refuses."""

    SHAPES = {
        "broadcast list, type 2": ("1700000000@broadcast", None, 2),
        "broadcast list, type 2, empty name": ("1700000000@broadcast", "", 2),
        "@lid 1:1 with no name source": (LID_O, None, 0),
        "phone-less row, no JID": (None, None, 0),
        "type 4 group without a subject": ("120363000000000073@g.us", "", 4),
        "type 3 status-like row": ("100000000000003@lid.status", None, 3),
        "newsletter": ("120363000000000009@newsletter", None, 5),
    }

    def test_unnamed_shapes_other_than_a_subjectless_group_refuse(self):
        for label, spec in self.SHAPES.items():
            with self.subTest(shape=label):
                self.assertEqual(self.refused({**R, 2: spec}), "name_unknown")
                self.assertEqual(self.refused({**R, 2: spec, 3: EMPTY_GROUP}), "name_unknown")


class SubjectlessNeedsAGroupJidTest(DbCase):
    """m4 (Dispatch ruling): the subjectless-group rule needs a group JID as well as
    ZSESSIONTYPE 1. Every real type 1 row is g.us (census 2026-10-25, 1,369 rows); a type 1 row
    under any other JID, or none, is an unproven shape and stays fail-safe: unnamed, it refuses
    name_unknown, as before the name-check round. A group JID is common.is_group's, the repo's
    one definition (review m1, Dispatch ruling 2026-10-26): a malformed JID that only ends
    "@g.us" (two "@", an empty user part) is unproven too."""

    JIDS = {
        "NULL JID": None,
        "phone JID": "15550001111@s.whatsapp.net",
        "@lid JID": "100000000000009@lid",
        "broadcast JID": "1700000000@broadcast",
        "no @ at all": "120363000000000071",
        "unknown kind": "120363000000000071@g.usx",
        "g.us not last": "120363000000000071@g.us@s.whatsapp.net",
        "two @, ending @g.us": "a@b@g.us",
        "two @, digits, ending @g.us": "x@120363000000000071@g.us",
        "empty user part": "@g.us",
        "letters before @g.us": "group@g.us",
    }

    def test_a_type_1_row_without_a_group_jid_and_no_subject_refuses(self):
        for label, jid in self.JIDS.items():
            for subject in ("", None):
                with self.subTest(jid=label, subject=subject):
                    self.assertEqual(self.refused({**R, 2: (jid, subject, 1)}), "name_unknown")

    # Review m2: a group JID is matched exactly. One differing only by capitals, by whitespace
    # at either end, or by a lookalike ending is not a group JID, so it refuses too. The code was
    # right; these pin it against a loosened comparison.
    NEAR_GROUP_JIDS = {
        "capitals": "120363000000000071@G.US",
        "mixed capitals": "120363000000000071@g.US",
        "leading space": " 120363000000000071@g.us",
        "trailing space": "120363000000000071@g.us ",
        "trailing newline": "120363000000000071@g.us\n",
        "leading tab": "\t120363000000000071@g.us",
        "suffix after g.us": "120363000000000071@g.us.evil",
        "prefix before g.us": "120363000000000071@evil.g.us",
    }

    def test_a_jid_only_resembling_a_group_jid_refuses(self):
        for label, jid in self.NEAR_GROUP_JIDS.items():
            for subject in ("", None):
                with self.subTest(jid=label, subject=subject):
                    self.assertEqual(self.refused({**R, 2: (jid, subject, 1)}), "name_unknown")

    def test_the_same_rows_under_a_group_jid_only_make_the_name_not_unique(self):
        for subject in ("", None):
            with self.subTest(subject=subject):
                self.assertEqual(self.refused({**R, 2: ("120363000000000071@g.us", subject, 1)}),
                                 "name_not_unique")
                self.assertEqual(self.lookup({**R, 2: ("120363000000000071@g.us", subject, 1)}),
                                 ph.rcpt(name_unique=False))

    def test_the_census_counts_them_as_refusing_not_as_subjectless_groups(self):
        db = ph.make_db(self.home(), [], chats={
            **R, 2: (None, None, 1), 3: ("15550001111@s.whatsapp.net", "", 1),
            4: ("120363000000000071@g.us", "", 1), 5: ("a@b@g.us", "", 1), 6: ("@g.us", None, 1)})
        self.assertEqual(status.name_census(db),
                         {"name_unknown": {"1:none": 1, "1:s.whatsapp.net": 1, "1:g.us": 2},
                          "subjectless_groups": {"1:g.us": 1}})


def dry_job(jid=ph.JID):
    return dict(ph.job(jid=jid), dry=True)


class SubjectlessGroupSendPathTest(Agent):
    """REQ 2 (a), (b), (c) through agent.handle, the real lookup and the real DB tail."""

    def db(self, groups=(), photo=False):
        rows = [(10 + i, 1, me, ts, t) for i, (me, ts, t) in enumerate(M)]
        if photo:
            rows[-2] = rows[-2] + (1,)  # second newest is a photo (ZMESSAGETYPE 1)
        chats = dict(R)
        for i, g in enumerate(groups, start=2):
            chats[i] = g
        ph.make_db(self.home, rows, chats=chats)

    def ops(self):
        home = self.home

        class Real(BubbleWa):
            def lookup_chat(self, jid):
                self.calls.append(("lookup_chat", jid))
                return sender.RealOps(home).lookup_chat(jid)

            def recent_tail(self, chat_pk, n):
                self.calls.append(("recent_tail", chat_pk, n))
                return sender.RealOps(home).recent_tail(chat_pk, n)
        return Real(screen=M)

    def go(self, ops):
        body = dry_job()
        p = common.jobs_dir(self.home) / "job-41.json"
        p.write_text(json.dumps(body))
        return agent.handle(p, {"allow_jids": None}, ops, home=self.home,
                            now=lambda: ph.created_ts(body), sleep=lambda s: None)

    def test_a_plain_text_tail_runs_to_dry_stop_on_contents_matches(self):
        # (a)
        for label, groups in (("empty", [EMPTY_GROUP]), ("NULL", [NULL_GROUP]),
                              ("both", [EMPTY_GROUP, NULL_GROUP])):
            with self.subTest(groups=label):
                self.setUp()
                self.db(groups)
                res = self.go(self.ops())
                self.assertEqual((res["state"], res["code"], res["pressed"]),
                                 ("dry", "dry_stop", False), res)
                for name in LOOKS:
                    s = step(res, name)
                    self.assertEqual((s["code"], s["names_only"]), ("match", False), name)

    def test_a_photo_in_the_last_four_ends_contents_unavailable_with_no_names_only_pass(self):
        # (b)
        for label, groups in (("empty", [EMPTY_GROUP]), ("NULL", [NULL_GROUP])):
            with self.subTest(groups=label):
                self.setUp()
                self.db(groups, photo=True)
                ops = self.ops()
                res = self.go(ops)
                self.assertEqual((res["state"], res["code"], res["pressed"]),
                                 ("failed", "contents_unavailable", False), res)
                s = step(res, "contents")
                self.assertEqual((s["code"], s["reason"], s["names_only"]),
                                 ("unavailable", "non_text_tail", False))
                self.assertFalse(any(x.get("names_only") for x in res["steps"]))
                self.assertEqual(keys(ops), [])
                self.assertNotIn("set_text", names(ops))

    def test_without_a_subjectless_group_the_photo_tail_keeps_the_names_only_fallback(self):
        # (c): unchanged.
        self.db([("120363000000000074@g.us", "Ski Group", 1)], photo=True)
        res = self.go(self.ops())
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        for name in LOOKS:
            s = step(res, name)
            self.assertEqual((s["code"], s["reason"], s["names_only"]),
                             ("unavailable", "non_text_tail", True), name)


if __name__ == "__main__":
    unittest.main()
