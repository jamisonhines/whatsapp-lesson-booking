"""Contents check, part 1: the expected tail from WhatsApp's own DB (status.recent_tail) and
the unique-name flag lookup_chat now returns."""
from __future__ import annotations

import sqlite3
import tempfile
import unittest
from pathlib import Path

import sender_helpers as ph
from sender import common, sender, status

T0 = 1_790_000_000  # unix seconds, a fixed instant


class TailCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name) / "home"
        common.app_support(self.home).mkdir(parents=True)

    def tearDown(self):
        self._tmp.cleanup()

    def db(self, rows, types=None):
        db = ph.make_db(self.home, rows)
        if types:
            con = sqlite3.connect(db)
            for pk, t in types.items():
                con.execute("UPDATE ZWAMESSAGE SET ZMESSAGETYPE = ? WHERE Z_PK = ?", (t, pk))
            con.commit()
            con.close()
        return db


class RecentTailTest(TailCase):
    def test_newest_first_with_side_unix_time_kind_and_text(self):
        db = self.db([(1, 1, 0, T0, "one"), (2, 1, 1, T0 + 60, "two"), (3, 1, 0, T0 + 120, "three")])
        self.assertEqual(status.recent_tail(db, 1, 2),
                         [(False, T0 + 120, "text", "three"), (True, T0 + 60, "text", "two")])

    def test_only_the_asked_chat(self):
        db = self.db([(1, 1, 0, T0, "mine"), (2, 2, 0, T0 + 5, "other chat")])
        self.assertEqual([r[3] for r in status.recent_tail(db, 1, 5)], ["mine"])

    def test_limit_is_n(self):
        db = self.db([(i, 1, 0, T0 + i, f"m{i}") for i in range(1, 9)])
        self.assertEqual(len(status.recent_tail(db, 1, 4)), 4)

    def test_system_rows_are_not_part_of_the_tail(self):
        # type 6 and 10 are WhatsApp's own rows: the board never shows them (reader.VISIBLE)
        db = self.db([(1, 1, 0, T0, "real"), (2, 1, 0, T0 + 10, "group event"),
                      (3, 1, 0, T0 + 20, "encryption notice")], types={2: 6, 3: 10})
        self.assertEqual([r[3] for r in status.recent_tail(db, 1, 5)], ["real"])

    def test_media_and_deleted_rows_keep_their_kind(self):
        db = self.db([(1, 1, 0, T0, "t"), (2, 1, 1, T0 + 10, None), (3, 1, 0, T0 + 20, None)],
                     types={2: 1, 3: 14})
        self.assertEqual([r[2] for r in status.recent_tail(db, 1, 5)], ["deleted", "image", "text"])

    def test_same_time_orders_by_pk_like_the_board(self):
        db = self.db([(1, 1, 0, T0, "first"), (2, 1, 0, T0, "second")])
        self.assertEqual([r[3] for r in status.recent_tail(db, 1, 2)], ["second", "first"])

    def test_georgian_and_emoji_text_is_returned_whole(self):
        s = "გამარჯობა 👋🏽 ok"
        db = self.db([(1, 1, 0, T0, s)])
        self.assertEqual(status.recent_tail(db, 1, 1)[0][3], s)


class RealOpsTest(TailCase):
    def test_the_real_ops_read_the_tail_of_the_asked_chat_from_the_home_db(self):
        self.db([(1, 1, 0, T0, "mine"), (2, 1, 1, T0 + 60, "reply"), (3, 2, 0, T0 + 90, "other chat")])
        ops = sender.RealOps(self.home)
        self.assertEqual(ops.recent_tail(1, 5), [(True, T0 + 60, "text", "reply"),
                                                 (False, T0, "text", "mine")])
        self.assertEqual(ops.recent_tail(2, 5), [(False, T0 + 90, "text", "other chat")])
        self.assertEqual(len(ops.recent_tail(1, 1)), 1)


class UniqueFlagTest(TailCase):
    def test_lookup_chat_says_the_name_is_unique_when_it_returns(self):
        db = self.db([(1, 1, 0, T0, "x")])
        self.assertIs(status.lookup_chat(db, ph.JID)["name_unique"], True)


if __name__ == "__main__":
    unittest.main()
