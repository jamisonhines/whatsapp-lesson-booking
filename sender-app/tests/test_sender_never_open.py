"""m-h (Reviewer, v1-send-s2 @lid round): rows that can never be the open chat do not count
toward the clash or toward the "unknown header" refusal (name_unknown). Anything not proven to
be such a row still counts.

Excluded, with the evidence:
- a removed chat, ZREMOVED = 1: WhatsApp deleted the conversation; the board never lists it
  (board/reader.py _CHAT_SQL: COALESCE(c.ZREMOVED, 0) = 0; tests/test_server.py sets
  ZREMOVED = 1 and expects the chat gone);
- the status feed, ZCONTACTJID "status@broadcast", whatever its ZSESSIONTYPE: WhatsApp's fixed
  JID for status updates, which it shows in its Updates tab, not as a conversation
  (board/reader.py: types other than 0 and 1 are not shown; sender/job.py refuses the JID as
  not one to one). The real account (census 2026-10-25) files it as type 2, ZHIDDEN 1,
  ZREMOVED 0, with an empty ZPARTNERNAME: "type 3 only" was a fixture assumption (REAL_STATUS).
The push names on the status feed's incoming rows are the names of the people who posted,
not the feed's: they still count (a status reply opens that person's chat).

Still counted, for lack of proof: ZREMOVED NULL, 0 or any other value; session type 3 under
another JID, or a JID only resembling the status JID; broadcast lists (a list opens as a
conversation with a compose box in WhatsApp, and typing there sends to every member);
newsletters; hidden or archived chats; a group without a subject (it makes the recipient's
name not unique rather than refusing: tests/test_sender_subjectless.py)."""
from __future__ import annotations

import sqlite3
import unittest

import sender_helpers as ph
from sender import common, status
from test_sender_flow import keys, names
from test_sender_lid import LID_O, NUM_ONLY, DbCase, _raises
from test_sender_same_name import Agent, RealLookupOps

R = {1: (ph.JID, ph.HEADER)}
STATUS = "status@broadcast"
LIST = "1700000000@broadcast"
# The status row as the real account holds it: type 2, ZREMOVED 0, ZHIDDEN 1, no partner name.
REAL_STATUS = (STATUS, "", 2, 0, 1)


class ExcludedRowsTest(DbCase):
    def outcome(self, chats, **sources):
        """The lookup's result, or the refusal code: a wrong refusal reads as a failed
        comparison naming the code."""
        db = ph.make_db(self.home(), [], chats=chats, **sources)
        return _raises(status.lookup_chat, db, ph.JID)

    def test_a_removed_chat_without_a_name_does_not_refuse(self):
        # F4.
        self.assertEqual(self.outcome({**R, 2: (LID_O, None, 0, 1)}), ph.rcpt())

    def test_a_removed_chat_under_the_recipients_name_is_no_clash(self):
        self.assertEqual(self.outcome({**R, 2: (LID_O, ph.HEADER, 0, 1)},
                                     book=[(LID_O, ph.HEADER, None)]), ph.rcpt())

    def test_the_status_feed_without_a_name_does_not_refuse(self):
        # F2.
        self.assertEqual(self.outcome({**R, 2: (STATUS, None, 3)}), ph.rcpt())

    def test_the_status_feed_under_the_recipients_name_is_no_clash(self):
        self.assertEqual(self.outcome({**R, 2: (STATUS, ph.HEADER, 3)}), ph.rcpt())

    def test_the_status_row_in_its_real_shape_does_not_refuse(self):
        # REQ 1: the census shape, and nothing else unnamed.
        self.assertEqual(self.outcome({**R, 2: REAL_STATUS}), ph.rcpt())

    def test_the_status_jid_is_excluded_whatever_its_session_type(self):
        for stype in (0, 1, 2, 3, 4, 5, None):
            for removed in (None, 0):
                with self.subTest(stype=stype, removed=removed):
                    self.assertEqual(self.outcome({**R, 2: (STATUS, None, stype, removed)}),
                                     ph.rcpt())

    def test_a_status_posters_push_name_still_counts_on_the_real_shape(self):
        # F3 on the real shape: the posters' push names keep counting.
        self.assertEqual(self.refused({**R, 2: REAL_STATUS}, pushes=[(2, ph.HEADER)]),
                         "name_not_unique")
        self.assertEqual(self.outcome({**R, 2: REAL_STATUS}, pushes=[(2, "Giorgi")]), ph.rcpt())

    def test_a_status_posters_push_name_still_counts(self):
        # F3: the push name belongs to the person who posted, whose chat a reply opens.
        self.assertEqual(self.refused({**R, 2: (STATUS, "Status", 3)}, pushes=[(2, ph.HEADER)]),
                         "name_not_unique")
        self.assertEqual(self.outcome({**R, 2: (STATUS, "Status", 3)}, pushes=[(2, "Giorgi")]),
                         ph.rcpt())


