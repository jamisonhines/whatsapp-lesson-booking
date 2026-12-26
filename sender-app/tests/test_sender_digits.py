"""I4 (Reviewer, v1-send-s2): the digits header rule is exact equality of the digits. A client
without a saved name is matched by digits ("+99955500077"): a label whose digits are a longer
number that contains, starts with or ends with the recipient's digits, or a shorter number the
recipient's digits contain, is someone else's chat. Kills mutant M40 (containment) and its
siblings (prefix, suffix, reverse containment)."""
from __future__ import annotations

import unittest

import sender_helpers as ph
from sender import ax

PHONE_HEADER = "+" + ph.DIGITS  # 99955500077

OTHER_NUMBERS = {
    "longer, recipient's digits at the end": "+1 999 555 00077",       # 199955500077
    "longer, recipient's digits at the start": "+999 555 00077 1",     # 999555000771
    "longer, recipient's digits in the middle": "+1 999 555 00077 2",  # 1999555000772
    "shorter, inside the recipient's digits": "+999 555 0007",         # 9995550007
}


class DigitsRuleTest(unittest.TestCase):
    def test_exact_digits_match(self):
        for label in ("+999 555 00077", "⁨+999 555 00077⁩",
                      "+999 555 00077 (You)", "(+999) 555-00077"):
            with self.subTest(label=label):
                self.assertTrue(ax.is_header_label(ax._norm(label), PHONE_HEADER, ph.DIGITS))

    def test_a_number_ending_in_the_recipients_digits_is_another_chat(self):
        self.assertFalse(ax.is_header_label(
            ax._norm(OTHER_NUMBERS["longer, recipient's digits at the end"]), PHONE_HEADER,
            ph.DIGITS))

    def test_a_number_starting_with_the_recipients_digits_is_another_chat(self):
        self.assertFalse(ax.is_header_label(
            ax._norm(OTHER_NUMBERS["longer, recipient's digits at the start"]), PHONE_HEADER,
            ph.DIGITS))

    def test_a_number_containing_the_recipients_digits_is_another_chat(self):
        self.assertFalse(ax.is_header_label(
            ax._norm(OTHER_NUMBERS["longer, recipient's digits in the middle"]), PHONE_HEADER,
            ph.DIGITS))

    def test_a_shorter_number_inside_the_recipients_digits_is_another_chat(self):
        self.assertFalse(ax.is_header_label(
            ax._norm(OTHER_NUMBERS["shorter, inside the recipient's digits"]), PHONE_HEADER,
            ph.DIGITS))

    def test_header_check_refuses_every_other_number(self):
        for name, label in OTHER_NUMBERS.items():
            with self.subTest(name):
                t = ph.good_tree(header=label)
                self.assertEqual(ax.header_check(t, PHONE_HEADER, ph.TEXT, ph.DIGITS)[:2],
                                 (False, "header_not_found"))
                self.assertEqual(ax.chat_view(ph.good_tree(text="", header=label),
                                              PHONE_HEADER, ph.DIGITS)[:2],
                                 (False, "chat_not_open"))

    def test_a_named_header_holding_digits_never_switches_to_the_digits_rule(self):
        # The digits rule applies only when the header IS the phone number.
        self.assertFalse(ax.is_header_label(ax._norm("+999 555 00077"), "Nika 99955500077",
                                            ph.DIGITS))

    def test_the_message_yourself_header_keeps_the_digits_rule(self):
        self.assertTrue(ax.is_header_label(ax._norm("\u2068+999 555 00077\u2069"),
                                           "+999 555 00077 (You)", ph.DIGITS))
        self.assertFalse(ax.is_header_label(ax._norm("+999 555 00077"),
                                            "+999 555 00077 (Nika)", ph.DIGITS))

    def test_a_phone_header_of_another_number_never_uses_the_digits_rule(self):
        self.assertFalse(ax.is_header_label(ax._norm("+999 555 00077"), "+1 99955500077",
                                            ph.DIGITS))




# m-c (Reviewer, v1-send-s2-fix): for an unsaved recipient the OBSERVED label must itself be a
# phone number (digits and number punctuation only) with exactly the recipient's digits. A name
# that carries the digits ("Nika +99955500077") is another chat's label, never this one's.
NAMES_WITH_THE_DIGITS = ("Nika +99955500077", "+99955500077 Nika", "Nika 999 555 00077",
                         "+999 555 00077 \u2764", "\u260e +99955500077", "Group: +99955500077",
                         "+999 555 00077 (Nika)", "(You) +99955500077", "+999 555 00077 x")


class ObservedLabelMustBeANumberTest(unittest.TestCase):
    def test_a_name_carrying_the_digits_is_not_the_recipient(self):
        for label in NAMES_WITH_THE_DIGITS:
            with self.subTest(label=label):
                self.assertFalse(ax.is_header_label(ax._norm(label), PHONE_HEADER, ph.DIGITS))
                t = ph.good_tree(header=label)
                self.assertEqual(ax.header_check(t, PHONE_HEADER, ph.TEXT, ph.DIGITS)[:2],
                                 (False, "header_not_found"))
                self.assertEqual(ax.chat_view(ph.good_tree(text="", header=label),
                                              PHONE_HEADER, ph.DIGITS)[:2],
                                 (False, "chat_not_open"))

    def test_open_row_re_check_is_held_to_it_too(self):
        # The chat-list row is re-read with the same rule before any ladder rung acts on it.
        seen = []

        class Native:
            def whatsapp_pid(self):
                return 1

            def note(self, is_target):
                seen.append([is_target({"title": lbl}) for lbl in NAMES_WITH_THE_DIGITS])
                seen.append(is_target({"title": "+999 555 00077"}))

            def row_act(self, pid, path, is_target, how, level):
                self.note(is_target)
                return "ok"

            def select_child(self, pid, path, is_target):
                self.note(is_target)
                return "ok", "AXSelectedRows", 2

            def click_row(self, pid, path, is_target):
                self.note(is_target)
                return "ok", 1
        ax.row_act([0], PHONE_HEADER, ph.DIGITS, "select", 1, native=Native())
        ax.select_child([0], PHONE_HEADER, ph.DIGITS, native=Native())
        ax.click_row([0], PHONE_HEADER, ph.DIGITS, native=Native())
        self.assertEqual(seen, [[False] * len(NAMES_WITH_THE_DIGITS), True] * 3)

    def test_number_labels_in_every_written_form_still_match(self):
        for label in ("+999 555 00077", "+999-555-00077", "+999.555.00077", "(+999) 555 00077",
                      "+999 [555] 00077", "999 555 00077", "\u200e+999 555 00077\u200e",
                      "+999 555 00077 (You)", "+999\u00a0555\u00a000077"):
            with self.subTest(label=label):
                self.assertTrue(ax.is_header_label(ax._norm(label), PHONE_HEADER, ph.DIGITS))
                self.assertEqual(ax.header_check(ph.good_tree(header=label), PHONE_HEADER,
                                                 ph.TEXT, ph.DIGITS)[:2], (True, "ok"))


if __name__ == "__main__":
    unittest.main()
