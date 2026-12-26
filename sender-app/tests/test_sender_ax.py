"""Sender: the pure AX checks and the in-process AX calls, ported from the probe suites
(test_probe_send HeaderCheckTest, test_probe_wake, test_probe_fill_empty, test_probe_bgsend,
test_probe_diag on probe/kestrel-user). No test touches AX, keys or WhatsApp: the CF and AX
libraries are faked."""
from __future__ import annotations

import json
import os
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import sender_helpers as ph
from sender_helpers import el
from sender import ax, axnative, common, status

LRM = "\u200e"
SEND_PATH = [0, 1, 6]
MIC_PATH = [0, 1, 8]
BOX_PATH = [0, 1, 5]
NO_VALUE = -25212
OLD_PROBE_TEXT = "TEST from Alex, ignore 2026-10-23 15:06:12"
CATALYST_EMPTY = {"value": None, "value_kind": "none", "value_err": NO_VALUE, "nchars": 0,
                  "placeholder": None}
PHONE = "15550104434"
SHOWN = "+1 (555) 010-4434 (You)"
WRAPPED = "\u2068+1 (555) 010-4434\u2069\u00a0(You)"


def box(**kw):
    b = {"role": "AXTextArea", "value": None, "value_kind": "none", "value_err": NO_VALUE,
         "nchars": 0, "placeholder": None}
    b.update(kw)
    return b


def wa_tree(value, show_send, header=ph.HEADER, send_label=LRM + "Send", send_id=ph.SEND_ID):
    """WhatsApp-shaped: labels carry U+200E; the mic shows while the app's own draft is empty,
    Send while it is not. An Attach button sits left of the box."""
    t = ph.good_tree(text=value, header=header)
    t["frontmost"] = False
    t["elements"] = [e for e in t["elements"] if e.get("role") != "AXButton"]
    t["elements"].append(el("AXButton", 300, 725, 24, 30, desc=LRM + "Attach", path=[0, 1, 4]))
    if show_send:
        t["elements"].append(el("AXButton", 1110, 725, 30, 30, desc=send_label, path=SEND_PATH,
                                identifier=send_id))
    else:
        t["elements"].append(el("AXButton", 1110, 725, 30, 30, desc=LRM + "Record voice message",
                                path=MIC_PATH))
    return t


def open_tree(value):
    t = ph.good_tree(text=value)
    t["frontmost"] = False
    if not value:
        t["elements"] = [e for e in t["elements"] if e.get("role") != "AXButton"]
    return t


def list_only_tree(rows=1):
    els = [el("AXWindow", 0, 0, 1200, 800, title="WhatsApp", path=[0])]
    for i in range(rows):
        els.append(el("AXStaticText", 20, 100 + 40 * i, 260, 20, value=ph.HEADER, path=[0, 0, 1 + i]))
    els += [el("AXStaticText", 20, 300, 260, 20, value="Other Chat", path=[0, 0, 9]),
            el("AXStaticText", 340, 20, 300, 30, value="Other Chat", path=[0, 1, 0]),
            el("AXTable", 0, 60, 300, 700, path=[0, 0]),  # the chat list (ax.ROW_LIST_ROLES)
            el("AXTextArea", 330, 720, 760, 40, value="", path=BOX_PATH)]
    return {"ok": True, "frontmost": False, "truncated": False, "windows": 1, "elements": els}


def phone_tree(label=WRAPPED, sidebar=WRAPPED, field="value"):
    t = ph.good_tree(header=sidebar)
    t["elements"][3][field] = label
    if field != "value":
        t["elements"][3]["value"] = None
    return t


# ---- from test_probe_send.py ----
class HeaderCheckTest(unittest.TestCase):
    def test_good_tree_passes(self):
        ok, code, box = ax.header_check(ph.good_tree(), ph.HEADER, ph.TEXT)
        self.assertEqual((ok, code), (True, "ok"))
        self.assertEqual(box["path"], [0, 1, 5])

    def test_header_only_in_chat_list_fails(self):
        tree = ph.good_tree()
        tree["elements"][3]["value"] = "Somebody Else"  # the pane header shows another chat
        self.assertEqual(ax.header_check(tree, ph.HEADER, ph.TEXT)[:2], (False, "header_not_found"))

    def test_header_below_box_fails(self):
        tree = ph.good_tree()
        tree["elements"][3]["pos"] = [340, 770]
        self.assertEqual(ax.header_check(tree, ph.HEADER, ph.TEXT)[:2], (False, "header_not_found"))

    def test_header_match_is_exact(self):
        tree = ph.good_tree(header="Probe Self (You) and friends")
        tree["elements"][1]["value"] = ph.HEADER
        self.assertEqual(ax.header_check(tree, ph.HEADER, ph.TEXT)[:2], (False, "header_not_found"))

    def test_header_from_title_or_description(self):
        for field in ("title", "desc"):
            tree = ph.good_tree()
            h = tree["elements"][3]
            h["value"] = None
            h[field] = ph.HEADER
            self.assertEqual(ax.header_check(tree, ph.HEADER, ph.TEXT)[:2], (True, "ok"))

    def test_box_with_old_draft_fails(self):
        tree = ph.good_tree(text="half written reply" + ph.TEXT)
        self.assertEqual(ax.header_check(tree, ph.HEADER, ph.TEXT)[:2], (False, "box_mismatch"))

    def test_text_outside_a_text_box_does_not_count(self):
        tree = ph.good_tree()
        tree["elements"][4]["role"] = "AXStaticText"  # e.g. a sent bubble with the same text
        self.assertEqual(ax.header_check(tree, ph.HEADER, ph.TEXT)[:2], (False, "box_mismatch"))

    def test_two_boxes_fail(self):
        extra = [ph.el("AXTextField", 330, 300, 760, 40, value=ph.TEXT)]
        self.assertEqual(ax.header_check(ph.good_tree(extra=extra), ph.HEADER, ph.TEXT)[:2],
                         (False, "box_ambiguous"))

    def test_ax_error_passes_code_through(self):
        self.assertEqual(ax.header_check({"ok": False, "error": "no_accessibility"}, ph.HEADER,
                                         ph.TEXT)[:2], (False, "no_accessibility"))

    def test_send_button(self):
        tree = ph.good_tree()
        box = ax.header_check(tree, ph.HEADER, ph.TEXT)[2]
        button, label = ax.find_send_button(tree, box)
        self.assertEqual((button["path"], label), ([0, 1, 6], "Send"))
        tree["elements"][5]["pos"] = [100, 725]  # left of the box: not the compose Send button
        self.assertEqual(ax.find_send_button(tree, box), (None, None))


