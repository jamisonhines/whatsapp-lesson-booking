"""m-i and m-j (Reviewer, v1-send-s2 @lid round).

m-i: "every push name the client used counts" is pinned from both sides. The clashing push name
sits older and newer, first and last by name, and in the middle of three, so a regression to
any one pick (newest, oldest, first or last by name) goes red.

m-j: name sources the Reviewer found unread. Read now, because the board's reader already
reads those tables and columns (board/reader.py REQUIRED and NAME_DBS): an address-book or
LID.sqlite row matched by the chat's number (also with ZLID NULL), a group member's
ZCONTACTNAME and ZFIRSTNAME, a group member's push names, and ZWAPROFILEPUSHNAME under the
phone JID of any of the chat's numbers. A chat's numbers: its phone JID's, every LID.sqlite
and ContactsV2.sqlite row's, and a number-only partner name (the board's contact_phone).
Not read, S6 checklist instead: ZGIVENNAME, ZLASTNAME, ZBUSINESSNAME (ContactsV2.sqlite) and
ZUSERNAME (LID.sqlite): the board does not read them and no real schema dump of either file
is in the repo (only the hand-built fixtures)."""
from __future__ import annotations

import unittest

import sender_helpers as ph
from test_sender_lid import LID_O, NUM_ONLY, PHONE_O, DbCase

R = {1: (ph.JID, ph.HEADER)}
O_LID = {**R, 2: (LID_O, NUM_ONLY)}


class EveryPushNameBothWaysTest(DbCase):
    # make_db dates `pushes` in list order: the last one is the newest. ph.HEADER is
    # "Nika Client": "Ana ..." sorts before it, "Zura ..." after it.

    def test_older_and_last_by_name(self):
        self.assertEqual(self.refused(O_LID, pushes=[(2, ph.HEADER), (2, "Ana Newer")]),
                         "name_not_unique")

    def test_newer_and_first_by_name(self):
        self.assertEqual(self.refused(O_LID, pushes=[(2, "Zura Older"), (2, ph.HEADER)]),
                         "name_not_unique")

    def test_older_and_first_by_name(self):
        self.assertEqual(self.refused(O_LID, pushes=[(2, ph.HEADER), (2, "Zura Newer")]),
                         "name_not_unique")

    def test_newer_and_last_by_name(self):
        self.assertEqual(self.refused(O_LID, pushes=[(2, "Ana Older"), (2, ph.HEADER)]),
                         "name_not_unique")

    def test_the_middle_of_three_by_date_and_by_name(self):
        self.assertEqual(self.refused(O_LID, pushes=[(2, "Ana Oldest"), (2, ph.HEADER),
                                                     (2, "Zura Newest")]), "name_not_unique")
        self.assertEqual(self.refused(O_LID, pushes=[(2, "Zura Oldest"), (2, ph.HEADER),
                                                     (2, "Ana Newest")]), "name_not_unique")

    def test_every_profile_push_row_of_a_phone_chat(self):
        o = {**R, 2: (PHONE_O, None)}
        for i in range(3):
            with self.subTest(clash_on_row=i + 1):
                rows = [(PHONE_O, n) for n in ("Ana Push", "Mari Push", "Zura Push")]
                rows[i] = (PHONE_O, ph.HEADER)
                self.assertEqual(self.refused(o, profile_pushes=rows), "name_not_unique")

    def test_push_names_that_all_differ_pass(self):
        r = self.lookup(O_LID, pushes=[(2, "Ana Oldest"), (2, "Mari"), (2, "Zura Newest")])
        self.assertEqual(r, ph.rcpt())


PHONE_O_NUM = "+15550001111"
GROUP = "120363000000000001@g.us"


class NumberMatchedRowsTest(DbCase):
    def test_p3_a_book_row_by_number_only_for_a_phone_chat(self):
        chats = {**R, 2: (PHONE_O, "Eka Partner")}
        self.assertEqual(self.refused(chats, book=[(None, ph.HEADER, PHONE_O_NUM)]),
                         "name_not_unique")
        self.assertEqual(self.refused(chats, book=[(None, ph.HEADER, "+1 (555) 000-1111")]),
                         "name_not_unique")

    def test_p3b_a_book_row_by_number_only_for_an_lid_chats_lid_number(self):
        chats = {**R, 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, lid_accounts=[(LID_O, "+999599112244", None)],
                                      book=[(None, ph.HEADER, "+999599112244")]),
                         "name_not_unique")

    def test_a_book_row_by_the_number_in_a_number_only_partner_name(self):
        chats = {**R, 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, book=[(None, ph.HEADER, "999599112233")]),
                         "name_not_unique")

    def test_a_row_under_another_key_carrying_the_chats_number(self):
        # The phone chat's @lid twin has no chat row, but its LID display name and its
        # address-book row carry the phone chat's number.
        chats = {**R, 2: (PHONE_O, "Eka Partner")}
        self.assertEqual(self.refused(chats, lid_accounts=[(LID_O, PHONE_O_NUM, ph.HEADER)]),
                         "name_not_unique")
        self.assertEqual(self.refused(chats, book=[(LID_O, ph.HEADER, PHONE_O_NUM)]),
                         "name_not_unique")

    def test_rows_under_other_numbers_do_not_count(self):
        chats = {**R, 2: (PHONE_O, "Eka Partner")}
        r = self.lookup(chats, book=[(None, ph.HEADER, "+15550002222")],
                        lid_accounts=[(LID_O, "+15550002222", ph.HEADER)])
        self.assertEqual(r, ph.rcpt())


