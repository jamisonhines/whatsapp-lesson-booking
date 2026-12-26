"""I1-lid-b (Reviewer, v1-send-s2 @lid round): the clash check holds the recipient's header
against every name another chat could be shown under, not the one name per source the board
picks to display.

The board's display rules truncate (clean_push caps an address-book name at 60 characters,
clean_name at 100) and keep one row per contact (the first non-empty ZFULLNAME or ZDISPLAYNAME
by Z_PK). Both are right for display and wrong for a safety comparison: WhatsApp's header may
show the full name, or any of the contact's rows. So the clash set carries, for every other
chat, every name from every row of every source, untruncated, plus the board's capped forms,
plus every number. What the board displays does not change."""
from __future__ import annotations

import json
import unittest

import sender_helpers as ph
from sender import status
from test_sender_flow import keys, names, wa_tree
from test_sender_lid import LID_O, NUM_ONLY, PHONE_O, DbCase
from test_sender_same_name import Agent, RealLookupOps, assert_contents_decides

# 64 characters: a ski school's descriptive label (dates, lodging, group, lessons).
LONG = "Nika Client Feb 10-15 Zermatt Loft 2 kids snowboard lessons 10am"
assert len(LONG) == 64, len(LONG)
R = {1: (ph.JID, ph.HEADER)}


class FullLengthNamesTest(DbCase):
    def test_e1_a_long_address_book_name_equal_to_the_recipients_saved_name(self):
        # P1: the board cuts O's book name at 60, but WhatsApp shows all 64 characters.
        chats = {1: (ph.JID, LONG), 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, book=[(LID_O, LONG, None)]), "name_not_unique")

    def test_a_long_lid_display_name_and_a_long_push_name_count_in_full(self):
        # Push names are capped at 60 by WhatsApp, but the DB value is compared as written.
        chats = {1: (ph.JID, LONG), 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, lid_accounts=[(LID_O, None, LONG)]),
                         "name_not_unique")
        self.assertEqual(self.refused(chats, pushes=[(2, LONG)]), "name_not_unique")
        self.assertEqual(self.refused({1: (ph.JID, LONG), 2: (PHONE_O, None)},
                                      profile_pushes=[(PHONE_O, LONG)]), "name_not_unique")

    def test_a_name_past_the_100_character_cut_counts_in_full_and_cut(self):
        long120 = (LONG + " Zermatt ski pass and rental for the whole family please")[:120]
        assert len(long120) == 120
        # R's header is its saved name cut at 100 (the board's clean_name); O's book name is the
        # same 120 characters. Under the old 60 cut the two never met.
        chats = {1: (ph.JID, long120), 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, book=[(LID_O, long120, None)]), "name_not_unique")
        # O's own partner name past 100 characters: its cut form is R's header.
        chats = {1: (ph.JID, long120), 2: (PHONE_O, long120[:100] + " another tail")}
        self.assertEqual(self.refused(chats), "name_not_unique")

    def test_a_name_that_reads_as_the_header_only_when_whole(self):
        # R's header: 100 characters, no spaces. O's book name: the same letters with spaces
        # between the words, 119 characters. Whole, it reads the same as R's header (_name_key
        # ignores spacing); any cut of it does not. Only the whole name catches it.
        header = "NikaClient" * 10
        book = " ".join(["Nika Client"] * 10)
        assert len(header) == 100 and len(book) == 119
        chats = {1: (ph.JID, header), 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, book=[(LID_O, book, None)]), "name_not_unique")
        self.assertEqual(self.refused(chats, pushes=[(2, book)]), "name_not_unique")

    def test_the_boards_60_character_cut_still_counts(self):
        # P1b: R's saved name is exactly the first 60 characters of O's book name: the board
        # shows O under that cut, so it is one of O's names too.
        chats = {1: (ph.JID, LONG[:60]), 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, book=[(LID_O, LONG, None)]), "name_not_unique")

    def test_names_that_differ_only_past_the_cut_are_different_names(self):
        # Same first 60 characters, different ending: WhatsApp shows two different headers.
        other = LONG[:62] + "pm"
        assert other[:60] == LONG[:60] and other != LONG
        chats = {1: (ph.JID, LONG), 2: (LID_O, NUM_ONLY)}
        r = self.lookup(chats, book=[(LID_O, other, None)], lid_accounts=[(LID_O, None, other)],
                        pushes=[(2, other)])
        self.assertEqual(r["header_name"], LONG)

    def test_the_board_still_displays_the_60_character_cut(self):
        from board import reader
        home = self.home()
        db = ph.make_db(home, [], chats={2: (LID_O, NUM_ONLY)}, book=[(LID_O, LONG, None)])
        src = reader.NameSources(db.parent, ttl=0).refresh()
        self.assertEqual(reader.contact_name(NUM_ONLY, LID_O, (), src), (LONG[:60], False))