# ---- from test_probe_wake.py ----
class LabelTest(unittest.TestCase):
    def test_send_label_with_a_direction_mark_is_found(self):
        t = wa_tree(ph.TEXT, True)
        button, label = ax.find_send_button(t, t["elements"][4])
        self.assertIsNotNone(button)
        self.assertEqual((button["path"], label), (SEND_PATH, "Send"))

    def test_send_message_label_counts_as_send(self):
        t = wa_tree(ph.TEXT, True, send_label=LRM + "Send message")
        button, label = ax.find_send_button(t, t["elements"][4])
        self.assertEqual((button["path"] if button else None, label), (SEND_PATH, "Send message"))

    def test_mic_and_lookalikes_are_not_send(self):
        for lab in (LRM + "Record voice message", "Sends", "Send voice message", "Resend", ""):
            with self.subTest(lab=lab):
                t = wa_tree(ph.TEXT, True, send_label=lab)
                self.assertEqual(ax.find_send_button(t, t["elements"][4]), (None, None))

    def test_known_labels_with_direction_marks_are_named(self):
        t = wa_tree(ph.TEXT, False)
        d = ax.send_button_diag(t, t["elements"][4])
        self.assertEqual(d["buttons_on_row"], [{"label": "Attach", "right_of_box": False},
                                               {"label": "Record voice message",
                                                "right_of_box": True}])

    def test_press_recheck_accepts_the_marked_label_only(self):
        seen = {}

        class Native:
            def whatsapp_pid(self):
                return 4242

            def press_path(self, pid, path, is_label):
                seen["fn"] = is_label
                return "ok"
        self.assertEqual(ax.press_button(SEND_PATH, "Send", native=Native()), "ok")
        fn = seen["fn"]
        self.assertTrue(fn(LRM + "Send", None, ph.SEND_ID))
        self.assertTrue(fn(None, "Send", ph.SEND_ID))
        self.assertFalse(fn(LRM + "Record voice message", None, ph.SEND_ID))
        self.assertFalse(fn("Sends", "Resend", ph.SEND_ID))
        self.assertFalse(fn(None, None, ph.SEND_ID))


# ---- from test_probe_wake.py ----
class RowButtonDiagTest(unittest.TestCase):
    def tree(self, **b):
        t = wa_tree(ph.TEXT, False)
        t["elements"].append(dict(el("AXButton", 1060, 725, 30, 30, path=[0, 1, 9]), **b))
        return t

    def detail(self, t):
        d = ax.send_button_diag(t, t["elements"][4])
        return d, [r for r in d["row_buttons"] if r["right_of_box"]]

    def test_right_of_box_buttons_report_role_subrole_and_identifier(self):
        t = self.tree(desc=LRM + "Emoji", subrole="AXToggle", identifier="ChatInputEmojiButton")
        _, right = self.detail(t)
        self.assertEqual(len(right), 2)
        emoji = next(r for r in right if r["desc"] == "Emoji")
        self.assertEqual((emoji["role"], emoji["subrole"], emoji["identifier"]),
                         ("AXButton", "AXToggle", "ChatInputEmojiButton"))
        mic = next(r for r in right if r["desc"] == "Record voice message")
        self.assertEqual((mic["identifier"], mic["title"]), (None, None))

    def test_unknown_descriptions_are_flags_only(self):
        t = self.tree(desc="Call Secret Name", title="Secret Two", subrole="Secret Three")
        d, right = self.detail(t)
        r = next(x for x in right if x["desc"] != "Record voice message")
        self.assertEqual(r["subrole"], "other")
        self.assertEqual(r["desc"], {"withheld": True, "length": 16, "has_digits": False})
        self.assertEqual(r["title"], {"withheld": True, "length": 10, "has_digits": False})
        self.assertNotIn("Secret", json.dumps(d))

    def test_identifier_that_could_be_user_text_is_withheld(self):
        cases = {"Taylor": "plain word", "Probe Self": "spaces", "Other_Chat": "seen elsewhere",
                 "chat_999599123456": "digit run", "Probe.Self": "header without spaces"}
        for ident, why in cases.items():
            with self.subTest(why=why):
                t = self.tree(identifier=ident)
                t["elements"].append(el("AXStaticText", 20, 180, 260, 20, value="Other_Chat",
                                        path=[0, 0, 3]))
                if why == "header without spaces":
                    t = self.tree(identifier=ident)
                    t["elements"][3]["value"] = "Probe.Self"
                d, right = self.detail(t)
                r = next(x for x in right if x["identifier"] is not None)
                self.assertIsInstance(r["identifier"], dict)
                self.assertEqual(r["identifier"].get("withheld"), True)
                self.assertNotIn(ident, json.dumps(d))

    def test_i1_a_button_label_is_seen_so_its_own_identifier_is_withheld(self):
        """Row-diag I-1, clause 2. Mutations: `seen` back to non-buttons only; `seen` built from
        buttons only; the casefold dropped on the button side. Two chat-list buttons level with
        the box (centres 735 and 755): identifier and description both "Jean-Luc", and
        identifier "McKenzie" with description " MCKENZIE ". No non-button element carries
        either name, and the old rule printed both."""
        t = wa_tree(ph.TEXT, False)
        t["elements"].append(el("AXButton", 20, 700, 260, 69, desc="Jean-Luc", path=[0, 0, 6, 1],
                                identifier="Jean-Luc"))
        t["elements"].append(el("AXButton", 20, 720, 260, 69, desc=" MCKENZIE ",
                                path=[0, 0, 6, 2], identifier="McKenzie"))
        d = ax.send_button_diag(t, t["elements"][4])
        want = {"withheld": True, "length": 8, "has_digits": False}
        left = [r["identifier"] for r in d["row_buttons"] if r["x_from_box_right"] < -800]
        self.assertEqual(left, [want, want])
        self.assertNotIn("Jean-Luc", json.dumps(d))
        self.assertNotIn("McKenzie", json.dumps(d))

    def test_i1_clause_3_live_identifiers_that_differ_from_every_label_still_print(self):
        """Row-diag I-1, clause 3 (today's live reading). Mutation: `seen` made so wide that a
        code-like identifier no label equals is withheld. Descriptions "Emoji picker", "Voice
        message", "Attach files" (12 characters, not "Attach media") each differ from their
        identifier and from every other label in the window."""
        t = wa_tree(ph.TEXT, False)
        for i, (desc, ident) in enumerate((("Emoji picker", "ChatBar_EmojiButton"),
                                           ("Voice message", "ChatBar_VoiceMessageButton"),
                                           ("Attach files", "ChatBar_AttachMediaButton"))):
            t["elements"].append(el("AXButton", 1000 + 40 * i, 725, 30, 30, desc=desc,
                                    path=[0, 1, 70 + i], identifier=ident))
        d = ax.send_button_diag(t, t["elements"][4])
        self.assertEqual([r["identifier"] for r in d["row_buttons"] if r["identifier"] is not None],
                         ["ChatBar_EmojiButton", "ChatBar_VoiceMessageButton",
                          "ChatBar_AttachMediaButton"])

    def check_label_field_counts(self, field):
        """A chat-list button level with the box (centre 734) whose identifier "Jean-Luc"
        (code-like, so the old rule printed it) equals the text of its `field` alone: no
        description, no value carries the name."""
        t = wa_tree(ph.TEXT, False)
        b = el("AXButton", 20, 700, 260, 69, path=[0, 0, 6, 1], identifier="Jean-Luc")
        b[field] = "Jean-Luc"
        t["elements"].append(b)
        d = ax.send_button_diag(t, t["elements"][4])
        left = [r["identifier"] for r in d["row_buttons"] if r["x_from_box_right"] < -800]
        self.assertEqual(left, [{"withheld": True, "length": 8, "has_digits": False}])
        self.assertNotIn("Jean-Luc", json.dumps(d))

    def test_p5_clause_1_title_field_counts_in_send_button_diag(self):
        """Row-diag pins 5, clause 1, `send_button_diag`. Mutation: `seen` narrowed so `title`
        is not read (7b: only `desc` and `value`). The name sits in the button's title alone."""
        self.check_label_field_counts("title")

    def test_p5_clause_1_name_field_counts_in_send_button_diag(self):
        """Row-diag pins 5, clause 1, `send_button_diag`. Mutation: `seen` narrowed so `name`
        is not read (7b). The name sits in the button's `name` field alone."""
        self.check_label_field_counts("name")

    def test_p5_clause_1_help_field_counts_in_send_button_diag(self):
        """Row-diag pins 5, clause 1, `send_button_diag`. Mutation: `seen` narrowed so `help`
        is not read (7b). The name sits in the button's `help` field alone."""
        self.check_label_field_counts("help")

    # ---- round 4 pins B (row-diag I-1 gate Minors m-A to m-D), tests only ----

    def check_r4_withheld(self, extra, name):
        """`extra` elements appended to the WhatsApp-shaped tree, among them one chat-list
        button level with the box (centre 734, the only button left of x_from_box_right -800):
        its identifier is withheld (8 characters, no digit) and `name` is nowhere in the
        output."""
        t = wa_tree(ph.TEXT, False)
        t["elements"].extend(extra)
        d = ax.send_button_diag(t, t["elements"][4])
        left = [r["identifier"] for r in d["row_buttons"] if r["x_from_box_right"] < -800]
        self.assertEqual(left, [{"withheld": True, "length": 8, "has_digits": False}])
        self.assertNotIn(name, json.dumps(d))

    def test_r4_m_a_label_wrapped_in_isolate_marks_still_withholds_its_identifier(self):
        """Round 4 pins B, m-A, `send_button_diag`. Mutation E-b: the label side `_norm(x)`
        made `x.strip()` (line 1067); strip() keeps U+2068 and U+2069, so "jean-luc" would not
        be in `seen`. The button's only label is "Jean-Luc" wrapped in FSI and PDI (10
        characters), its identifier plain "Jean-Luc"."""
        chat = el("AXButton", 20, 700, 260, 69, desc="⁨Jean-Luc⁩",
                  path=[0, 0, 6, 1], identifier="Jean-Luc")
        self.assertEqual(len(chat["desc"]), 10)
        self.check_r4_withheld([chat], "Jean-Luc")

    def test_r4_m_a_label_with_sharp_s_still_withholds_an_ss_identifier(self):
        """Round 4 pins B, m-A, `send_button_diag`. Mutation L-b: the label side `.casefold()`
        made `.lower()` (line 1067); lower() keeps "ß", casefold() makes "ss". The button's
        only label is "Stra-ße", its identifier "Stra-sse" (code-like: a separator, no digit
        run)."""
        chat = el("AXButton", 20, 700, 260, 69, desc="Stra-ße", path=[0, 0, 6, 1],
                  identifier="Stra-sse")
        self.check_r4_withheld([chat], "Stra-sse")

    def test_r4_m_b_identifier_with_direction_mark_and_no_break_space_is_still_matched(self):
        """Round 4 pins B, m-B, `send_button_diag`. Mutation Q: the seen check on
        `s.casefold()` (the raw identifier) instead of `n.casefold()` (line 1054). The
        identifier is U+200E, "Jean-Luc", U+00A0; its normal form is code-like and equals the
        plain label "Jean-Luc"."""
        chat = el("AXButton", 20, 700, 260, 69, desc="Jean-Luc", path=[0, 0, 6, 1],
                  identifier="‎Jean-Luc ")
        self.check_r4_withheld([chat], "Jean-Luc")

    def test_r4_m_c_a_label_element_with_no_frame_counts(self):
        """Round 4 pins B, m-C, `send_button_diag`. Mutation I-b: `seen` restricted to
        elements with geometry (`if _box(e)`). A "Jean-Luc" text element carries no `pos` and
        no `size` (placed after the chat button, which has an identifier and no label)."""
        chat = el("AXButton", 20, 700, 260, 69, path=[0, 0, 6, 1], identifier="Jean-Luc")
        frameless = {"path": [0, 0, 3], "role": "AXStaticText", "value": "Jean-Luc"}
        self.assertNotIn("pos", frameless)
        self.assertNotIn("size", frameless)
        self.check_r4_withheld([chat, frameless], "Jean-Luc")

    def test_code_like_identifiers_are_reported(self):
        for ident in ("ChatInputSendButton", "send_button", "com.whatsapp.send", "mic-button"):
            with self.subTest(ident=ident):
                _, right = self.detail(self.tree(identifier=ident))
                self.assertIn(ident, [r["identifier"] for r in right])

    def test_buttons_off_the_row_are_not_listed(self):
        t = self.tree()
        t["elements"][-1]["pos"] = [1060, 300]
        d, right = self.detail(t)
        self.assertEqual(len(d["row_buttons"]), 2)


