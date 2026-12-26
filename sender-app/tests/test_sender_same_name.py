"""C1 (Reviewer, v1-send-s2): a press must never go into another chat that shows the same name.

Two rules, each tested on every scenario the Reviewer named:
- the recipient's display name, as the sender derives it from WhatsApp's DB, must not be shared
  by any other chat in the DB (case and whitespace insensitive, after the header check's label
  cleaning; for a chat without a saved name, no other chat may carry its digits by the digits
  rule). Otherwise the recipient's name is not unique (lookup_chat's name_unique False; until
  D-2026-10-24-01 this refused `ambiguous_name`): the run goes on and the contents check
  decides, with no fallback to the name rules (Q1);
- the name must be the conversation's header itself: the top labelled element of the pane
  above the box, not any element with that label above the box (a group's sender label, a
  quoted reply, a contact card)."""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import sender_helpers as ph
from sender_helpers import el
from sender import agent, ax, common, sender, status
from test_sender_flow import BOX_PATH, SEND_PATH, Wa, keys, names, run, wa_tree

OTHER_JID = "15550001111@s.whatsapp.net"
GROUP_JID = "120363000000000001@g.us"


class DbCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name) / "home"
        common.app_support(self.home).mkdir(parents=True)

    def tearDown(self):
        self._tmp.cleanup()

    def lookup(self, chats, jid=ph.JID):
        db = ph.make_db(self.home, [], chats=chats)
        return status.lookup_chat(db, jid)

    def refused(self, chats, jid=ph.JID):
        """The refusal code, or "name_not_unique" for a recipient whose name another chat may
        show (ph.lookup_outcome)."""
        r = ph.lookup_outcome(self.lookup, chats, jid)
        self.assertIsInstance(r, str, "neither refused nor marked not unique")
        return r