class EveryRowTest(DbCase):
    def test_e2_a_second_address_book_row_for_the_same_lid(self):
        # P2: the board shows the first row ("Eka Other"); WhatsApp may show the second.
        chats = {**R, 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, book=[(LID_O, "Eka Other", None),
                                                   (LID_O, ph.HEADER, None)]), "name_not_unique")

    def test_a_second_lid_account_row(self):
        # P2b.
        chats = {**R, 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, lid_accounts=[(LID_O, None, "Eka Other"),
                                                           (LID_O, None, ph.HEADER)]),
                         "name_not_unique")

    def test_a_contact_with_three_names(self):
        for i in range(3):
            with self.subTest(clash_on_row=i + 1):
                rows = [(LID_O, n, None) for n in ("Eka One", "Eka Two", "Eka Three")]
                rows[i] = (LID_O, ph.HEADER, None)
                self.assertEqual(self.refused({**R, 2: (LID_O, NUM_ONLY)}, book=rows),
                                 "name_not_unique")
                lids = [(LID_O, None, n) for n in ("Ana One", "Ana Two", "Ana Three")]
                lids[i] = (LID_O, None, ph.HEADER)
                self.assertEqual(self.refused({**R, 2: (LID_O, NUM_ONLY)}, lid_accounts=lids),
                                 "name_not_unique")

    def test_a_name_on_a_row_the_display_logic_skips_behind_a_phone_only_row(self):
        # Row 1 gives the board its number, row 2 its name: and a third row's name is skipped.
        chats = {**R, 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, book=[(LID_O, None, "+999599112233"),
                                                   (LID_O, "Eka Other", None),
                                                   (LID_O, ph.HEADER, "+999599112244")]),
                         "name_not_unique")

    def test_a_number_on_a_row_the_display_logic_skips(self):
        # R is unsaved (its header is its number); O's second LID row carries R's number.
        chats = {1: (ph.JID, None), 2: (LID_O, None)}
        self.assertEqual(self.refused(chats, lid_accounts=[(LID_O, "+999599112233", None),
                                                           (LID_O, "+" + ph.DIGITS, None)]),
                         "name_not_unique")
        self.assertEqual(self.refused(chats, book=[(LID_O, "Eka Other", "+999599112233"),
                                                   (LID_O, None, "+" + ph.DIGITS)]),
                         "name_not_unique")

    def test_every_row_that_differs_still_passes(self):
        chats = {**R, 2: (LID_O, NUM_ONLY)}
        r = self.lookup(chats, book=[(LID_O, "Eka One", None), (LID_O, "Eka Two", None)],
                        lid_accounts=[(LID_O, "+999599112233", "Ana One"),
                                      (LID_O, "+999599112233", "Ana Two")])
        self.assertEqual(r, ph.rcpt())


class OpenShowing(RealLookupOps):
    """The real lookup; the fake WhatsApp has the other chat open, showing `shown`."""

    def __init__(self, home, shown, **kw):
        super().__init__(home, open=True, **kw)
        self.shown = shown

    def ax_snapshot(self):
        self.calls.append("ax_snapshot")
        return wa_tree(self.value, bool(self.model), header=self.shown)


class FullNamesEndToEndTest(Agent):
    """The Reviewer's two presses (E1, E2): O is open, WhatsApp shows the name the board did
    not pick, the job is for R. Nothing may be typed or pressed."""

    def assert_refused_before_anything(self, ops, res):
        assert_contents_decides(self, ops, res)
        self.assertEqual(ops.urls, [])
        blob = json.dumps(res)
        for secret in (LONG, ph.HEADER, ph.DIGITS, LID_O):
            self.assertNotIn(secret, blob)

    def test_e1_long_address_book_name_o_open(self):
        ph.make_db(self.home, [], chats={1: (ph.JID, LONG), 2: (LID_O, NUM_ONLY)},
                   book=[(LID_O, LONG, None)])
        ops = OpenShowing(self.home, LONG)
        self.assert_refused_before_anything(ops, self.handle(ops, ph.JID))

    def test_e2_second_address_book_row_o_open(self):
        ph.make_db(self.home, [], chats={1: (ph.JID, ph.HEADER), 2: (LID_O, NUM_ONLY)},
                   book=[(LID_O, "Eka Other", None), (LID_O, ph.HEADER, None)])
        ops = OpenShowing(self.home, ph.HEADER)
        self.assert_refused_before_anything(ops, self.handle(ops, ph.JID))

    def test_e2b_second_lid_row_o_open(self):
        ph.make_db(self.home, [], chats={1: (ph.JID, ph.HEADER), 2: (LID_O, NUM_ONLY)},
                   lid_accounts=[(LID_O, None, "Eka Other"), (LID_O, None, ph.HEADER)])
        ops = OpenShowing(self.home, ph.HEADER)
        self.assert_refused_before_anything(ops, self.handle(ops, ph.JID))

    def test_a_long_saved_name_with_no_lookalike_still_sends(self):
        ph.make_db(self.home, [], chats={1: (ph.JID, LONG), 2: (LID_O, NUM_ONLY)},
                   book=[(LID_O, LONG[:62] + "pm", None)])
        ops = OpenShowing(self.home, LONG)
        res = self.handle(ops, ph.JID)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("sent", "ok", True), res)


if __name__ == "__main__":
    unittest.main()