# ---- from test_probe_wake.py ----
class NativeWakeTest(unittest.TestCase):
    """axnative.wake_element: the checks before any key, with the AX and key calls faked."""

    def go(self, role="AXTextArea", holds=True, focused=True, focus_after_press=True,
           press_ok=True, post_ok=True):
        log = []
        state = {"focused": focused}

        def read(el):
            return {"value": ph.TEXT if holds else "draft", "value_kind": "str"}

        def is_focused(el):
            return state["focused"]

        def press(el):
            log.append("press_box")
            if focus_after_press:
                state["focused"] = True
            return press_ok

        def post(keys):
            log.append(("keys", tuple(keys)))
            return post_ok
        code, how = axnative.wake_element(
            "EL", lambda b: b.get("value") == ph.TEXT, role=lambda el: role, read=read,
            focused=is_focused, press=press, post=post, sleep=lambda s: None)
        return code, how, log

    def test_focused_box_gets_space_then_delete(self):
        code, how, log = self.go()
        self.assertEqual((code, how), ("ok", "focused"))
        self.assertEqual(log, [("keys", (axnative.KEY_SPACE, axnative.KEY_DELETE))])

    def test_unfocused_box_is_pressed_first(self):
        code, how, log = self.go(focused=False)
        self.assertEqual((code, how), ("ok", "pressed_box"))
        self.assertEqual(log[0], "press_box")

    def test_no_key_unless_the_box_is_focused(self):
        code, _, log = self.go(focused=False, focus_after_press=False)
        self.assertEqual(code, "box_not_focused")
        self.assertNotIn("keys", [x[0] for x in log if isinstance(x, tuple)])

    def test_no_key_unless_the_box_holds_exactly_the_text(self):
        code, _, log = self.go(holds=False)
        self.assertEqual((code, log), ("box_changed", []))

    def test_no_key_into_something_that_is_not_a_text_box(self):
        code, _, log = self.go(role="AXButton")
        self.assertEqual((code, log), ("not_text_box", []))

    def test_key_post_failure_is_reported(self):
        code, _, _ = self.go(post_ok=False)
        self.assertEqual(code, "keys_failed")

    def test_ax_wake_needs_whatsapp_pid(self):
        class Native:
            posted = []

            def whatsapp_pid(self):
                return None

            def wake_box(self, *a):
                self.posted.append(a)
                return "ok", "focused"
        n = Native()
        self.assertEqual(ax.wake(BOX_PATH, ph.TEXT, native=n), ("no_process", None))
        self.assertEqual(n.posted, [])

    def test_key_codes_are_space_and_backspace(self):
        self.assertEqual((axnative.KEY_SPACE, axnative.KEY_DELETE), (49, 51))
        self.assertEqual(axnative.KEY_CHARS, {49: " "})

    def test_ax_wake_for_a_clear_needs_an_empty_box(self):
        got = {}

        class Native:
            def whatsapp_pid(self):
                return 4242

            def wake_box(self, pid, path, check):
                got["check"] = check
                return "ok", "focused"
        ax.wake(BOX_PATH, "", native=Native())
        self.assertTrue(got["check"]({"value": None, "value_err": ax.AX_NO_VALUE, "nchars": 0}))
        self.assertTrue(got["check"]({"value": "", "nchars": 0}))
        self.assertFalse(got["check"]({"value": "x", "nchars": 1}))
        self.assertFalse(got["check"]({"value": None, "value_err": ax.AX_NO_VALUE, "nchars": 3}))
        self.assertFalse(got["check"]({"value": ph.TEXT}))

    def test_ax_wake_checks_exact_text(self):
        got = {}

        class Native:
            def whatsapp_pid(self):
                return 4242

            def wake_box(self, pid, path, check):
                got.update(pid=pid, path=path, check=check)
                return "ok", "focused"
        self.assertEqual(ax.wake(BOX_PATH, ph.TEXT, native=Native()), ("ok", "focused"))
        self.assertEqual((got["pid"], got["path"]), (4242, BOX_PATH))
        self.assertTrue(got["check"]({"value": ph.TEXT}))
        # I2: no difference is proven to be WhatsApp's own, a direction mark in the box neither.
        self.assertFalse(got["check"]({"value": LRM + ph.TEXT}))
        self.assertFalse(got["check"]({"value": ph.TEXT + "x"}))
        self.assertFalse(got["check"]({"value": None}))


