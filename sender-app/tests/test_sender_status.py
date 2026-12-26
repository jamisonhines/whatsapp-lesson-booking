"""Sender status and DB reads (ported from the probe's status tests): the recipient comes from
WhatsApp's own DB for the job's JID, the confirm needs the exact text in that very chat, and
the status file holds counts and flags only."""
from __future__ import annotations

import json
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path

import sender_helpers as ph
from sender import common, status

T = 1_800_000_000


class DbCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name) / "home"
        common.app_support(self.home).mkdir(parents=True)
        status._last_snapshot.update(t=0.0, counts=None)

    def tearDown(self):
        self._tmp.cleanup()


class LookupChatTest(DbCase):
    def test_header_and_digits_come_from_the_db(self):
        db = ph.make_db(self.home, [], chats={1: (ph.JID, "Nika From The DB"),
                                              2: ("15550001111@s.whatsapp.net", "Other")})
        self.assertEqual(status.lookup_chat(db, ph.JID),
                         {"chat_pk": 1, "header_name": "Nika From The DB", "digits": ph.DIGITS,
                          "url": True, "name_unique": True})
        self.assertEqual(status.lookup_chat(db, "15550001111@s.whatsapp.net"),
                         {"chat_pk": 2, "header_name": "Other", "digits": "15550001111",
                          "url": True, "name_unique": True})

    def test_a_chat_without_a_saved_name_is_matched_by_its_number(self):
        for i, name in enumerate((None, "", "   ")):
            with self.subTest(name=name):
                home = self.home / str(i)
                db = ph.make_db(home, [], chats={1: (ph.JID, name)})
                self.assertEqual(status.lookup_chat(db, ph.JID)["header_name"], "+" + ph.DIGITS)

    def test_unknown_or_ambiguous_chat_is_refused(self):
        db = ph.make_db(self.home, [], chats={1: (ph.JID, "A"), 2: (ph.JID, "B")})
        with self.assertRaises(status.ChatError) as e:
            status.lookup_chat(db, ph.JID)
        self.assertEqual(e.exception.code, "chat_ambiguous")
        with self.assertRaises(status.ChatError) as e:
            status.lookup_chat(db, "15550001111@s.whatsapp.net")
        self.assertEqual(e.exception.code, "chat_not_found")

    def test_lookup_through_read_db_falls_back_to_a_snapshot(self):
        db = ph.make_db(self.home, [])
        calls = []

        def fn(p, params):
            calls.append(params)
            if params == "mode=ro":
                raise sqlite3.OperationalError("unable to open database file")
            # The copy sits in a temp folder; the name DBs are read next to WhatsApp's DB.
            return status.lookup_chat(p, ph.JID, params, names_dir=db.parent)
        out, mode = status.read_db(db, fn, common.app_support(self.home))
        self.assertEqual((out["chat_pk"], mode, calls), (1, "snapshot", ["mode=ro", "mode=rw"]))


class FindSentTest(DbCase):
    def db(self):
        return ph.make_db(self.home, [
            (5, 1, 1, T, ph.TEXT),          # before the baseline
            (11, 2, 1, T, "elsewhere"),     # another chat
            (12, 1, 0, T, "incoming"),      # not from me
            (13, 1, 1, T, ph.TEXT + "!"),   # not the exact text
        ])

    def test_found_in_that_chat_returns_its_pk(self):
        db = self.db()
        con = sqlite3.connect(db)
        con.execute("INSERT INTO ZWAMESSAGE (Z_PK, ZCHATSESSION, ZISFROMME, ZTEXT) VALUES "
                    "(14, 1, 1, ?)", (ph.TEXT,))
        con.commit()
        con.close()
        self.assertEqual(status.find_sent(db, 10, ph.TEXT, 1), (True, 14, False))

    def test_old_incoming_or_other_text_is_not_a_confirm(self):
        db = self.db()
        self.assertEqual(status.find_sent(db, 10, ph.TEXT, 1), (False, None, False))
        self.assertEqual(status.find_sent(db, 10, "incoming", 1), (False, None, False))
        self.assertEqual(status.find_sent(db, 4, ph.TEXT, 1), (True, 5, False))

    def test_same_text_in_another_chat_is_flagged_not_confirmed(self):
        db = self.db()
        self.assertEqual(status.find_sent(db, 10, "elsewhere", 1), (False, None, True))
        self.assertEqual(status.find_sent(db, 10, "elsewhere", 2), (True, 11, False))

    def test_max_pk(self):
        self.assertEqual(status.max_pk(self.db()), 13)