class SameNameInDbTest(DbCase):
    def test_two_chats_with_the_same_saved_name_are_both_refused(self):
        chats = {1: (ph.JID, "Nika Client"), 2: (OTHER_JID, "Nika Client")}
        self.assertEqual(self.refused(chats, ph.JID), "name_not_unique")
        self.home = self.home.parent / "h2"
        common.app_support(self.home).mkdir(parents=True)
        self.assertEqual(self.refused(chats, OTHER_JID), "name_not_unique")

    def test_a_client_and_a_group_with_the_same_title(self):
        self.assertEqual(self.refused({1: (ph.JID, "Nika Client"),
                                       2: (GROUP_JID, "Nika Client")}), "name_not_unique")

    def test_two_moms(self):
        self.assertEqual(self.refused({1: (ph.JID, "Mom"), 2: (OTHER_JID, "Mom")},),
                         "name_not_unique")

    def test_case_and_whitespace_do_not_make_names_different(self):
        for other in ("nika client", "NIKA CLIENT", "  Nika   Client ", "Nika Client",
                      "Nika\tClient", "NikaClient", "nika\nclient"):
            with self.subTest(other=other):
                self.home = Path(tempfile.mkdtemp(dir=self._tmp.name))
                self.assertEqual(self.refused({1: (ph.JID, "Nika Client"),
                                               2: (OTHER_JID, other)}), "name_not_unique")

    def test_the_header_checks_label_cleaning_applies(self):
        # Direction marks and other format characters, compatibility forms (NFKC).
        for other in ("‎Nika Client‏", "⁨Nika Client⁩", "Ｎｉｋａ Client",
                      "Nika​ Client"):
            with self.subTest(other=other):
                self.home = Path(tempfile.mkdtemp(dir=self._tmp.name))
                self.assertEqual(self.refused({1: (ph.JID, "Nika Client"),
                                               2: (OTHER_JID, other)}), "name_not_unique")

    def test_cleaning_and_case_together(self):
        # Caught by the key alone: the header rule's own compare is case sensitive.
        for other in ("\u200enika client\u200f", "ｎｉｋａ client", "NIKA\u2069 CLIENT"):
            with self.subTest(other=other):
                self.home = Path(tempfile.mkdtemp(dir=self._tmp.name))
                self.assertEqual(self.refused({1: (ph.JID, "Nika Client"),
                                               2: (OTHER_JID, other)}), "name_not_unique")

    def test_the_recipients_own_stored_name_is_cleaned_too(self):
        self.assertEqual(self.refused({1: (ph.JID, "‎ NIKA client "),
                                       2: (OTHER_JID, "Nika Client")}), "name_not_unique")

    def test_a_chat_without_a_saved_name_and_another_carrying_its_digits(self):
        # The recipient's header is "+99955500077", matched on the digits: a chat whose name
        # holds the same digits would pass the header rule as well.
        for other in ("+999 555 00077", "Nika 99955500077", "⁨+999 555 00077⁩ (You)"):
            with self.subTest(other=other):
                self.home = Path(tempfile.mkdtemp(dir=self._tmp.name))
                self.assertEqual(self.refused({1: (ph.JID, None), 2: (OTHER_JID, other)}),
                                 "name_not_unique")

    def test_two_chats_without_names_but_different_numbers_are_fine(self):
        r = self.lookup({1: (ph.JID, None), 2: (OTHER_JID, None)})
        self.assertEqual(r["header_name"], "+" + ph.DIGITS)

    def test_a_named_chat_and_an_unnamed_one_whose_number_shows(self):
        # Chat 2 has no saved name: the sender would show it as +15550001111. The recipient is
        # literally named that.
        self.assertEqual(self.refused({1: (ph.JID, "+1 555 000 1111"), 2: (OTHER_JID, None)}),
                         "name_not_unique")

    def test_different_names_pass(self):
        for other in ("Nika Client 2", "Nika", "Nika Clients", "Other"):
            with self.subTest(other=other):
                self.home = Path(tempfile.mkdtemp(dir=self._tmp.name))
                r = self.lookup({1: (ph.JID, "Nika Client"), 2: (OTHER_JID, other)})
                self.assertEqual(r, ph.rcpt())

    def test_ambiguity_is_refused_whichever_chat_comes_first(self):
        self.assertEqual(self.refused({1: (OTHER_JID, "Nika Client"),
                                       2: (ph.JID, "Nika Client")}), "name_not_unique")

    def test_the_rule_is_one_function(self):
        self.assertTrue(status.names_clash("nika  CLIENT", "Nika Client", ph.DIGITS))
        self.assertTrue(status.names_clash("Nika 99955500077", "+" + ph.DIGITS, ph.DIGITS))
        self.assertFalse(status.names_clash("Nika 99955500077", "Nika Client", ph.DIGITS))
        self.assertFalse(status.names_clash("Nika Client 2", "Nika Client", ph.DIGITS))