# ---- from test_probe_wake.py ----
class NativeButtonTest(unittest.TestCase):
    def test_button_element_reads_identifier_and_subrole(self):
        attrs = {"AXRole": "AXButton", "AXIdentifier": "ChatInputSendButton",
                 "AXSubrole": "AXToggle", "AXDescription": LRM + "Send"}
        asked = []

        def attr(e, n):
            asked.append(n)
            return attrs.get(n)
        with mock.patch.object(axnative, "attr", attr):
            e = axnative._element("el", [0, 1, 6])
        for name in ("AXIdentifier", "AXSubrole"):
            self.assertIn(name, asked)
        self.assertEqual((e.get("identifier"), e.get("subrole"), e.get("desc")),
                         ("ChatInputSendButton", "AXToggle", LRM + "Send"))

    def press(self, attrs, is_label):
        done = []

        class AX:
            @staticmethod
            def AXUIElementPerformAction(el, name):
                done.append(el)
                return 0
        with mock.patch.object(axnative, "_libs", return_value=(None, AX)), \
                mock.patch.object(axnative, "cfstr", lambda s: s), \
                mock.patch.object(axnative, "attr", lambda e, n: attrs.get(n)), \
                mock.patch.object(axnative, "at_path", lambda pid, path, fn: fn("EL")):
            return axnative.press_path(4242, SEND_PATH, is_label), done

    def test_press_path_rechecks_role_and_label(self):
        send = {"AXRole": "AXButton", "AXDescription": LRM + "Send", "AXIdentifier": ph.SEND_ID}
        self.assertEqual(self.press(send, lambda d, t, i: d == LRM + "Send"), ("ok", ["EL"]))
        self.assertEqual(self.press(send, lambda d, t, i: False), ("label_changed", []))
        self.assertEqual(self.press(dict(send, AXRole="AXTextArea"), lambda d, t, i: True),
                         ("not_button", []))

    def test_press_path_hands_the_live_identifier_to_the_recheck(self):
        seen = []
        send = {"AXRole": "AXButton", "AXDescription": LRM + "Send", "AXIdentifier": ph.SEND_ID}
        self.press(send, lambda d, t, i: seen.append(i) or True)
        self.assertEqual(seen, [ph.SEND_ID])


# ---- from test_probe_fill_empty.py ----
class BoxStateTest(unittest.TestCase):
    def test_whatsapps_empty_box_is_empty(self):
        self.assertEqual(ax.box_state(box()), "empty")
        self.assertTrue(ax.is_empty_box(box()))

    def test_no_visible_character_is_empty(self):
        for v in ("", " ", "\n", " ", " ‎\n", "⁨⁩", "\t \r\n"):
            with self.subTest(v=repr(v)):
                self.assertEqual(ax.box_state(box(value=v, value_kind="str", value_err=None,
                                                  nchars=len(v))), "empty")

    def test_any_visible_character_is_a_draft(self):
        for v in ("a", " x ", "‎.", "\U0001F44D", "￼", "TEST from Alex, ignore",
                  OLD_PROBE_TEXT + " and more", OLD_PROBE_TEXT):
            with self.subTest(v=repr(v)):
                self.assertEqual(ax.box_state(box(value=v, value_kind="str", value_err=None,
                                                  nchars=len(v))), "draft")

    def test_no_string_but_a_character_count_is_a_draft(self):
        # Text the sender cannot read is still text someone may have typed.
        self.assertEqual(ax.box_state(box(nchars=5)), "draft")

    def test_no_proof_of_emptiness_is_unreadable(self):
        for kw in (dict(nchars=None),                       # count not offered
                   dict(value_err=-25204),                  # another error than "no value"
                   dict(value_err=None, value_kind="other"),  # a value of an unknown type
                   dict(nchars=True),                       # not a real count
                   dict(nchars=-1)):
            with self.subTest(kw=kw):
                self.assertEqual(ax.box_state(box(**kw)), "unreadable")

    def test_blank_string_with_a_larger_count_is_unreadable(self):
        self.assertEqual(ax.box_state(box(value="", value_kind="str", value_err=None, nchars=5)),
                         "unreadable")

    def test_placeholder_reported_as_value_is_empty_only_with_a_zero_count(self):
        ph_text = "Type a message"
        self.assertEqual(ax.box_state(box(value=ph_text, value_kind="str", value_err=None,
                                          nchars=0, placeholder=ph_text)), "empty")
        self.assertEqual(ax.box_state(box(value=ph_text, value_kind="str", value_err=None,
                                          nchars=None, placeholder=ph_text)), "draft")
        self.assertEqual(ax.box_state(box(value=ph_text, value_kind="str", value_err=None,
                                          nchars=14, placeholder=ph_text)), "draft")