class GroupMemberNamesTest(DbCase):
    def chats(self, o_jid=LID_O):
        return {**R, 2: (o_jid, NUM_ONLY), 3: (GROUP, "Ski Group", 1)}

    def test_p4_a_group_members_contact_name_for_the_chats_jid(self):
        self.assertEqual(self.refused(self.chats(), members=[(3, LID_O, ph.HEADER, None)]),
                         "name_not_unique")

    def test_a_group_members_first_name(self):
        self.assertEqual(self.refused(self.chats(), members=[(3, LID_O, None, ph.HEADER)]),
                         "name_not_unique")

    def test_a_group_members_push_names(self):
        for i in range(3):
            with self.subTest(clash_on=i + 1):
                rows = [(3, LID_O, n) for n in ("Ana Push", "Mari Push", "Zura Push")]
                rows[i] = (3, LID_O, ph.HEADER)
                self.assertEqual(self.refused(self.chats(), member_pushes=rows),
                                 "name_not_unique")

    def test_member_names_under_the_phone_jid_of_the_chats_number(self):
        chats = self.chats()
        twin = "999599112233@s.whatsapp.net"
        self.assertEqual(self.refused(chats, members=[(3, twin, ph.HEADER, None)]),
                         "name_not_unique")
        self.assertEqual(self.refused(chats, member_pushes=[(3, twin, ph.HEADER)]),
                         "name_not_unique")

    def test_a_phone_chats_member_names(self):
        chats = {**R, 2: (PHONE_O, "Eka Partner"), 3: (GROUP, "Ski Group", 1)}
        self.assertEqual(self.refused(chats, members=[(3, PHONE_O, ph.HEADER, None)]),
                         "name_not_unique")

    def test_a_member_with_no_chat_of_its_own_does_not_count(self):
        r = self.lookup(self.chats(), members=[(3, "15559990000@s.whatsapp.net", ph.HEADER, None)],
                        member_pushes=[(3, "15559990000@s.whatsapp.net", ph.HEADER)])
        self.assertEqual(r, ph.rcpt())

    def test_member_names_that_differ_pass(self):
        r = self.lookup(self.chats(), members=[(3, LID_O, "Eka Member", "Eka")],
                        member_pushes=[(3, LID_O, "Eka Push")])
        self.assertEqual(r, ph.rcpt())


class ProfilePushByNumberTest(DbCase):
    def test_p8_a_profile_push_under_the_lid_chats_phone_jid(self):
        chats = {**R, 2: (LID_O, None)}
        self.assertEqual(self.refused(chats, lid_accounts=[(LID_O, "+999599112244", None)],
                                      profile_pushes=[("999599112244@s.whatsapp.net", ph.HEADER)]),
                         "name_not_unique")

    def test_a_profile_push_under_the_number_in_the_partner_name(self):
        chats = {**R, 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, profile_pushes=[("999599112233@s.whatsapp.net",
                                                              ph.HEADER)]), "name_not_unique")


class MemberColumnsTest(DbCase):
    DROPS = {("ZWAGROUPMEMBER", "ZMEMBERJID"): "Z_WAGroupMember_byMemberJIDIndex",
             ("ZWAGROUPMEMBER", "ZCONTACTNAME"): None,
             ("ZWAGROUPMEMBER", "ZFIRSTNAME"): None,
             ("ZWAMESSAGE", "ZGROUPMEMBER"): "ZWAMESSAGE_ZGROUPMEMBER_INDEX"}

    def test_a_db_without_a_member_column_fails_closed_as_a_schema_change(self):
        import sqlite3
        from sender import status
        for (table, col), index in self.DROPS.items():
            with self.subTest(column=f"{table}.{col}"):
                db = ph.make_db(self.home(), [], chats=R)
                con = sqlite3.connect(db)
                if index:
                    con.execute(f"DROP INDEX {index}")
                con.execute(f"ALTER TABLE {table} DROP COLUMN {col}")
                con.commit()
                con.close()
                with self.assertRaises(status.SchemaError) as e:
                    status.lookup_chat(db, ph.JID)
                self.assertEqual(str(e.exception), f"{table} lacks {col}")


if __name__ == "__main__":
    unittest.main()