class Agent(unittest.TestCase):
    """The agent with the REAL status.lookup_chat over a fixture DB, and a fake WhatsApp."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name) / "home"
        for d in (common.jobs_dir(self.home), common.results_dir(self.home)):
            d.mkdir(parents=True)
        # The fakes' WhatsApp version proven (vguard round), as AgentCase does: these real
        # sends test what comes after the version guard, which test_vguard owns.
        ph.prove_version(self.home)

    def tearDown(self):
        self._tmp.cleanup()

    def handle(self, ops, jid):
        body = ph.job(jid=jid)
        p = common.jobs_dir(self.home) / "job-41.json"
        p.write_text(json.dumps(body))
        return agent.handle(p, {"allow_jids": None}, ops, home=self.home,
                            now=lambda: ph.created_ts(body), sleep=lambda s: None)


def assert_contents_decides(t, ops, res):
    """Q1: a recipient whose name another chat may show is not refused at lookup; the run goes
    on, the contents check is mandatory, and with no tail to compare (the fake's DB tail is
    empty) it refuses before anything is typed, with no name fallback."""
    t.assertEqual((res["state"], res["code"], res["pressed"]),
                  ("failed", "contents_unavailable", False))
    s = next(x for x in res["steps"] if x["step"] == "contents")
    t.assertEqual((s["code"], s["reason"], s["names_only"]), ("unavailable", "few_expected", False))
    t.assertEqual(keys(ops), [])
    t.assertNotIn("set_text", names(ops))
    t.assertNotIn("wake", names(ops))


class RealLookupOps(Wa):
    def __init__(self, home, **kw):
        super().__init__(**kw)
        self.real = sender.RealOps(home)

    def lookup_chat(self, jid):
        self.calls.append(("lookup_chat", jid))
        return self.real.lookup_chat(jid)


class SameNameEndToEndTest(Agent):
    def test_p1_job_for_chat_2_while_same_named_chat_1_is_open(self):
        # The Reviewer's probe P1: chats 1 and 2 are both "Nika Client", chat 1 is open (the
        # fake shows ph.HEADER above the box), the job is for chat 2.
        ph.make_db(self.home, [], chats={1: (ph.JID, ph.HEADER), 2: (OTHER_JID, ph.HEADER)})
        ops = RealLookupOps(self.home, open=True)
        res = self.handle(ops, OTHER_JID)
        assert_contents_decides(self, ops, res)
        self.assertEqual(ops.urls, [])
        self.assertEqual(json.loads((common.results_dir(self.home) / "41.json").read_text())
                         ["code"], "contents_unavailable")

    def test_without_contents_to_compare_the_right_open_chat_is_refused_too(self):
        ph.make_db(self.home, [], chats={1: (ph.JID, ph.HEADER), 2: (GROUP_JID, ph.HEADER)})
        ops = RealLookupOps(self.home, open=True)
        assert_contents_decides(self, ops, self.handle(ops, ph.JID))

    def test_the_result_does_not_name_the_chat(self):
        ph.make_db(self.home, [], chats={1: (ph.JID, ph.HEADER), 2: (OTHER_JID, ph.HEADER)})
        res = self.handle(RealLookupOps(self.home), ph.JID)
        blob = json.dumps(res)
        for secret in (ph.HEADER, ph.DIGITS, "15550001111"):
            self.assertNotIn(secret, blob)

    def test_unique_name_still_sends(self):
        ph.make_db(self.home, [], chats={1: (ph.JID, ph.HEADER), 2: (OTHER_JID, "Taylor")})
        res = self.handle(RealLookupOps(self.home), ph.JID)
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)


# ---- the header must be the pane's header itself ----

def group_open_tree(value="", in_pane=ph.HEADER):
    """A group "Ski Group Zermatt" is the open conversation. In its message list, above the
    box, a sender label reads exactly like the recipient's name."""
    return {"ok": True, "frontmost": False, "truncated": False, "windows": 1, "elements": [
        el("AXWindow", 0, 0, 1200, 800, title="WhatsApp", path=[0]),
        el("AXStaticText", 20, 100, 260, 20, value=ph.HEADER, path=[0, 0, 1]),
        el("AXStaticText", 20, 140, 260, 20, value="Ski Group Zermatt", path=[0, 0, 2]),
        el("AXStaticText", 340, 20, 300, 30, value="Ski Group Zermatt", path=[0, 1, 0]),
        el("AXStaticText", 350, 400, 200, 18, value=in_pane, path=[0, 1, 3, 0]),
        el("AXStaticText", 350, 420, 400, 18, value="see you at the lift", path=[0, 1, 3, 1]),
        el("AXTextArea", 330, 720, 760, 40, value=value, path=BOX_PATH),
        el("AXButton", 1110, 725, 30, 30, desc="Send", path=SEND_PATH, identifier=ph.SEND_ID),
    ]}