# ---- from test_probe_fill_empty.py ----
class FakeCFRead:
    """Just enough CoreFoundation for axnative.read_text_box: type ids by ref name."""
    TYPES = {"cfstring": 7, "attributed": 62, "number": 22, "array": 19}

    def CFGetTypeID(self, ref):
        return self.TYPES.get(ref.split(":")[0], 99)

    def CFStringGetTypeID(self):
        return 7

    def CFAttributedStringGetTypeID(self):
        return 62

    def CFAttributedStringGetString(self, ref):
        return "cfstring:" + ref.split(":", 1)[1]

    def CFRelease(self, ref):
        pass


# ---- from test_probe_fill_empty.py ----
class NativeReadTextBoxTest(unittest.TestCase):
    def read(self, live, asked=None):
        """live: attribute name -> (err, ref). refs are 'kind:payload'."""
        def copy_attr(el, name):
            if asked is not None:
                asked.append(name)
            return live.get(name, (-25205, None))

        def to_py(ref):
            return ref.split(":", 1)[1] if ref and ref.startswith("cfstring:") else None

        def number(ref):
            return int(ref.split(":", 1)[1]) if ref.startswith("number:") else None
        with mock.patch.object(axnative, "_libs", lambda: (FakeCFRead(), None)), \
                mock.patch.object(axnative, "copy_attr", copy_attr), \
                mock.patch.object(axnative, "to_py", to_py), \
                mock.patch.object(axnative, "_cf_int", number):
            return axnative.read_text_box("el")

    def test_empty_uitextview_shape(self):
        self.assertEqual(self.read({"AXValue": (NO_VALUE, None),
                                    "AXNumberOfCharacters": (0, "number:0")}),
                         {"value": None, "value_kind": "none", "value_err": NO_VALUE,
                          "nchars": 0, "placeholder": None})

    def test_attribute_names_read(self):
        asked = []
        self.read({}, asked)
        self.assertEqual(asked, ["AXValue", "AXNumberOfCharacters", "AXPlaceholderValue"])

    def test_string_attributed_and_other_values(self):
        self.assertEqual(self.read({"AXValue": (0, "cfstring:hi"),
                                    "AXNumberOfCharacters": (0, "number:2"),
                                    "AXPlaceholderValue": (0, "cfstring:Type")}),
                         {"value": "hi", "value_kind": "str", "value_err": None, "nchars": 2,
                          "placeholder": "Type"})
        self.assertEqual(self.read({"AXValue": (0, "attributed:draft")})["value"], "draft")
        self.assertEqual(self.read({"AXValue": (0, "attributed:draft")})["value_kind"],
                         "attributed")
        other = self.read({"AXValue": (0, "array:x")})
        self.assertEqual((other["value"], other["value_kind"], other["value_err"]),
                         (None, "other", None))


# ---- from test_probe_fill_empty.py ----
class NativeElementTest(unittest.TestCase):
    def test_text_box_element_carries_the_box_shape(self):
        attrs = {"AXRole": "AXTextArea", "AXValue": None}
        with mock.patch.object(axnative, "attr", lambda e, n: attrs.get(n)), \
                mock.patch.object(axnative, "read_text_box", lambda e: dict(CATALYST_EMPTY)):
            e = axnative._element("el", [0, 1])
        self.assertEqual((e.get("value"), e.get("value_err"), e.get("nchars"), ax.box_state(e)),
                         (None, NO_VALUE, 0, "empty"))


# ---- from test_probe_fill_empty.py ----
class NativeSetTextRecheckTest(unittest.TestCase):
    def fill(self, live_box):
        sets = []

        class Ax:
            def AXUIElementSetAttributeValue(self, el, name, val):
                sets.append(name)
                return 0

        class CF:
            def CFStringCreateWithCString(self, *a):
                return "s"

            def CFRelease(self, ref):
                pass
        with mock.patch.object(axnative, "_libs", lambda: (CF(), Ax())), \
                mock.patch.object(axnative, "at_path", lambda pid, path, fn: fn("el")), \
                mock.patch.object(axnative, "cfstr", lambda s: s), \
                mock.patch.object(axnative, "attr", lambda e, n: "AXTextArea"), \
                mock.patch.object(axnative, "read_text_box", lambda e: dict(live_box)):
            return axnative.set_text(1, [0, 1], ph.TEXT, ax.is_empty_box, "value"), sets

    def test_live_empty_catalyst_box_is_written(self):
        self.assertEqual(self.fill(CATALYST_EMPTY), ("ok", ["AXValue"]))

    def test_live_draft_or_unreadable_box_is_not_written(self):
        self.assertEqual(self.fill(dict(CATALYST_EMPTY, nchars=4)), ("box_changed", []))
        self.assertEqual(self.fill(dict(CATALYST_EMPTY, value_err=-25204)), ("box_changed", []))
        self.assertEqual(self.fill(dict(CATALYST_EMPTY, value="x", value_kind="str",
                                        value_err=None, nchars=1)), ("box_changed", []))


# ---- from test_probe_bgsend.py ----
class PureViewTest(unittest.TestCase):
    def test_chat_view(self):
        self.assertEqual(ax.chat_view(open_tree(""), ph.HEADER, ph.DIGITS)[:2], (True, "ok"))
        self.assertEqual(ax.chat_view(list_only_tree(), ph.HEADER, ph.DIGITS)[:2],
                         (False, "chat_not_open"))
        t = open_tree("")
        t["elements"].append(el("AXTextField", 330, 660, 760, 30, value="", path=[0, 1, 9]))
        self.assertEqual(ax.chat_view(t, ph.HEADER, ph.DIGITS)[:2], (False, "box_ambiguous"))
        self.assertEqual(ax.chat_view({"ok": False, "error": "no_accessibility"}, ph.HEADER)[:2],
                         (False, "no_accessibility"))

    def test_chat_row_skips_the_open_conversation_header(self):
        t = open_tree("")
        t["elements"].append(el("AXTable", 0, 60, 300, 700, path=[0, 0]))  # the chat list
        row, code = ax.chat_row(t, ph.HEADER, ph.DIGITS)
        self.assertEqual(code, "ok")
        self.assertEqual(row["path"], [0, 0, 1])
        self.assertEqual(ax.chat_row(list_only_tree(2), ph.HEADER, ph.DIGITS), (None, "row_ambiguous"))
        self.assertEqual(ax.chat_row(list_only_tree(0), ph.HEADER, ph.DIGITS), (None, "row_not_found"))


# ---- from test_probe_bgsend.py ----
class FakeCFTree:
    def __init__(self, counts):
        self.counts = counts  # ref -> array length

    def CFArrayGetCount(self, ref):
        return self.counts[ref]

    def CFArrayGetValueAtIndex(self, ref, i):
        if not 0 <= i < self.counts[ref]:
            raise AssertionError("indexed past the end (aborts the real process)")
        return (ref, i)

    def CFGetTypeID(self, ref):
        return 7

    def CFArrayGetTypeID(self):
        return 7

    def CFRelease(self, ref):
        pass

    def CFStringCreateWithCString(self, a, b, c):
        return "cfstr"


