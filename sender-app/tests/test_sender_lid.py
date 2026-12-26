"""I1-lid (Reviewer, v1-send-s2 fix round 2) and send to @lid chats (D-2026-10-23-14).

Every chat's possible header names come from the board's own name rules (board/reader.py:
contact_name and NameSources): the partner name, the address-book name (ContactsV2.sqlite),
the client's push names (incoming ZWAMESSAGE.ZPUSHNAME, ZWAPROFILEPUSHNAME), the LID display
name and the numbers (the JID's, LID.sqlite's). The clash check holds the recipient's header
against every one of them, for every other chat. A chat whose header cannot be told at all, or
a name source that cannot be read, refuses the job; nothing is skipped.

The recipient's header is the board's contact_name for its row. A saved, address-book or
number header is sent to; a push-name header (shown "~Name" by the board) is refused
`header_push_name` until the S6 dry run shows what WhatsApp's header holds; anything else that
cannot be told is refused `header_unknown`. An @lid chat is never opened by URL."""
from __future__ import annotations

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

import sender_helpers as ph
from sender import common, job, status
from test_sender_flow import keys, names, wa_tree
from test_sender_same_name import Agent, RealLookupOps, assert_contents_decides

LID_O = "100000000000002@lid"
LID_R = "100000000000009@lid"
PHONE_O = "15550001111@s.whatsapp.net"
NUM_ONLY = "+999 599 11 22 33"


class DbCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.n = 0

    def tearDown(self):
        self._tmp.cleanup()

    def home(self):
        self.n += 1
        h = Path(self._tmp.name) / f"h{self.n}"
        common.app_support(h).mkdir(parents=True)
        return h

    def lookup(self, chats, jid=ph.JID, **sources):
        db = ph.make_db(self.home(), [], chats=chats, **sources)
        return status.lookup_chat(db, jid)

    def refused(self, chats, jid=ph.JID, **sources):
        """The refusal code, or "name_not_unique" (ph.lookup_outcome)."""
        r = ph.lookup_outcome(self.lookup, chats, jid, **sources)
        self.assertIsInstance(r, str, "neither refused nor marked not unique")
        return r


# ---- 1. I1-lid: every other chat is compared under every name it may be shown under ----