class OutboundSinceTest(DbCase):
    """Round 2 I-1 (clause 2): any outgoing row in this chat newer than the baseline, any text."""

    def db(self, rows):
        return ph.make_db(self.home, rows)

    def test_a_newer_outgoing_row_in_this_chat_with_other_text_counts(self):
        db = self.db([(11, 1, 1, T, "something the person typed")])
        self.assertIs(status.outbound_since(db, 10, 1), True)

    def test_an_incoming_row_another_chat_and_a_row_at_or_below_the_baseline_do_not(self):
        db = self.db([
            (5, 1, 1, T, ph.TEXT),        # this chat, outgoing, below the baseline
            (10, 1, 1, T, ph.TEXT),       # this chat, outgoing, exactly at the baseline
            (11, 1, 0, T, "incoming"),    # this chat, newer, not from me
            (12, 2, 1, T, "elsewhere"),   # another chat, newer, from me
        ])
        self.assertIs(status.outbound_since(db, 10, 1), False)
        # the same rows with a lower baseline: the row AT the old baseline now counts (> not >=)
        self.assertIs(status.outbound_since(db, 9, 1), True)
        # and the other chat's row counts for that chat only
        self.assertIs(status.outbound_since(db, 10, 2), True)

    def test_the_connection_is_read_only(self):
        db = self.db([(11, 1, 1, T, "x")])
        seen = []
        real = status.connect_ro

        def spy(path, required, params="mode=ro"):
            seen.append(params)
            con = real(path, required, params)
            with self.assertRaises(sqlite3.OperationalError):  # a write is refused by the file mode
                con.execute("DELETE FROM ZWAMESSAGE")
            return con
        from unittest import mock
        with mock.patch.object(status, "connect_ro", spy):
            status.outbound_since(db, 10, 1)
        self.assertEqual(seen, ["mode=ro"])

    def test_real_ops_reads_the_real_db_path_with_the_baseline_and_chat(self):
        from sender import sender as sender_mod
        self.db([(11, 1, 1, T, "typed"), (12, 2, 1, T, "elsewhere")])
        ops = sender_mod.RealOps(self.home)
        self.assertIs(ops.outbound_since(10, 1), True)
        self.assertIs(ops.outbound_since(11, 1), False)
        self.assertIs(ops.outbound_since(10, 3), False)