# ---- from test_probe_bgsend.py ----
class NativeFillTest(unittest.TestCase):
    """axnative.set_text and _resolve with the CF/AX libraries faked: no grant needed."""

    class App:
        def windows(self):
            return 0, "wins"

    def test_resolve_bounds_checks_the_window_index(self):
        cf = FakeCFTree({"wins": 0})
        with mock.patch.object(axnative, "_libs", lambda: (cf, None)):
            self.assertIsNone(axnative._resolve(self.App(), [0, 1])[0])

    def test_resolve_bounds_checks_every_child_index(self):
        App = self.App
        cf = FakeCFTree({"wins": 1, "kids": 2})
        with mock.patch.object(axnative, "_libs", lambda: (cf, None)), \
                mock.patch.object(axnative, "copy_attr", lambda e, n: (0, "kids")):
            self.assertIsNone(axnative._resolve(App(), [0, 5])[0])
            self.assertEqual(axnative._resolve(App(), [0, 1])[0], ("kids", 1))

    def fill(self, live, how="value", before=lambda b: b["value"] == ""):
        sets = []

        class Ax:
            def AXUIElementSetAttributeValue(self, el, name, val):
                sets.append(name)
                return 0
        names = {}

        def cfstr(s):
            names[s] = s
            return s
        with mock.patch.object(axnative, "_libs", lambda: (FakeCFTree({}), Ax())), \
                mock.patch.object(axnative, "at_path", lambda pid, path, fn: fn("el")), \
                mock.patch.object(axnative, "cfstr", cfstr), \
                mock.patch.object(axnative, "attr", lambda e, n: live.get(n)), \
                mock.patch.object(axnative, "read_text_box",
                                  lambda e: {"value": live.get("AXValue")}), \
                mock.patch.object(axnative.c_void_p, "in_dll", lambda *a: "true"):
            code = axnative.set_text(1, [0, 1], ph.TEXT, before, how)
        return code, sets

    def test_set_text_rechecks_the_live_box_first(self):
        self.assertEqual(self.fill({"AXRole": "AXButton", "AXValue": ""}), ("not_text_box", []))
        self.assertEqual(self.fill({"AXRole": "AXTextArea", "AXValue": "a draft"}),
                         ("box_changed", []))
        self.assertEqual(self.fill({"AXRole": "AXTextArea", "AXValue": None}), ("box_changed", []))
        self.assertEqual(self.fill({"AXRole": "AXTextArea", "AXValue": ""}), ("ok", ["AXValue"]))
        self.assertEqual(self.fill({"AXRole": "AXTextField", "AXValue": ""}, how="selected"),
                         ("ok", ["AXFocused", "AXSelectedText"]))
        self.assertEqual(self.fill({"AXRole": "AXTextArea", "AXValue": ""}, how="typing"),
                         ("bad_how", []))


# NativeRowTest (axnative.open_row) moved to test_sender_ladder_ax.NativeRowActTest with the
# ladder: the row re-check and the row-like roles are pinned there per level.


# ---- from test_probe_diag.py ----
class HeaderNormTest(unittest.TestCase):
    def test_wrapped_phone_header_matches_typed_name(self):
        self.assertEqual(ax.header_check(phone_tree(), SHOWN, ph.TEXT, PHONE)[:2], (True, "ok"))

    def test_without_digits_the_normalized_name_still_matches(self):
        self.assertEqual(ax.header_check(phone_tree(), SHOWN, ph.TEXT)[:2], (True, "ok"))

    def test_phone_header_split_from_you_matches_on_digits(self):
        t = phone_tree(label="⁨+1 (555) 010-4434⁩")
        self.assertEqual(ax.header_check(t, SHOWN, ph.TEXT, PHONE)[:2], (True, "ok"))

    def test_header_in_name_field_counts(self):
        self.assertEqual(ax.header_check(phone_tree(field="name"), SHOWN, ph.TEXT, PHONE)[:2],
                         (True, "ok"))

    def test_other_number_does_not_match(self):
        t = phone_tree(label="+1 (555) 010-4435 (You)")
        self.assertEqual(ax.header_check(t, SHOWN, ph.TEXT, PHONE)[:2], (False, "header_not_found"))

    def test_digits_only_in_chat_list_do_not_match(self):
        t = phone_tree(label="Somebody Else")
        self.assertEqual(ax.header_check(t, SHOWN, ph.TEXT, PHONE)[:2], (False, "header_not_found"))

    def test_digit_match_needs_a_phone_header_name(self):
        """A name header ("Probe Self (You)") never matches on digits."""
        t = ph.good_tree()
        t["elements"][3]["value"] = "+999 555 00077"
        self.assertEqual(ax.header_check(t, ph.HEADER, ph.TEXT, ph.DIGITS)[:2],
                         (False, "header_not_found"))

# ---- from test_probe_diag.py ----
class AxDiagTest(unittest.TestCase):
    def test_odd_role_names_are_not_copied(self):
        t = phone_tree()
        t["elements"][2]["role"] = "Jane Doe +1 555"
        d = ax.ax_diag(t, SHOWN, PHONE)
        self.assertIn("other", d["roles"])
        self.assertNotIn("Jane", json.dumps(d))


# ---- from test_probe_diag.py ----
class SnapshotFallbackTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name) / "home"
        status._last_snapshot.update(t=0.0, counts=None)

    def tearDown(self):
        self._tmp.cleanup()

    def test_status_falls_back_to_a_snapshot_copy(self):
        db = ph.make_db(self.home, [(1, 1, 0, 1_800_000_000, "x"), (2, 1, 1, 1_800_000_000, "y")])
        real = status.db_counts

        def ro_fails(p, now, params="mode=ro"):
            if params == "mode=ro":
                raise sqlite3.DatabaseError("file is not a database")
            return real(p, now, params)
        status.db_counts = ro_fails
        try:
            s = status.snapshot(self.home, now=1_800_000_000, running=lambda: True,
                                console=lambda: False)
        finally:
            status.db_counts = real
        self.assertEqual((s["db_mode"], s["db_readable"], s["messages_total"]), ("snapshot", True, 2))
        self.assertEqual(s["db_error"], "DatabaseError:notadb")
        self.assertEqual(os.listdir(common.app_support(self.home)), [])
        self.assertTrue(db.exists())

    def test_schema_error_is_not_retried(self):
        def fn(p, params):
            if params == "mode=ro":
                raise status.SchemaError("x")
            return "read from the snapshot"
        db = ph.make_db(self.home, [(1, 1, 0, 1_800_000_000, "x")])
        with self.assertRaises(status.SchemaError):
            status.read_db(db, fn, common.app_support(self.home))