class PaneHeaderTest(unittest.TestCase):
    def test_p1b_group_with_a_same_named_sender_label_is_not_the_recipients_chat(self):
        self.assertEqual(ax.chat_view(group_open_tree(), ph.HEADER, ph.DIGITS)[:2],
                         (False, "chat_not_open"))

    def test_p1b_header_check_refuses_the_sender_label(self):
        self.assertEqual(ax.header_check(group_open_tree(ph.TEXT), ph.HEADER, ph.TEXT,
                                         ph.DIGITS)[:2], (False, "header_not_found"))

    def test_a_quoted_reply_or_contact_card_with_the_name_does_not_count(self):
        # The pane's real header shows someone else; the name only appears lower down.
        t = ph.good_tree()
        t["elements"][3] = dict(t["elements"][3], value="Taylor")
        t["elements"].append(el("AXStaticText", 400, 500, 300, 20, value=ph.HEADER,
                                path=[0, 1, 4, 2]))
        self.assertEqual(ax.header_check(t, ph.HEADER, ph.TEXT, ph.DIGITS)[:2],
                         (False, "header_not_found"))
        self.assertEqual(ax.chat_view(t, ph.HEADER, ph.DIGITS)[:2], (False, "chat_not_open"))

    def test_digits_header_is_held_to_the_same_rule(self):
        t = ph.good_tree(header="Taylor")
        t["elements"].append(el("AXStaticText", 400, 500, 300, 20, value="+999 555 00077",
                                path=[0, 1, 4, 2]))
        self.assertEqual(ax.header_check(t, "+" + ph.DIGITS, ph.TEXT, ph.DIGITS)[:2],
                         (False, "header_not_found"))

    def test_the_real_header_at_the_top_still_passes(self):
        t = ph.good_tree()
        # A subtitle under the name, toolbar buttons on its row, messages lower down.
        t["elements"] += [el("AXStaticText", 340, 52, 200, 14, value="online", path=[0, 1, 0, 1]),
                          el("AXButton", 1000, 20, 30, 30, desc="Video call", path=[0, 1, 0, 2]),
                          el("AXStaticText", 400, 300, 300, 20, value="hello", path=[0, 1, 3])]
        self.assertEqual(ax.header_check(t, ph.HEADER, ph.TEXT, ph.DIGITS)[:2], (True, "ok"))
        self.assertEqual(ax.chat_view(t, ph.HEADER, ph.DIGITS)[:2], (True, "ok"))

    def test_labels_outside_the_pane_do_not_disqualify(self):
        # The chat list's own title and search field sit higher than the pane's header, to
        # the left: they are not in the conversation pane.
        t = ph.good_tree()
        t["elements"] += [el("AXStaticText", 20, 2, 100, 14, value="Chats", path=[0, 0, 0]),
                          el("AXTextField", 20, 4, 260, 12, value="", path=[0, 0, 9])]
        self.assertEqual(ax.header_check(t, ph.HEADER, ph.TEXT, ph.DIGITS)[:2], (True, "ok"))

    def test_an_unlabelled_element_above_does_not_disqualify(self):
        t = ph.good_tree()
        t["elements"].append(el("AXGroup", 340, 2, 300, 10, path=[0, 1, 9]))
        self.assertEqual(ax.header_check(t, ph.HEADER, ph.TEXT, ph.DIGITS)[:2], (True, "ok"))

    def test_the_flow_never_presses_into_the_group(self):
        class GroupOpen(Wa):
            def ax_snapshot(self):
                self.calls.append("ax_snapshot")
                return group_open_tree(self.value)

            def open_url(self, url):  # macOS defers the URL: the group stays open
                self.calls.append("open_url")
                self.urls.append(url)
                return True
        ops = GroupOpen()
        res = run(ops)
        self.assertEqual(keys(ops), [])
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "chat_not_open", False))
        self.assertNotIn("set_text", names(ops))

    def test_diag_says_whether_the_name_was_the_panes_top(self):
        d = ax.compose_diag(group_open_tree(ph.TEXT), ph.TEXT, ph.HEADER, ph.DIGITS)
        self.assertEqual((d["header_above_a_box"], d["header_at_pane_top"]), (True, False))
        d = ax.compose_diag(ph.good_tree(), ph.TEXT, ph.HEADER, ph.DIGITS)
        self.assertEqual((d["header_above_a_box"], d["header_at_pane_top"]), (True, True))

# ---- I1-new: labels that read the same to a person are the same label ----

LRM = "\u200e"
# The ways one number may be written or shown (WhatsApp, a person saving a contact).
FORMATS_1555 = ("+15550001111", "+1 (555) 000-1111", "+1 555 000 1111", "+1-555-000-1111",
                "+1.555.000.1111", "+1 [555] 000 1111", "(+1) 555 000 1111",
                "1 555 000 1111", "15550001111", "+1 555-000-1111",
                "+1\u00a0555\u00a0000\u00a01111",
                "+1 555 000\u20111111", "+1 555 000\u20131111", LRM + "+1 (555) 000-1111" + LRM,
                "+1 (555) 000-1111 (You)", "\uff0b\uff11 \uff15\uff15\uff15 000 1111",
                "+1/555/000/1111", "+1_555_000_1111", "+1 \u00b7 555 \u00b7 000 \u00b7 1111")