class OutboundSinceStatusPinsTest(DbCase):
    """Round 2 pins 6: outbound_since reads the schema the way find_sent does, counts a row
    with no text, and RealOps hands it the read mode the way it hands find_sent."""

    def test_2f_a_column_required_but_unused_by_the_query_is_the_same_schema_error(self):
        # outbound_since reads Z_PK, ZISFROMME, ZCHATSESSION only; REQUIRED_SEND names more
        for table, col in (("ZWAMESSAGE", "ZPUSHNAME"), ("ZWACHATSESSION", "ZPARTNERNAME"),
                           ("ZWAPROFILEPUSHNAME", "ZPUSHNAME")):
            with self.subTest(column=f"{table}.{col}"):
                db = ph.make_db(self.home / f"{table}-{col}", [(11, 1, 1, T, "typed")])
                con = sqlite3.connect(db)
                con.execute(f"ALTER TABLE {table} DROP COLUMN {col}")
                con.commit()
                con.close()
                with self.assertRaises(status.SchemaError) as sent:
                    status.find_sent(db, 10, "typed", 1)
                with self.assertRaises(status.SchemaError) as since:
                    status.outbound_since(db, 10, 1)
                self.assertEqual(str(sent.exception), f"{table} lacks {col}")
                self.assertEqual(str(since.exception), str(sent.exception))

    def test_2i_an_outgoing_row_with_no_text_counts(self):
        # a sticker or a photo: ZTEXT is NULL, the row type is not text
        db = ph.make_db(self.home, [(11, 1, 1, T, None, 15)])
        self.assertIsNone(sqlite3.connect(db).execute(
            "SELECT ZTEXT FROM ZWAMESSAGE WHERE Z_PK = 11").fetchone()[0])
        self.assertIs(status.outbound_since(db, 10, 1), True)

    def test_2i_a_row_with_no_text_that_is_incoming_or_elsewhere_does_not_count(self):
        db = ph.make_db(self.home, [(11, 1, 0, T, None, 15), (12, 2, 1, T, None, 15)])
        self.assertIs(status.outbound_since(db, 10, 1), False)
        self.assertIs(status.outbound_since(db, 10, 2), True)

    def test_2k_real_ops_hands_the_snapshot_fallback_mode_through_as_find_sent_does(self):
        from unittest import mock
        from sender import sender as sender_mod
        seen = []

        def read_db(db, fn, work_dir=None):
            # the copy was read: the fallback mode, as read_db hands it after an sqlite error
            return fn(db, "mode=rw"), "snapshot"

        def find_sent(db, after_pk, text, chat_pk, params="mode=ro"):
            seen.append(("find_sent", after_pk, text, chat_pk, params))
            return (True, 12, False)

        def outbound_since(db, after_pk, chat_pk, params="mode=ro"):
            seen.append(("outbound_since", after_pk, chat_pk, params))
            return True
        ops = sender_mod.RealOps(self.home)
        with mock.patch.object(status, "read_db", read_db), \
                mock.patch.object(status, "find_sent", find_sent), \
                mock.patch.object(status, "outbound_since", outbound_since):
            self.assertEqual(ops.find_sent(10, ph.TEXT, 1), (True, 12, False))
            self.assertIs(ops.outbound_since(10, 1), True)
        self.assertEqual(seen, [("find_sent", 10, ph.TEXT, 1, "mode=rw"),
                                ("outbound_since", 10, 1, "mode=rw")])


class SnapshotTest(DbCase):
    def test_counts_and_flags_only(self):
        ph.make_db(self.home, [(1, 1, 0, T - 10, "secret words"), (2, 1, 1, T - 5, ph.TEXT)])
        s = status.snapshot(self.home, now=T, running=lambda: True, console=lambda: False)
        self.assertEqual((s["db_readable"], s["messages_total"], s["incoming_last_hour"]),
                         (True, 2, 1))
        out = json.dumps(s)
        for secret in ("secret words", ph.TEXT, ph.HEADER, ph.DIGITS, str(self.home)):
            self.assertNotIn(secret, out)

    def test_no_db_is_reported_not_raised(self):
        s = status.snapshot(self.home, now=T, running=lambda: False, console=lambda: None)
        self.assertEqual((s["db_found"], s["db_readable"], s["app_running"]), (False, False, False))

    def test_error_codes(self):
        cases = [(sqlite3.DatabaseError("file is not a database"), "DatabaseError:notadb"),
                 (sqlite3.DatabaseError("database disk image is malformed"), "DatabaseError:corrupt"),
                 (sqlite3.OperationalError("unable to open database file"), "OperationalError:cantopen"),
                 (sqlite3.OperationalError("no such table: ZWAMESSAGE"), "OperationalError:no_such_table"),
                 (sqlite3.DatabaseError("/private/var/secret path"), "DatabaseError:other"),
                 (PermissionError(1, "x"), "OSError:EPERM")]
        for e, code in cases:
            self.assertEqual(status.error_code(e), code)

    def test_snapshot_copy_leaves_nothing_behind(self):
        db = ph.make_db(self.home, [(1, 1, 0, T, "x")])
        status.via_snapshot(db, lambda p, prm: status.max_pk(p, prm), common.app_support(self.home))
        self.assertEqual(os.listdir(common.app_support(self.home)), [])


if __name__ == "__main__":
    unittest.main()