class SendButtonIdentifierTest(unittest.TestCase):
    """Plan S2: press `ChatBar_SendButton`. The live proof (2026-10-23 17:01) found WhatsApp's
    Send button by that identifier; a button labelled Send without it is not pressed."""

    def test_send_needs_the_chatbar_identifier(self):
        t = wa_tree(ph.TEXT, True)
        self.assertEqual(ax.find_send_button(t, t["elements"][4])[0]["path"], SEND_PATH)
        for ident in (None, "ChatBar_MicButton", "chatbar_sendbutton", "ChatBar_SendButton2",
                      LRM + "ChatBar_SendButton"):
            with self.subTest(ident=ident):
                t = wa_tree(ph.TEXT, True, send_id=ident)
                self.assertEqual(ax.find_send_button(t, t["elements"][4]), (None, None))

    def test_identifier_alone_is_not_enough(self):
        t = wa_tree(ph.TEXT, True, send_label=LRM + "Record voice message")
        self.assertEqual(ax.find_send_button(t, t["elements"][4]), (None, None))

    def test_press_recheck_needs_the_identifier_too(self):
        seen = {}

        class Native:
            def whatsapp_pid(self):
                return 4242

            def press_path(self, pid, path, is_label):
                seen["fn"] = is_label
                return "ok"
        ax.press_button(SEND_PATH, "Send", native=Native())
        fn = seen["fn"]
        self.assertTrue(fn(LRM + "Send", None, "ChatBar_SendButton"))
        for ident in (None, "", "ChatBar_MicButton", "chatbar_sendbutton"):
            self.assertFalse(fn(LRM + "Send", None, ident), ident)


class SendShowingTest(unittest.TestCase):
    """Review I-1: `send_showing` is the clear read-back's reader, strict the safe way (True
    whenever any AXButton carries a Send label); `find_send_button`, the press reader, keeps its
    exact rule (one button, SEND_ID, in the box's row) and stays unsure the other way."""

    def second_send(self, t, **kw):
        t["elements"].append(ph.el("AXButton", 1150, 725, 30, 30, desc=LRM + "Send",
                                   path=[0, 1, 7], **kw))
        return t

    def test_find_send_button_unchanged(self):
        # two Send buttons, a Send button without SEND_ID, one outside the row: still no press
        # target; the one right button is still found
        t = self.second_send(wa_tree(ph.TEXT, True), identifier=ph.SEND_ID)
        self.assertEqual(ax.find_send_button(t, t["elements"][4]), (None, None))
        t = wa_tree(ph.TEXT, True, send_id=None)
        self.assertEqual(ax.find_send_button(t, t["elements"][4]), (None, None))
        t = wa_tree(ph.TEXT, True)
        t["elements"][-1]["pos"] = [1110, 100]
        self.assertEqual(ax.find_send_button(t, t["elements"][4]), (None, None))
        t = wa_tree(ph.TEXT, True)
        button, label = ax.find_send_button(t, t["elements"][4])
        self.assertEqual((button["path"], label), (SEND_PATH, "Send"))

    def test_send_showing_is_true_for_any_send_labelled_button(self):
        cases = (("one, right", wa_tree(ph.TEXT, True)),
                 ("one, no identifier", wa_tree(ph.TEXT, True, send_id=None)),
                 ("one, wrong identifier", wa_tree(ph.TEXT, True, send_id="ChatBar_MicButton")),
                 ("Send message label", wa_tree(ph.TEXT, True, send_label=LRM + "Send message")),
                 ("two", self.second_send(wa_tree(ph.TEXT, True), identifier=ph.SEND_ID)))
        for name, t in cases:
            with self.subTest(name):
                self.assertIs(ax.send_showing(t), True)
        t = wa_tree(ph.TEXT, True)
        t["elements"][-1]["pos"] = [1110, 100]  # outside the row
        self.assertIs(ax.send_showing(t), True)
        t = wa_tree(ph.TEXT, True)
        t["elements"][-1]["pos"] = [100, 725]  # left of the box
        self.assertIs(ax.send_showing(t), True)
        t = wa_tree(ph.TEXT, True)
        t["elements"][-1].pop("pos")  # no frame at all
        self.assertIs(ax.send_showing(t), True)

    def test_send_showing_is_false_without_a_send_labelled_button(self):
        self.assertIs(ax.send_showing(wa_tree("", False)), False)  # the voice button only
        for lab in ("Sends", "Send voice message", "Resend", "send", ""):
            with self.subTest(lab):
                self.assertIs(ax.send_showing(wa_tree(ph.TEXT, True, send_label=lab)), False)
        # a label on something that is no button (a message that says "Send") does not count
        t = wa_tree("", False)
        t["elements"].append(ph.el("AXStaticText", 400, 300, 60, 20, value="Send", desc="Send",
                                   path=[0, 1, 9]))
        self.assertIs(ax.send_showing(t), False)
        for snap in ({}, {"elements": []}, {"elements": [None, "x", 3]}):
            self.assertIs(ax.send_showing(snap), False)


# ---- from test_probe_app.py ----
OK1 = {"ok": True, "windows": 1, "elements": [{"role": "AXWindow"}], "frontmost": False}
NOWIN = {"ok": True, "windows": 0, "elements": [], "frontmost": False}
BUSY = {"ok": False, "error": "ax_cannot_complete", "ax_err": -25204}
DENIED = {"ok": False, "error": "no_accessibility", "ax_err": -25211}


class FakeApp:
    def __init__(self, native):
        self.native = native

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

class FakeNative:
    RETRYABLE = axnative.RETRYABLE

    def __init__(self, snaps, pid=4242, reopen_ok=True, front_ok=True):
        self.snaps, self.pid, self.reopen_ok, self.calls = list(snaps), pid, reopen_ok, []
        self.front_ok = front_ok

    def whatsapp_pid(self):
        return self.pid

    def snapshot_once(self, pid, limit):
        self.calls.append("snapshot")
        s = self.snaps.pop(0)
        if isinstance(s, Exception):
            raise s
        return dict(s)

    def reopen(self):
        self.calls.append("reopen")
        return self.reopen_ok

    def reopen_front(self):
        self.calls.append("reopen_front")
        return self.front_ok

    def open_main_window(self, pid):
        # the menu item press (2026-12-23) cannot be made here, so the old reopen path runs
        # (test_sender_found_live covers the press itself)
        self.calls.append("open_main_window")
        return False

    def App(self, pid):
        return FakeApp(self)

