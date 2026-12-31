"""The message box is told by its AX role. When ax.py names a role macOS does not have, the open
chat has no message box: chat_view says chat_not_open and the chat's own header counts as a
second row (row_ambiguous, 2 refused). Fixture trees only."""
from __future__ import annotations

import unittest

from sender_helpers import DIGITS, HEADER, good_tree

from sender import ax, axnative


class MessageBoxRole(unittest.TestCase):
    def test_open_chat_is_seen_with_its_message_box(self):
        ok, code, box = ax.chat_view(good_tree(text=""), HEADER, DIGITS)
        self.assertEqual((ok, code), (True, "ok"))
        self.assertEqual(box["role"], "AXTextArea")

    def test_open_chats_header_is_not_a_second_row(self):
        snap = good_tree(text="")
        self.assertNotEqual(ax.chat_row(snap, HEADER, DIGITS)[1], "row_ambiguous")
        self.assertLess(ax.row_refused(snap, HEADER, DIGITS), 2)

    def test_text_roles_are_real_and_the_ones_the_reader_reads(self):
        self.assertEqual(ax.TEXT_ROLES, axnative.TEXT_ROLES)
        for role in ax.TEXT_ROLES:
            self.assertIn(role, ax.AX_ROLES)


if __name__ == "__main__":
    unittest.main()