class StillCountedTest(DbCase):
    """Shapes not proven unable to be the open chat: an unnamed one refuses name_unknown, one
    under the recipient's name is not unique (name_not_unique)."""

    SHAPES = {
        "ZREMOVED NULL": (LID_O, 0, None),
        "ZREMOVED 0": (LID_O, 0, 0),
        "ZREMOVED 2": (LID_O, 0, 2),
        "type 3, another JID": (LID_O, 3, None),
        "broadcast list": (LIST, 2, None),
        "broadcast list, type 3": (LIST, 3, None),
        "newsletter": ("120363000000000009@newsletter", 5, None),
    }

    def test_unproven_shapes_still_count(self):
        for label, (jid, stype, removed) in self.SHAPES.items():
            with self.subTest(shape=label):
                self.assertEqual(self.refused({**R, 2: (jid, None, stype, removed)}),
                                 "name_unknown")
                self.assertEqual(self.refused({**R, 2: (jid, ph.HEADER, stype, removed)}),
                                 "name_not_unique")

    def test_type_3_needs_the_exact_status_jid(self):
        # Pinned apart from the table above: only the exact JID is the status feed.
        self.assertEqual(self.refused({**R, 2: ("status@broadcastx", None, 2)}), "name_unknown")
        self.assertEqual(self.refused({**R, 2: ("status@broadcastx", None, 3)}), "name_unknown")
        self.assertEqual(self.refused({**R, 2: ("xstatus@broadcast", None, 3)}), "name_unknown")

    def test_the_status_jid_is_compared_exactly_not_by_case_or_whitespace(self):
        # m5 (Dispatch ruling): a JID that differs from the status JID by case or whitespace
        # is an unproven shape. It keeps counting and so keeps refusing: the fail-safe way.
        for jid in ("STATUS@broadcast", "Status@Broadcast", "status@BROADCAST",
                    " status@broadcast", "status@broadcast ", "\tstatus@broadcast\n"):
            for stype in (2, 3):
                with self.subTest(jid=jid, stype=stype):
                    self.assertEqual(self.refused({**R, 2: (jid, None, stype, 0)}),
                                     "name_unknown")
                    self.assertEqual(self.refused({**R, 2: (jid, ph.HEADER, stype, 0)}),
                                     "name_not_unique")
                    self.assertFalse(status.never_open(jid, stype, 0))

    def test_a_hidden_or_archived_chat_still_counts(self):
        for col in ("ZHIDDEN", "ZARCHIVED"):
            with self.subTest(col=col):
                home = self.home()
                db = ph.make_db(home, [], chats={**R, 2: (LID_O, None)})
                con = sqlite3.connect(db)
                con.execute(f"UPDATE ZWACHATSESSION SET {col} = 1 WHERE Z_PK = 2")
                con.commit()
                con.close()
                with self.assertRaises(status.ChatError) as e:
                    status.lookup_chat(db, ph.JID)
                self.assertEqual(e.exception.code, "name_unknown")


class RemovedColumnTest(DbCase):
    def test_a_db_without_zremoved_fails_closed_as_a_schema_change(self):
        home = self.home()
        db = ph.make_db(home, [], chats=R)
        con = sqlite3.connect(db)
        con.execute("DROP INDEX IF EXISTS Z_WAChatSession_byRemovedIndex")
        con.execute("ALTER TABLE ZWACHATSESSION DROP COLUMN ZREMOVED")
        con.commit()
        con.close()
        with self.assertRaises(status.SchemaError) as e:
            status.lookup_chat(db, ph.JID)
        self.assertEqual(str(e.exception), "ZWACHATSESSION lacks ZREMOVED")


class BoardFixtureStatusRowTest(DbCase):
    """REQ 1 on the fixture builder (fixture/make_fixture.py): its status row is the real
    shape, and a 1:1 lookup over the whole fixture is not refused for it."""

    def test_the_fixture_holds_the_real_status_shape_and_a_lookup_passes(self):
        from fixture import make_fixture
        fx = make_fixture.build(self.home() / "fx", lid_shapes=True, system_only=True,
                                future_types=True)
        con = sqlite3.connect(fx["db"])
        row = con.execute("SELECT ZSESSIONTYPE, ZHIDDEN, ZREMOVED, ZPARTNERNAME FROM"
                          " ZWACHATSESSION WHERE ZCONTACTJID = ?", (STATUS,)).fetchall()
        con.close()
        self.assertEqual(row, [(2, 1, 0, "")])
        r = status.lookup_chat(fx["db"], "9995550101@s.whatsapp.net")
        self.assertEqual((r["header_name"], r["name_unique"]), ("Tester Testson", True))


class ExcludedRowsEndToEndTest(Agent):
    def test_an_unnamed_removed_chat_and_status_feed_do_not_stop_a_send(self):
        ph.make_db(self.home, [], chats={**R, 2: (LID_O, None, 0, 1), 3: REAL_STATUS})
        res = self.handle(RealLookupOps(self.home, open=True), ph.JID)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("sent", "ok", True), res)

    def test_an_unnamed_broadcast_list_still_stops_it_before_anything_is_typed(self):
        ph.make_db(self.home, [], chats={**R, 2: (LIST, None, 2)})
        ops = RealLookupOps(self.home, open=True)
        res = self.handle(ops, ph.JID)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "name_unknown", False))
        self.assertEqual(names(ops), ["lookup_chat"])
        self.assertEqual(keys(ops), [])


if __name__ == "__main__":
    unittest.main()