class OtherChatNameSourcesTest(DbCase):
    R = {1: (ph.JID, ph.HEADER)}

    def test_f2b_an_lid_chat_named_only_in_the_address_book(self):
        # The Reviewer's case: O's partner name is its number, its address-book name is R's.
        chats = {**self.R, 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, book=[(LID_O, ph.HEADER, None)]), "name_not_unique")

    def test_the_address_book_name_is_cleaned_like_the_board_cleans_it(self):
        for book in ("Nika​ Client‮", "  nika   CLIENT ", "Ｎika Client"):
            with self.subTest(book=book):
                chats = {**self.R, 2: (LID_O, NUM_ONLY)}
                self.assertEqual(self.refused(chats, book=[(LID_O, book, None)]),
                                 "name_not_unique")

    def test_an_address_book_name_behind_a_real_partner_name_still_counts(self):
        # The board shows the partner name, but WhatsApp may show the book name: both count.
        chats = {**self.R, 2: (LID_O, "Eka Partner")}
        self.assertEqual(self.refused(chats, book=[(LID_O, ph.HEADER, None)]), "name_not_unique")

    def test_a_push_name_on_the_other_chats_incoming_messages(self):
        chats = {**self.R, 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, pushes=[(2, ph.HEADER)]), "name_not_unique")

    def test_an_older_push_name_counts_too(self):
        chats = {**self.R, 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, pushes=[(2, ph.HEADER), (2, "Zura Newer Push")]),
                         "name_not_unique")

    def test_a_profile_push_name_of_an_unsaved_phone_chat(self):
        chats = {**self.R, 2: (PHONE_O, None)}
        self.assertEqual(self.refused(chats, profile_pushes=[(PHONE_O, ph.HEADER)]),
                         "name_not_unique")

    def test_the_lid_display_name(self):
        chats = {**self.R, 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, lid_accounts=[(LID_O, None, ph.HEADER)]),
                         "name_not_unique")

    def test_a_push_name_shown_with_a_tilde_and_a_saved_name_starting_with_one(self):
        # "~Nika Client" (a push name as the board shows it) reads as "Nika Client".
        chats = {1: (ph.JID, "~" + ph.HEADER), 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.refused(chats, pushes=[(2, ph.HEADER)]), "name_not_unique")
        self.assertTrue(status.names_clash("~ Nika Client", ph.HEADER, ph.DIGITS))

    def test_the_lid_accounts_number_is_one_of_its_names(self):
        # R is unsaved: its header is its number. O's number, from LID.sqlite, is R's number.
        chats = {1: (ph.JID, None), 2: (LID_O, None)}
        self.assertEqual(self.refused(chats, lid_accounts=[(LID_O, "+" + ph.DIGITS, None)]),
                         "name_not_unique")

    def test_the_address_books_number_is_one_of_its_names(self):
        chats = {1: (ph.JID, None), 2: (LID_O, None)}
        self.assertEqual(self.refused(chats, book=[(LID_O, None, "+" + ph.DIGITS)]),
                         "name_not_unique")

    def test_f2c_an_lid_chat_with_no_name_anywhere_refuses(self):
        for partner in (None, "", "   ", "‎"):
            with self.subTest(partner=partner):
                chats = {**self.R, 2: (LID_O, partner)}
                self.assertEqual(self.refused(chats), "name_unknown")

    def test_f2c_push_names_that_clean_to_nothing_are_no_name(self):
        chats = {**self.R, 2: (LID_O, None)}
        self.assertEqual(self.refused(chats, pushes=[(2, "‮⁦")],
                                      lid_accounts=[(LID_O, None, "  ")]), "name_unknown")

    def test_f2d_a_group_without_a_subject_makes_the_name_not_unique(self):
        # Was a refusal; brief 2026-10-25 REQ 2 (tests/test_sender_subjectless.py): the header
        # cannot be predicted, so it cannot be ruled out, but it no longer refuses.
        for partner in (None, "", " "):
            with self.subTest(partner=partner):
                chats = {**self.R, 2: ("120363000000000001@g.us", partner, 1)}
                self.assertEqual(self.refused(chats), "name_not_unique")

    def test_a_group_is_shown_under_its_subject_only(self):
        # A member's push name is not the group's header.
        chats = {**self.R, 2: ("120363000000000001@g.us", "Ski Group", 1)}
        r = self.lookup(chats, pushes=[(2, ph.HEADER)])
        self.assertEqual(r["header_name"], ph.HEADER)
        chats = {**self.R, 2: ("120363000000000001@g.us", ph.HEADER, 1)}
        self.assertEqual(self.refused(chats), "name_not_unique")

    def test_a_row_without_a_jid_and_no_name_refuses(self):
        self.assertEqual(self.refused({**self.R, 2: (None, None)}), "name_unknown")

    def test_an_lid_chat_with_only_a_number_and_no_lookalike_passes(self):
        chats = {**self.R, 2: (LID_O, NUM_ONLY)}
        self.assertEqual(self.lookup(chats), ph.rcpt())

    def test_other_names_from_every_source_that_differ_pass(self):
        chats = {**self.R, 2: (LID_O, NUM_ONLY), 3: (PHONE_O, None)}
        r = self.lookup(chats, pushes=[(2, "Giorgi")], profile_pushes=[(PHONE_O, "Mari")],
                        lid_accounts=[(LID_O, "+999599112233", "Ana Display")],
                        book=[(LID_O, "Levan Saved", "+999599112233")])
        self.assertEqual(r, ph.rcpt())


class NameSourceUnreadableTest(DbCase):
    def break_db(self, home, name, how):
        p = common.wa_db_path(home).parent / name
        if how == "missing":
            p.unlink()
        elif how == "garbage":
            p.write_bytes(b"not a database at all" * 10)
        elif how == "schema":
            p.unlink()
            con = sqlite3.connect(p)
            con.execute("CREATE TABLE ZWAZACCOUNT (Z_PK INTEGER PRIMARY KEY, ZOTHER VARCHAR)")
            con.execute("CREATE TABLE ZWAADDRESSBOOKCONTACT (Z_PK INTEGER PRIMARY KEY, ZOTHER VARCHAR)")
            con.commit()
            con.close()

    def test_a_missing_unreadable_or_changed_name_db_refuses(self):
        for name in ("LID.sqlite", "ContactsV2.sqlite"):
            for how in ("missing", "garbage", "schema"):
                with self.subTest(name=name, how=how):
                    home = self.home()
                    db = ph.make_db(home, [], chats={1: (ph.JID, ph.HEADER)})
                    self.break_db(home, name, how)
                    with self.assertRaises(status.ChatError) as e:
                        status.lookup_chat(db, ph.JID)
                    self.assertEqual(e.exception.code, "name_source_unavailable")

    def test_the_name_dbs_are_read_from_the_folder_given_not_the_snapshot_copy(self):
        # In snapshot mode the DB copy sits in a temp folder; the names stay next to WhatsApp's.
        home = self.home()
        db = ph.make_db(home, [], chats={1: (ph.JID, ph.HEADER), 2: (LID_O, NUM_ONLY)},
                        book=[(LID_O, ph.HEADER, None)])
        res = status.read_db(db, lambda p, prm: _raises(status.lookup_chat, p, ph.JID, prm,
                                                        names_dir=db.parent))[0]
        self.assertEqual(res, "name_not_unique")
        lone = Path(self._tmp.name) / "lone"
        lone.mkdir()
        import shutil
        shutil.copyfile(db, lone / db.name)
        self.assertEqual(_raises(status.lookup_chat, lone / db.name, ph.JID), "name_source_unavailable")

    def test_real_ops_reads_names_next_to_whatsapps_db(self):
        from sender import sender
        home = self.home()
        ph.make_db(home, [], chats={1: (ph.JID, ph.HEADER), 2: (LID_O, NUM_ONLY)},
                   book=[(LID_O, ph.HEADER, None)])
        self.assertEqual(_raises(sender.RealOps(home).lookup_chat, ph.JID), "name_not_unique")