GEORGIAN = "999555123456@s.whatsapp.net"
FORMATS_995 = ("+999 555 12 34 56", "+999-555-12-34-56", "+999 (555) 123-456",
               "+999.555.12.34.56", "999555123456")


class PhoneShapedNamesTest(DbCase):
    def fresh(self):
        self.home = Path(tempfile.mkdtemp(dir=self._tmp.name))

    def test_a_saved_name_equal_to_another_chats_number_in_any_format(self):
        # The recipient is saved under what WhatsApp would show for the OTHER, unsaved chat.
        for fmt in FORMATS_1555:
            with self.subTest(fmt=fmt):
                self.fresh()
                self.assertEqual(self.refused({1: (ph.JID, fmt), 2: (OTHER_JID, None)}),
                                 "name_not_unique")

    def test_georgian_numbers_in_every_format(self):
        for fmt in FORMATS_995:
            with self.subTest(fmt=fmt):
                self.fresh()
                self.assertEqual(self.refused({1: (ph.JID, fmt), 2: (GEORGIAN, None)}),
                                 "name_not_unique")

    def test_the_other_chat_saved_under_a_number_that_is_the_recipients(self):
        # The recipient has no saved name (header "+digits"); the other chat is saved under its
        # number in some format.
        for fmt in ("+999 555 000 77", "+999 (555) 000-77", "+999-555-00-077", "999.555.000.77",
                    "+999 555 00077 (You)"):
            with self.subTest(fmt=fmt):
                self.fresh()
                self.assertEqual(self.refused({1: (ph.JID, None), 2: (OTHER_JID, fmt)}),
                                 "name_not_unique")

    def test_two_saved_names_that_are_the_same_number_written_differently(self):
        for a, b in (("+1 (555) 000-1111", "+1.555.000.1111"), ("+1 555 000 1111", "15550001111"),
                     ("+999 555 12 34 56", "+999-555-12-34-56")):
            with self.subTest(a=a, b=b):
                self.fresh()
                self.assertEqual(self.refused({1: (ph.JID, a), 2: (OTHER_JID, b)}),
                                 "name_not_unique")

    def test_a_group_named_like_a_number(self):
        self.assertEqual(self.refused({1: (ph.JID, "+1 (555) 000-1111"),
                                       2: (GROUP_JID, "+1.555.000.1111")}), "name_not_unique")

    def test_a_number_that_differs_by_a_digit_is_another_name(self):
        for fmt in ("+1 (555) 000-1112", "+1 (555) 000-111", "+1 (555) 000-11111",
                    "+1 (556) 000-1111", "+44 (555) 000-1111"):
            with self.subTest(fmt=fmt):
                self.fresh()
                r = self.lookup({1: (ph.JID, fmt), 2: (OTHER_JID, None)})
                self.assertEqual(r["chat_pk"], 1)

    def test_digits_inside_a_name_are_not_a_phone_label(self):
        # Letters make it a name: the AX label differs from the number's label, so no clash.
        for fmt in ("Nika 15550001111", "Room 1 555 000 1111", "15550001111 Nika"):
            with self.subTest(fmt=fmt):
                self.fresh()
                r = self.lookup({1: (ph.JID, fmt), 2: (OTHER_JID, None)})
                self.assertEqual(r["chat_pk"], 1)

    def test_the_key_is_one_function_in_the_rule(self):
        self.assertTrue(status.names_clash("+1 (555) 000-1111", "+1.555.000.1111", ph.DIGITS))
        self.assertTrue(status.names_clash("+15550001111", "+1 (555) 000-1111", ph.DIGITS))
        self.assertFalse(status.names_clash("+15550001112", "+1 (555) 000-1111", ph.DIGITS))