class RecoveryTest(unittest.TestCase):
    def snap(self, native):
        waits = []
        return ax.snapshot(native=native, sleep=waits.append), waits

    def test_busy_app_is_reopened_and_read_again(self):
        n = FakeNative([BUSY, OK1])
        s, waits = self.snap(n)
        self.assertTrue(s["ok"])
        self.assertEqual(s["recovery"], ["reopen"])
        self.assertEqual(n.calls, ["snapshot", "reopen", "snapshot"])
        self.assertEqual(waits, [3])

    def test_no_window_is_reopened_then_brought_forward_once(self):
        # 2026-12-20, the Pro: WhatsApp's window on another desktop (a full-screen app in
        # front) is not in AX's window list, and the background reopen does not switch to it.
        n = FakeNative([NOWIN, NOWIN, OK1])
        s, waits = self.snap(n)
        self.assertEqual(s["windows"], 1)
        self.assertEqual(s["recovery"], ["open_main_failed", "reopen", "reopen_front"])
        self.assertEqual(n.calls, ["snapshot", "open_main_window", "reopen", "snapshot",
                                   "reopen_front", "snapshot"])
        self.assertEqual(waits, [3, 5])

    def test_background_reopen_that_works_never_brings_forward(self):
        n = FakeNative([NOWIN, OK1])
        s, _ = self.snap(n)
        self.assertEqual(s["recovery"], ["open_main_failed", "reopen"])
        self.assertNotIn("reopen_front", n.calls)

    def test_failed_front_reopen_is_its_own_code_and_still_blind(self):
        n = FakeNative([NOWIN, NOWIN, NOWIN], front_ok=False)
        s, _ = self.snap(n)
        self.assertEqual(s["recovery"], ["open_main_failed", "reopen", "reopen_front_failed"])
        self.assertTrue(s["blind"])

    def test_busy_app_is_only_retried_never_brought_forward(self):
        n = FakeNative([BUSY, BUSY, OK1])
        s, _ = self.snap(n)
        self.assertEqual(s["recovery"], ["reopen", "retry"])
        self.assertNotIn("reopen_front", n.calls)

    def test_recovery_codes_are_known(self):
        for c in ("reopen", "reopen_failed", "retry", "reopen_front", "reopen_front_failed"):
            self.assertIn(c, ax.RECOVERY_CODES)

    def test_recovery_stops_after_two_tries(self):
        n = FakeNative([BUSY, BUSY, BUSY])
        s, _ = self.snap(n)
        self.assertEqual((s["ok"], s["error"], s["recovery"]),
                         (False, "ax_cannot_complete", ["reopen", "retry"]))
        self.assertEqual(n.calls.count("snapshot"), 3)

    def test_missing_grant_is_not_retried(self):
        n = FakeNative([DENIED, DENIED, DENIED])
        s, waits = self.snap(n)
        self.assertEqual(n.calls, ["snapshot"])
        self.assertEqual((s["error"], s["ax_err"], s["recovery"], waits),
                         ("no_accessibility", -25211, [], []))

    def test_no_process(self):
        n = FakeNative([], pid=None)
        s, _ = self.snap(n)
        self.assertEqual(s["error"], "no_process")

    def test_exception_is_a_fixed_code(self):
        n = FakeNative([OSError("dlopen /secret/path")])
        s, _ = self.snap(n)
        self.assertEqual((s["ok"], s["error"], s["exc"]), (False, "ax_exception", "OSError"))
        self.assertNotIn("secret", json.dumps(s))

class NativeTest(unittest.TestCase):
    """Real ctypes calls that need no Accessibility grant."""

    def test_cfstring_round_trip_keeps_marks_and_no_break_spaces(self):
        s = "⁨+1 (555) 010-4434⁩ (You)"
        self.assertEqual(axnative.to_py(axnative.cfstr(s)), s)

    def test_ax_error_codes(self):
        self.assertEqual(axnative.error_code(-25211), "no_accessibility")
        self.assertEqual(axnative.error_code(-25204), "ax_cannot_complete")
        self.assertEqual(axnative.error_code(-1), "ax_error")

    def test_snapshot_refuses_without_trust(self):
        with mock.patch.object(axnative, "trusted", return_value=False):
            self.assertEqual(axnative.snapshot_once(1, 10),
                             {"ok": False, "error": "no_accessibility", "ax_err": -25211})
            self.assertEqual(axnative.press_path(1, [0], lambda *a: True), "no_accessibility")

    def test_reopen_stays_in_the_background_and_reopen_front_does_not(self):
        calls = []

        def fake_run(args, **kw):
            calls.append(args)
            return subprocess.CompletedProcess(args, 0, "", "")
        with mock.patch.object(axnative.subprocess, "run", fake_run):
            self.assertTrue(axnative.reopen())
            self.assertTrue(axnative.reopen_front())
        self.assertEqual(calls, [["/usr/bin/open", "-g", "-b", axnative.BUNDLE_ID],
                                 ["/usr/bin/open", "-b", axnative.BUNDLE_ID]])

    def test_reopen_front_timeout_is_false(self):
        def fake_run(args, **kw):
            raise subprocess.TimeoutExpired(args, 20)
        with mock.patch.object(axnative.subprocess, "run", fake_run):
            self.assertFalse(axnative.reopen_front())

    def test_pid_is_scoped_to_this_user(self):
        calls = []

        def fake_run(args, **kw):
            calls.append(args)
            return subprocess.CompletedProcess(args, 0, "321\n", "")
        with mock.patch.object(axnative.subprocess, "run", fake_run):
            self.assertEqual(axnative.whatsapp_pid(uid=502), 321)
        self.assertEqual(calls[0], ["/usr/bin/pgrep", "-x", "-U", "502", "WhatsApp"])

    def test_two_whatsapp_processes_is_no_pid(self):
        def fake_run(args, **kw):
            return subprocess.CompletedProcess(args, 0, "321\n654\n", "")
        with mock.patch.object(axnative.subprocess, "run", fake_run):
            self.assertIsNone(axnative.whatsapp_pid(uid=502))


class ComposeDiagTest(unittest.TestCase):
    def diag(self, value, extra=()):
        return ax.compose_diag(ph.good_tree(text=value, extra=extra), ph.TEXT, ph.HEADER,
                               ph.DIGITS)

    def test_empty_box(self):
        d = self.diag("")
        self.assertEqual((d["text_boxes"], d["boxes"][0]["empty"], d["boxes"][0]["equals"]),
                         (1, True, False))
        self.assertEqual(d["boxes"][0]["len_delta"], -len(ph.TEXT))

    def test_whitespace_and_marks_still_equal_after_normalising(self):
        v = "\u2068" + ph.TEXT.replace(" ", "\u00a0") + "\n"
        b = self.diag(v)["boxes"][0]
        self.assertEqual((b["equals"], b["contains"], b["had_format_chars"], b["multiline"],
                          b["len_delta"]), (True, True, True, True, 0))

    def test_extra_text_contains_but_does_not_equal(self):
        b = self.diag("old draft " + ph.TEXT)["boxes"][0]
        self.assertEqual((b["equals"], b["contains"], b["len_delta"]),
                         (False, True, len("old draft ")))

    def test_which_view(self):
        bubble = ph.el("AXStaticText", 340, 400, 300, 20, value=ph.TEXT, path=[0, 1, 3])
        d = self.diag("", extra=(bubble,))
        self.assertEqual((d["header_seen"], d["header_above_a_box"], d["text_outside_box"],
                          d["windows"]), (True, True, True, 1))
        d = self.diag("")
        self.assertFalse(d["text_outside_box"])

    def test_flags_only_no_values(self):
        d = self.diag("old draft " + ph.TEXT)
        blob = json.dumps(d, ensure_ascii=False)
        for secret in ("old draft", ph.TEXT, ph.HEADER, ph.DIGITS):
            self.assertNotIn(secret, blob)


class OldProbeTextTest(unittest.TestCase):
    def test_the_probes_test_text_is_now_a_draft_like_any_other(self):
        self.assertEqual(ax.box_state(box(value=OLD_PROBE_TEXT, value_kind="str", value_err=None,
                                          nchars=len(OLD_PROBE_TEXT))), "draft")
        self.assertFalse(hasattr(ax, "is_probe_box"))
        self.assertFalse(hasattr(ax, "activate") or hasattr(ax, "press_enter"))
        self.assertFalse(hasattr(axnative, "post_return"))


if __name__ == "__main__":
    unittest.main()