class RealOpsSnapshotTest(DbCase):
    def test_a_snapshot_lookup_still_reads_the_names_next_to_whatsapps_db(self):
        from sender import sender
        home = self.home()
        ph.make_db(home, [], chats={1: (ph.JID, ph.HEADER), 2: (LID_O, NUM_ONLY)},
                   book=[(LID_O, ph.HEADER, None)])
        real = status.read_db

        def snapshot_only(db, fn, work_dir=None):  # the in-place open fails: the copy is read
            return status.via_snapshot(db, fn, work_dir), "snapshot"
        status.read_db = snapshot_only
        try:
            self.assertEqual(_raises(sender.RealOps(home).lookup_chat, ph.JID), "name_not_unique")
        finally:
            status.read_db = real


def _raises(fn, *a, **kw):
    return ph.lookup_outcome(fn, *a, **kw)


class LidEndToEndTest(Agent):
    """F2b end to end: O (@lid, address-book name "Nika Client") is open and shows that name;
    the job is for R, a phone chat saved as "Nika Client"."""

    def test_f2b_nothing_is_typed_or_pressed_into_the_open_lid_chat(self):
        ph.make_db(self.home, [], chats={1: (ph.JID, ph.HEADER), 2: (LID_O, NUM_ONLY)},
                   book=[(LID_O, ph.HEADER, None)])
        ops = RealLookupOps(self.home, open=True)
        res = self.handle(ops, ph.JID)
        assert_contents_decides(self, ops, res)
        self.assertEqual(ops.urls, [])
        blob = json.dumps(res)
        for secret in (ph.HEADER, ph.DIGITS, "999599112233", LID_O):
            self.assertNotIn(secret, blob)

    def test_an_unnamed_other_chat_stops_the_job_before_anything_is_typed(self):
        ph.make_db(self.home, [], chats={1: (ph.JID, ph.HEADER), 2: (LID_O, None)})
        ops = RealLookupOps(self.home, open=True)
        res = self.handle(ops, ph.JID)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "name_unknown", False))
        self.assertEqual(names(ops), ["lookup_chat"])

    def test_with_distinct_names_the_phone_chat_still_sends(self):
        ph.make_db(self.home, [], chats={1: (ph.JID, ph.HEADER), 2: (LID_O, NUM_ONLY)},
                   book=[(LID_O, "Levan Saved", None)])
        res = self.handle(RealLookupOps(self.home), ph.JID)
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)



# ---- 2. send to @lid chats: the recipient's header from the same sources, or a refusal ----

def parse_code(body):
    try:
        job.parse(json.dumps(body).encode(), body["send_id"])
    except job.JobError as e:
        return e.code
    return "accepted"


class LidJobTest(unittest.TestCase):
    def test_an_lid_job_is_accepted(self):
        self.assertEqual(parse_code(ph.job(jid=LID_R)), "accepted")
        self.assertEqual(job.parse(json.dumps(ph.job(jid=LID_R)).encode(), "41")["chat_jid"], LID_R)

    def test_groups_broadcasts_and_newsletters_are_still_not_one_to_one(self):
        for jid in ("120363000000000000@g.us", "status@broadcast", "120363000000000001@newsletter"):
            self.assertEqual(parse_code(ph.job(jid=jid)), "not_one_to_one", jid)

    def test_a_malformed_lid_jid_is_bad(self):
        for jid in ("@lid", "abc@lid", "0100000000000002@lid", "1234567@lid", "1" * 21 + "@lid",
                    LID_R + " ", LID_R + "\n", "+100000000000002@lid", "100000000000002@LID"):
            self.assertEqual(parse_code(ph.job(jid=jid)), "bad_jid", jid)

    def test_a_trailing_newline_never_passes_for_a_phone_jid_either(self):
        self.assertEqual(parse_code(ph.job(jid=ph.JID + "\n")), "bad_jid")
        with self.assertRaises(common.ConfigError):
            common.validate_config({"allow_jids": [ph.JID + "\n"]})

    def test_the_allowlist_may_name_an_lid_chat(self):
        self.assertEqual(common.validate_config({"allow_jids": [LID_R, ph.JID]}),
                         {"allow_jids": [LID_R, ph.JID]})
        for bad in (["abc@lid"], ["120363@g.us"], ["@lid"]):
            with self.assertRaises(common.ConfigError):
                common.validate_config({"allow_jids": bad})