class PhoneDigitsTest(unittest.TestCase):
    """ax.phone_digits: the one definition of "this label is a phone number"."""

    def test_numbers_in_every_written_form_give_their_digits(self):
        for fmt in FORMATS_1555:
            with self.subTest(fmt=fmt):
                self.assertEqual(ax.phone_digits(fmt), "15550001111")
        self.assertEqual(ax.phone_digits("+\u0661 \u0665\u0665\u0665 \u0660\u0660\u0660 "
                                         "\u0661\u0661\u0661\u0661"), "15550001111")

    def test_the_length_is_a_jids(self):
        self.assertIsNone(ax.phone_digits("+1234567"))
        self.assertEqual(ax.phone_digits("+12345678"), "12345678")
        self.assertEqual(ax.phone_digits("+123456789012345"), "123456789012345")
        self.assertIsNone(ax.phone_digits("+1234567890123456"))
        self.assertIsNone(ax.phone_digits("2024"))

    def test_a_name_is_not_a_number(self):
        for label in ("Nika 15550001111", "15550001111 Nika", "Room 1 555 000 1111", "",
                      "\u260e +15550001111", "+15550001111 \u2764", "+1 (555) 000-1111 ext 2",
                      "(You)", "+++", None, 15550001111):
            with self.subTest(label=label):
                self.assertIsNone(ax.phone_digits(label))


class PhoneNameEndToEndTest(Agent):
    """The Reviewer's I1-new case end to end: the other chat X (unsaved) is open and its header
    shows its number as WhatsApp formats it; the recipient is saved under exactly that."""

    def ops_showing(self, shown):
        class Open(RealLookupOps):
            def ax_snapshot(self_inner):
                self_inner.calls.append("ax_snapshot")
                return wa_tree(self_inner.value, bool(self_inner.model), header=shown)
        return Open(self.home, open=True)

    def test_nothing_is_typed_or_pressed_into_the_other_chat(self):
        for saved, shown in (("+1 (555) 000-1111", LRM + "+1 (555) 000-1111" + LRM),
                             ("+1-555-000-1111", "+1-555-000-1111")):
            with self.subTest(saved=saved):
                self.setUp()
                ph.make_db(self.home, [], chats={1: (ph.JID, saved), 2: (OTHER_JID, None)})
                ops = self.ops_showing(shown)
                res = self.handle(ops, ph.JID)
                assert_contents_decides(self, ops, res)
                self.assertEqual(ops.urls, [])

    def test_a_header_the_header_rule_does_not_pass_opens_the_recipients_own_chat(self):
        # Saved "+1.555.000.1111", shown "+1 (555) 000-1111": once the lookup no longer refuses
        # (Q1), the header rule does not take the open chat for the recipient, so the chat is
        # opened by the recipient's own number. The fake keeps the other chat on screen.
        ph.make_db(self.home, [], chats={1: (ph.JID, "+1.555.000.1111"), 2: (OTHER_JID, None)})
        ops = self.ops_showing("+1 (555) 000-1111")
        res = self.handle(ops, ph.JID)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "chat_not_open", False))
        self.assertEqual(ops.urls, ["whatsapp://send?phone=" + ph.DIGITS])
        self.assertEqual(keys(ops), [])
        self.assertNotIn("set_text", names(ops))

    def test_a_number_named_chat_with_no_lookalike_still_sends(self):
        # Chat 2's own number is another one: a saved chat counts under its number too (I1-lid).
        ph.make_db(self.home, [], chats={1: (ph.JID, "+1 (555) 000-1111"),
                                         2: ("15550002222@s.whatsapp.net", "Taylor")})
        res = self.handle(self.ops_showing("+1 (555) 000-1111"), ph.JID)
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)

    def test_a_saved_chat_whose_own_number_is_the_recipients_saved_name(self):
        # Chat 2 is saved as "Taylor", but its number is what the recipient is saved under.
        ph.make_db(self.home, [], chats={1: (ph.JID, "+1 (555) 000-1111"),
                                         2: (OTHER_JID, "Taylor")})
        ops = self.ops_showing("+1 (555) 000-1111")
        res = self.handle(ops, ph.JID)
        assert_contents_decides(self, ops, res)


if __name__ == "__main__":
    unittest.main()