class LidRecipientTest(DbCase):
    def test_a_partner_name(self):
        r = self.lookup({1: (LID_R, "Eka Partner")}, LID_R)
        self.assertEqual(r, {"chat_pk": 1, "header_name": "Eka Partner", "digits": None,
                             "url": False, "name_unique": True})

    def test_an_address_book_name_behind_a_number_only_partner(self):
        r = self.lookup({1: (LID_R, NUM_ONLY)}, LID_R, book=[(LID_R, "Levan\u200b Saved", None)],
                        pushes=[(1, "Levan push")], lid_accounts=[(LID_R, None, "Levan Display")])
        self.assertEqual((r["header_name"], r["digits"], r["url"]), ("Levan Saved", None, False))

    def test_a_number_only_chat_is_its_number_matched_on_the_digits(self):
        r = self.lookup({1: (LID_R, NUM_ONLY)}, LID_R)
        self.assertEqual(r, {"chat_pk": 1, "header_name": NUM_ONLY, "digits": "999599112233",
                             "url": False, "name_unique": True})
        r = self.lookup({1: (LID_R, NUM_ONLY)}, LID_R, lid_accounts=[(LID_R, "+999599112233", None)])
        self.assertEqual(r["digits"], "999599112233")

    def test_a_push_name_header_is_refused(self):
        self.assertEqual(self.refused({1: (LID_R, NUM_ONLY)}, LID_R, pushes=[(1, "Giorgi")]),
                         "header_push_name")
        self.assertEqual(self.refused({1: (LID_R, NUM_ONLY)}, LID_R,
                                      lid_accounts=[(LID_R, None, "Ana Display")]),
                         "header_push_name")
        self.assertEqual(self.refused({1: (LID_R, None)}, LID_R, pushes=[(1, "Giorgi")]),
                         "header_push_name")

    def test_an_unsaved_phone_chat_with_a_push_name_is_refused_too(self):
        self.assertEqual(self.refused({1: (ph.JID, None)}, ph.JID,
                                      profile_pushes=[(ph.JID, "Nika")]), "header_push_name")

    def test_numbers_that_disagree_are_refused(self):
        self.assertEqual(self.refused({1: (LID_R, NUM_ONLY)}, LID_R,
                                      lid_accounts=[(LID_R, "+999599000000", None)]),
                         "header_unknown")
        self.assertEqual(self.refused({1: (LID_R, NUM_ONLY)}, LID_R,
                                      book=[(LID_R, None, "+999599000000")]), "header_unknown")

    def test_no_name_and_no_usable_number_is_refused(self):
        for partner in (None, "", "  ", "+999 55", "\u200e"):
            with self.subTest(partner=partner):
                self.assertEqual(self.refused({1: (LID_R, partner)}, LID_R), "header_unknown")
        # A number in LID.sqlite alone: the board shows the JID then, not the number.
        self.assertEqual(self.refused({1: (LID_R, None)}, LID_R,
                                      lid_accounts=[(LID_R, "+999599112233", None)]),
                         "header_unknown")

    def test_its_phone_twin_under_the_same_name_is_a_clash(self):
        self.assertEqual(self.refused({1: (LID_R, NUM_ONLY), 2: (PHONE_O, "Nika Client")}, LID_R,
                                      book=[(LID_R, "Nika Client", None)]), "name_not_unique")

    def test_a_number_header_that_is_another_chats_number_is_a_clash(self):
        self.assertEqual(self.refused({1: (LID_R, "+1 555 000 1111"), 2: (PHONE_O, None)}, LID_R),
                         "name_not_unique")

    def test_a_phone_chat_keeps_its_digits_and_its_url(self):
        r = self.lookup({1: (ph.JID, ph.HEADER)})
        self.assertEqual(r, ph.rcpt())
        self.assertIs(r["url"], True)


class UrlFlagTest(unittest.TestCase):
    def test_the_chat_url_is_used_only_when_url_is_exactly_true(self):
        from test_sender_flow import Wa, run
        for rc in ({k: v for k, v in ph.rcpt().items() if k != "url"}, ph.rcpt(url="yes"),
                   ph.rcpt(url=1), ph.rcpt(url=False)):
            with self.subTest(rcpt=rc):
                ops = Wa(open=False, rows=0)
                run(ops, rcpt=rc)
                self.assertEqual(ops.urls, [])
        ops = Wa(open=False, rows=0)
        self.assertEqual(run(ops, rcpt=ph.rcpt())["state"], "sent")
        self.assertEqual(ops.urls, ["whatsapp://send?phone=" + ph.DIGITS])


def lid_list_tree():
    """Another chat is open; the recipient shows only as a chat-list row."""
    from test_sender_flow import list_only_tree
    return list_only_tree()


class LidSendEndToEndTest(Agent):
    """An @lid job through the agent, the real lookup over a fixture DB and a fake WhatsApp."""

    def test_an_open_lid_chat_is_sent_to_and_no_url_is_opened(self):
        ph.make_db(self.home, [], chats={1: (LID_R, NUM_ONLY), 2: (PHONE_O, "Taylor")},
                   book=[(LID_R, ph.HEADER, None)])
        ops = RealLookupOps(self.home, open=True)
        res = self.handle(ops, LID_R)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("sent", "ok", True), res)
        self.assertEqual(ops.urls, [])
        self.assertEqual(ops.sent_text, ph.TEXT)
        blob = json.dumps(res)
        for secret in (ph.HEADER, LID_R, "999599112233"):
            self.assertNotIn(secret, blob)

    def test_a_closed_lid_chat_is_opened_from_the_chat_list_never_by_url(self):
        ph.make_db(self.home, [], chats={1: (LID_R, ph.HEADER)})
        ops = RealLookupOps(self.home, open=False)
        res = self.handle(ops, LID_R)
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
        self.assertEqual(ops.urls, [])
        self.assertNotIn("open_url", names(ops))
        opened = next(s for s in res["steps"] if s["step"] == "open_chat")
        self.assertEqual(opened["how"], "press")
        self.assertEqual([r["rung"] for r in opened["routes"]], ["already_open", "frontmost", "press"])

    def test_a_closed_number_only_lid_chat_is_never_opened_by_its_number(self):
        # Its digits read as a phone number, but the chat URL would open the phone chat, which
        # the clash check never saw.
        ph.make_db(self.home, [], chats={1: (LID_R, NUM_ONLY)})

        class ListShowsTheNumber(RealLookupOps):
            def ax_snapshot(self_inner):
                from test_sender_flow import list_only_tree
                self_inner.calls.append("ax_snapshot")
                if self_inner.open:
                    return wa_tree(self_inner.value, bool(self_inner.model), header=NUM_ONLY)
                t = list_only_tree()
                t["elements"][1]["value"] = NUM_ONLY
                return t
        ops = ListShowsTheNumber(self.home, open=False)
        res = self.handle(ops, LID_R)
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
        self.assertEqual(ops.urls, [])
        self.assertNotIn("open_url", names(ops))

    def test_a_closed_lid_chat_not_in_the_list_fails_without_a_url(self):
        ph.make_db(self.home, [], chats={1: (LID_R, ph.HEADER)})
        ops = RealLookupOps(self.home, open=False, rows=0)
        res = self.handle(ops, LID_R)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "chat_not_open", False))
        self.assertEqual(ops.urls, [])
        self.assertEqual(keys(ops), [])

    def test_a_push_name_lid_chat_is_refused_before_anything_is_typed(self):
        ph.make_db(self.home, [], chats={1: (LID_R, NUM_ONLY)}, pushes=[(1, ph.HEADER)])
        ops = RealLookupOps(self.home, open=True)
        res = self.handle(ops, LID_R)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "header_push_name", False))
        self.assertEqual(names(ops), ["lookup_chat"])

    def test_an_lid_chat_open_under_another_name_is_not_pressed(self):
        # The recipient's header is "Eka Partner"; the open chat shows "Nika Client".
        ph.make_db(self.home, [], chats={1: (LID_R, "Eka Partner")})
        ops = RealLookupOps(self.home, open=True)
        res = self.handle(ops, LID_R)
        self.assertEqual((res["state"], res["pressed"]), ("failed", False))
        self.assertEqual(keys(ops), [])
        self.assertEqual(ops.urls, [])

if __name__ == "__main__":
    unittest.main()
