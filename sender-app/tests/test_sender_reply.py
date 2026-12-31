"""Send as a reply (round 2f part 2, Task 3): a job with `reply` goes out as a real WhatsApp
reply to the tagged text message, with every safety rule of a plain send. The quote bar's shape
is the one both Macs measured (build/2026-12-21-reply-probe.md, Answers for Task 3, item 4): an
AXTextArea directly above the compose box whose description holds the quoted text with its
writer, and an AXButton to its right whose description is `Remove quoted message`. Fake AX and
fixture DBs only."""
from __future__ import annotations

import json
import re
import unittest
from unittest import mock

import helpers
import sender_helpers as ph
from contents_helpers import T0, bubbles, msgs
from sender import ax, axnative, reply, sender
from sender_helpers import el
from test_sender_contents import M, BubbleWa
from test_sender_agent import AgentCase
from test_sender_flow import FLOW, LRM, names, step, steps
from test_sender_reply_probe import ProbeWa, acted, tag

QUOTE_PATH = [0, 1, 10]
QCLOSE_PATH = [0, 1, 11]
REMOVE = "Remove quoted message"
REPLY_FLOW = ["app_running", "db_baseline", "stray", "open_chat", "contents", "reply", "fill",
              "wake", "header_check", "contents_filled", "quote_filled", "contents_press", "quote_press",
              "pre_press", "send", "db_confirm"]


def quote_bar(text, author=ph.HEADER, frame=(340, 670, 700, 34), close=(1042, 660, 29, 38),
              close_desc=REMOVE, value=None):
    """The quote bar as measured: the text area above the box (its desc: the writer, comma
    space, the quoted text; U+200E-marked as WhatsApp's strings) and its close button to its
    right, overlapping it vertically. In the fake window the box is at [330, 720, 760, 40]."""
    out = [el("AXTextArea", *frame, value=value, desc=LRM + author + ", " + text,
              path=QUOTE_PATH)]
    if close is not None:
        out.append(el("AXButton", *close, desc=LRM + close_desc, path=QCLOSE_PATH))
    return out


def reply_job(message, **over):
    return dict(ph.job(), reply=tag(message), **over)


def group_rcpt():
    return dict(ph.rcpt(url=False), group=True)


class ReplyWa(ProbeWa):
    """ProbeWa with the measured quote bar (quote_bar) while a quote is open, and the live
    menu bar rule: Reply to Last Message is disabled when the newest message is the instructor's own.
    menu=None: AXShowMenu answers `show` ("ok" as the Air did, or "failed") and no menu opens;
    menu_delay: menu reads that find no menu yet after AXShowMenu (a slower Mac); quoted: the
    text a started quote shows instead of the message's own; types: {db index: ZMESSAGETYPE}
    for the fixture DB (7: a link message); bar: the quote bar's elements (quote_bar)."""

    def __init__(self, menu_delay=0, show="ok", quoted=None, types=None, bar=quote_bar, **kw):
        super().__init__(**kw)
        self.menu_delay, self.show, self.quoted, self.bar = menu_delay, show, quoted, bar
        self.menu_wait, self.sent_quote = 0, "never pressed"
        self.labels = []  # the labels perform was asked to re-check
        if types:
            ProbeWa.made += 1
            self.db_path = ph.make_db(
                helpers.FAKE_HOME / "probe" / str(ProbeWa.made),
                [(i + 1, 1, me, ts, text, types.get(i, 0))
                 for i, (me, ts, text) in enumerate(self.db)])

    def ax_snapshot(self):
        snap = BubbleWa.ax_snapshot(self)
        if self.open and self.quote is not None:
            snap["elements"] = list(snap["elements"]) + self.bar(self.quote)
        return snap

    def perform(self, path, action, role, label=None):
        """label: the snapshot's label of the element (ax.perform): the element now at path
        must still carry it, else label_changed and nothing is done (as axnative.perform)."""
        self.calls.append(("perform", tuple(path), action, role))
        if label is not None and list(path) == QCLOSE_PATH:
            self.labels.append(label)
            now = next((e for e in (self.bar(self.quote) if self.quote is not None else [])
                        if e.get("path") == QCLOSE_PATH), None)
            if now is None:
                return "gone"
            if ax._norm(now["desc"]) != label:
                return "label_changed"
        elif label is not None:
            self.labels.append(label)
            now = next((e for e in bubbles(self.screen, self.fmt, gap=self.gap)
                        if e["path"] == list(path)), None)
            if now is None:
                return "gone"
            if ax._norm(now["desc"]) != label:
                return "label_changed"
        i = self._bubble(path)
        if action == "AXShowMenu" and i is not None:
            if self.menu is None:
                return self.show
            self.menu_open, self.menu_of, self.menu_wait = True, i, self.menu_delay
            return "ok"
        if action == "AXPress" and list(path) == QCLOSE_PATH and self.quote is not None:
            if self.closes:
                self.quote = None
            return "ok"
        return "failed"

    def menu_titles(self):
        self.calls.append(("menu_titles",))
        if not self.menu_open:
            return None
        if self.menu_wait > 0:
            self.menu_wait -= 1
            return None
        return list(self.menu)

    def press_menu_item(self, title):
        out = super().press_menu_item(title)
        if out == "ok" and title == "Reply" and self.quoted is not None:
            self.quote = self.quoted
        return out

    def press_menu_bar(self, menu, item):
        self.calls.append(("press_menu_bar", menu, item))
        if not (self.last_menu and menu == "Chat" and item == "Reply to Last Message"):
            return "no_item"
        if self.db[-1][0]:
            return "disabled"  # the newest is the instructor's own: the item is disabled (live, the Air)
        self.quote = self.quoted if self.quoted is not None else self.db[-1][2]
        return "ok"

    def press_button(self, path, label):
        self.sent_quote = self.quote
        out = super().press_button(path, label)
        if self.sent_text is not None:
            self.quote = None  # a sent reply takes its quote bar with it
        return out


def go(ops, message, rcpt=None, **over):
    return sender.run_send(reply_job(message, **over), rcpt or ph.rcpt(), ops)


def typed(ops):
    return [c for c in ops.calls if isinstance(c, tuple) and c[0] in ("set_text", "wake")]


def presses(ops):
    return [c for c in ops.calls if isinstance(c, tuple) and c[0] in (
        "perform", "press_menu_item", "press_menu_bar", "press_button")]


# ---- the quote-aware box rule, on the measured shapes ----

AIR = {"quote": (427, 806, 974, 34), "close": (1403, 796, 29, 38), "box": (464, 865, 923, 21)}
PRO = {"quote": (618, 888, 865, 34), "close": (1484, 878, 20, 33), "box": (670, 946, 780, 21)}


def measured_tree(mac, box_value="", close_desc=REMOVE, close=True, quote_value=None,
                  quoted="Probe 1"):
    """A window with both Macs' measured frames: the header high in the pane, the quote bar,
    its close button and the compose box at the bottom."""
    els = [el("AXWindow", 0, 0, 1600, 1000, title="WhatsApp", path=[0]),
           el("AXStaticText", 20, 100, 260, 20, value=ph.HEADER, path=[0, 0, 1]),
           el("AXGroup", 400, 0, 1200, 1000, path=[0, 1]),
           el("AXStaticText", 640, 20, 300, 30, value=ph.HEADER, path=[0, 1, 0]),
           el("AXTextArea", *mac["box"], value=box_value, path=[0, 1, 5])]
    els += quote_bar(quoted, frame=mac["quote"], close=mac["close"] if close else None,
                     close_desc=close_desc, value=quote_value)
    return {"ok": True, "frontmost": True, "truncated": False, "windows": 1, "elements": els}


def box_frame(e):
    return list(e["pos"]) + list(e["size"])


class QuoteBoxRuleTest(unittest.TestCase):
    def test_both_macs_measured_quote_bar_is_not_a_compose_box(self):
        for name, mac in (("air", AIR), ("pro", PRO)):
            with self.subTest(mac=name):
                snap = measured_tree(mac)
                # today's rule, and every look before a quote is started, stays as it was
                self.assertEqual(ax.chat_view(snap, ph.HEADER, ph.DIGITS)[:2],
                                 (False, "box_ambiguous"))
                ok, code, box = ax.chat_view(snap, ph.HEADER, ph.DIGITS, quote=True)
                self.assertEqual((ok, code), (True, "ok"))
                self.assertEqual(box_frame(box), list(mac["box"]))
                q, b = ax.quote_parts(snap)
                self.assertEqual((box_frame(q), box_frame(b)), (list(mac["quote"]),
                                                                list(mac["close"])))

    def test_a_second_text_area_without_the_close_button_is_still_ambiguous(self):
        for kw in ({"close": False}, {"close_desc": "Cancel reply"},
                   {"close_desc": "Remove quoted message now"}):
            with self.subTest(kw=kw):
                snap = measured_tree(AIR, **kw)
                self.assertEqual(ax.chat_view(snap, ph.HEADER, ph.DIGITS, quote=True)[:2],
                                 (False, "box_ambiguous"))
                self.assertEqual(ax.quote_parts(snap), (None, None))

    def test_a_close_button_not_beside_the_bar_does_not_make_it_a_quote(self):
        snap = measured_tree(AIR)
        btn = next(e for e in snap["elements"] if e.get("path") == QCLOSE_PATH)
        btn["pos"] = [100, 796]  # left of the bar
        self.assertEqual(ax.chat_view(snap, ph.HEADER, ph.DIGITS, quote=True)[:2],
                         (False, "box_ambiguous"))
        btn["pos"] = [1403, 600]  # right of it but not level with it
        self.assertEqual(ax.chat_view(snap, ph.HEADER, ph.DIGITS, quote=True)[:2],
                         (False, "box_ambiguous"))

    def test_a_third_text_area_is_ambiguous_even_with_a_quote(self):
        snap = measured_tree(PRO)
        snap["elements"].append(el("AXTextArea", 670, 700, 780, 21, value="", path=[0, 1, 9]))
        self.assertEqual(ax.chat_view(snap, ph.HEADER, ph.DIGITS, quote=True)[:2],
                         (False, "box_ambiguous"))

    def test_two_close_buttons_are_no_quote(self):
        snap = measured_tree(AIR)
        snap["elements"].append(el("AXButton", 1403, 810, 29, 20, desc=REMOVE, path=[0, 1, 12]))
        self.assertEqual(ax.quote_parts(snap), (None, None))

    def test_no_quote_open_reads_exactly_as_today(self):
        for snap in (ph.good_tree(), ph.good_tree(text=""), measured_tree(AIR, close=False)):
            for text in (ph.TEXT, ""):
                self.assertEqual(ax.chat_view(snap, ph.HEADER, ph.DIGITS, quote=True),
                                 ax.chat_view(snap, ph.HEADER, ph.DIGITS))
                self.assertEqual(ax.header_check(snap, ph.HEADER, text, ph.DIGITS, quote=True),
                                 ax.header_check(snap, ph.HEADER, text, ph.DIGITS))

    def test_header_check_finds_the_compose_box_under_a_quote(self):
        for qv in (None, ph.TEXT):  # even a quote bar whose value is the job's text
            with self.subTest(quote_value=qv):
                snap = measured_tree(PRO, box_value=ph.TEXT, quote_value=qv)
                ok, code, box = ax.header_check(snap, ph.HEADER, ph.TEXT, ph.DIGITS, quote=True)
                self.assertEqual((ok, code), (True, "ok"))
                self.assertEqual(box_frame(box), list(PRO["box"]))
        # the quote bar alone holding the text is never the box
        snap = measured_tree(PRO, box_value="", quote_value=ph.TEXT)
        self.assertEqual(ax.header_check(snap, ph.HEADER, ph.TEXT, ph.DIGITS, quote=True)[:2],
                         (False, "box_mismatch"))

    def test_quote_ok_holds_the_tagged_texts_first_20_visible_characters(self):
        row = {"from_me": False, "text": "Probe 1 is a long message with more words in it",
               "at": float(T0)}
        snap = measured_tree(AIR, quoted="Probe 1 is a long message with more...")
        _, _, box = ax.chat_view(snap, ph.HEADER, ph.DIGITS, quote=True)
        self.assertTrue(reply.quote_ok(snap, box, row))
        other = measured_tree(AIR, quoted="Probe 2 is a long message")
        _, _, obox = ax.chat_view(other, ph.HEADER, ph.DIGITS, quote=True)
        self.assertFalse(reply.quote_ok(other, obox, row))
        plain = ph.good_tree(text="")
        _, _, pbox = ax.chat_view(plain, ph.HEADER, ph.DIGITS)
        self.assertFalse(reply.quote_ok(plain, pbox, row))

    def test_close_words_hold_the_measured_close_button(self):
        self.assertIn(REMOVE, reply.CLOSE_WORDS)

    def test_the_probe_reads_the_measured_quote_bar_and_closes_it(self):
        ops = ReplyWa()
        res = sender.run_send(dict(ph.job(), dry=True, probe="reply", reply=tag(M[2])),
                              ph.rcpt(), ops)
        p = res["probe"]
        self.assertEqual((res["state"], res["code"]), ("dry", "probe_done"))
        self.assertEqual(p["how"], "menu")
        self.assertIs(p["quote"]["holds_text"], True)
        self.assertIn(REMOVE, p["quote"]["buttons"])
        self.assertIs(p["closed"], True)
        self.assertIsNone(ops.quote)


# ---- the reply send ----

class ReplySendTest(unittest.TestCase):
    def test_a_reply_job_replies_on_the_tagged_bubble_types_and_presses_send_once(self):
        ops = ReplyWa()
        res = go(ops, M[2])  # an older message from the client
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("sent", "ok", True), res)
        self.assertIs(res["reply"], True)
        self.assertEqual(steps(res), REPLY_FLOW)
        self.assertEqual((step(res, "reply")["ok"], step(res, "reply")["code"],
                          step(res, "reply")["path"]), (True, "ok", "bubble"))
        for name in ("quote_filled", "quote_press"):
            self.assertEqual((step(res, name)["ok"], step(res, name)["code"]), (True, "ok"))
        self.assertIn(("perform", (0, 1, 26), "AXShowMenu", "AXStaticText"), ops.calls)
        self.assertEqual([c for c in ops.calls if c[0] == "press_menu_item"],
                         [("press_menu_item", "Reply")])
        self.assertNotIn("press_menu_bar", names(ops))
        self.assertEqual([c for c in ops.calls if c[0] == "press_button"],
                         [("press_button", (0, 1, 6), "Send")])
        self.assertEqual((ops.sent_text, ops.sent_quote), (ph.TEXT, "Great"))
        n = names(ops)
        self.assertLess(n.index("press_menu_item"), n.index("set_text"))

    def test_the_newest_incoming_message_replies_through_the_menu_bar(self):
        ops = ReplyWa()
        res = go(ops, M[-1])
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
        self.assertEqual(step(res, "reply")["path"], "menu_bar")
        self.assertEqual([c for c in ops.calls if c[0] == "press_menu_bar"],
                         [("press_menu_bar", "Chat", "Reply to Last Message")])
        self.assertFalse([c for c in ops.calls if c[0] in ("perform", "press_menu_item")
                          and c[1] != tuple(QCLOSE_PATH)])
        self.assertEqual(ops.sent_quote, "Thanks!")

    def test_the_instructors_own_newest_message_takes_the_bubble_path(self):
        own = M[:-1]  # the newest is the instructor's own "See you there"
        ops = ReplyWa(screen=own, db=own)
        res = go(ops, own[-1])
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
        self.assertEqual(step(res, "reply")["path"], "bubble")
        self.assertNotIn("press_menu_bar", names(ops))
        self.assertEqual(ops.sent_quote, "See you there")

    def test_an_older_message_never_presses_the_menu_bar(self):
        for message in (M[0], M[1], M[3]):
            with self.subTest(message=message):
                ops = ReplyWa()
                res = go(ops, message)
                self.assertEqual(res["code"], "ok", res)
                self.assertNotIn("press_menu_bar", names(ops))
                self.assertEqual(ops.sent_quote, message[2])

    def test_a_menu_bar_item_that_is_not_there_falls_to_the_bubble(self):
        ops = ReplyWa(last_menu=False)
        res = go(ops, M[-1])
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
        self.assertEqual((step(res, "reply")["path"], step(res, "reply")["menu_bar"]),
                         ("bubble", "no_item"))
        self.assertEqual(ops.sent_quote, "Thanks!")

    def test_a_slower_menu_is_waited_for_briefly(self):
        ops = ReplyWa(menu_delay=2)
        res = go(ops, M[2])
        self.assertEqual(res["code"], "ok", res)
        # the first read is the stray step's, before the ladder (sender._stray)
        self.assertEqual(len([c for c in ops.calls if c == ("menu_titles",)]), 1 + 3)

    def test_a_group_reply_presses_reply_never_reply_privately(self):
        ops = ReplyWa(menu=("Reply privately", LRM + "Reply privately", "Forward",
                            LRM + "Reply", "Copy"))
        res = go(ops, M[2], rcpt=group_rcpt())
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
        self.assertEqual([c for c in ops.calls if c[0] == "press_menu_item"],
                         [("press_menu_item", "Reply")])
        self.assertNotIn("open_url", names(ops))

    def test_the_result_holds_no_message_text_name_or_number(self):
        secrets = {ph.HEADER, ph.DIGITS, ph.JID, ph.TEXT}
        for _, _, text in M:
            secrets.add(text)
            secrets.update(re.findall(r"[^\W\d_]{4,}", text))
        secrets.update(re.findall(r"[^\W\d_]{4,}", ph.HEADER))
        for message in (M[2], M[-1]):
            for kw in ({}, {"quoted": "Somebody else"}, {"menu": None}):
                with self.subTest(message=message, kw=kw):
                    res = go(ReplyWa(**kw), message)
                    blob = json.dumps(res, ensure_ascii=False)
                    self.assertEqual([s for s in secrets if s in blob], [])


class ReplyStopTest(unittest.TestCase):
    def assert_untouched(self, ops, res, code):
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", code, False))
        self.assertEqual(typed(ops), [])
        self.assertNotIn("press_button", names(ops))
        self.assertNotIn("reply", res)
        self.assertIsNone(ops.quote)
        self.assertFalse(ops.menu_open)

    def test_a_tag_not_in_the_db_is_reply_not_found(self):
        ops = ReplyWa()
        res = go(ops, (False, T0 - 7200, "Never written"))
        self.assert_untouched(ops, res, "reply_not_found")
        self.assertEqual(presses(ops), [])
        self.assertEqual((step(res, "reply")["ok"], step(res, "reply")["code"]),
                         (False, "reply_not_found"))

    def test_a_tagged_link_message_is_reply_not_found(self):
        ops = ReplyWa(types={2: 7})  # "Great" as a link message (ZMESSAGETYPE 7)
        res = go(ops, M[2])
        self.assert_untouched(ops, res, "reply_not_found")
        self.assertEqual(presses(ops), [])

    def test_review_focus_1_two_same_text_same_minute_bubbles_are_ambiguous(self):
        # T0 is 20 s into its minute: +130 and +145 share one minute
        screen = [(False, T0, "Hello"), (False, T0 + 130, "ok"), (True, T0 + 135, "See you"),
                  (False, T0 + 145, "ok"), (True, T0 + 300, "Bye")]
        ops = ReplyWa(screen=screen, db=screen)
        res = go(ops, screen[1])
        self.assert_untouched(ops, res, "reply_ambiguous")
        self.assertEqual(presses(ops), [])
        self.assertEqual(acted(ops), [])
        # the other one too: never a guess
        ops = ReplyWa(screen=screen, db=screen)
        self.assert_untouched(ops, go(ops, screen[3]), "reply_ambiguous")

    def test_two_rows_in_the_db_are_reply_ambiguous(self):
        db = M[:2] + [(False, M[2][1], "Great"), (False, M[2][1] + 0.4, "Great!")] + M[3:]
        ops = ReplyWa(db=db)
        ops.db = M  # the screen and the contents check read the five messages
        res = go(ops, M[2])
        self.assert_untouched(ops, res, "reply_ambiguous")

    def test_a_message_older_than_the_screen_is_not_on_screen(self):
        db = msgs((False, "An older question"), start=T0 - 7200) + M
        ops = ReplyWa(db=db)
        res = go(ops, db[0])
        self.assert_untouched(ops, res, "reply_not_on_screen")
        self.assertEqual(presses(ops), [])

    def test_no_menu_on_the_bubble_is_reply_older_unsupported(self):
        for kw in ({"menu": None}, {"menu": None, "show": "failed"},
                   {"menu": None, "show": "timeout"}, {"menu": ("Forward", "Copy")},
                   {"menu": ("Reply privately", "Forward")}):
            with self.subTest(kw=kw):
                ops = ReplyWa(**kw)
                res = go(ops, M[2])
                self.assert_untouched(ops, res, "reply_older_unsupported")
                self.assertIn(("cancel_menu",), ops.calls)
                self.assertNotIn("press_menu_item", names(ops))
                self.assertNotIn("press_menu_bar", names(ops))

    def test_no_menu_is_waited_for_at_most_about_a_second_and_a_half(self):
        ops = ReplyWa(menu=None)
        before = ops.t
        go(ops, M[2])
        # the first read is the stray step's, before the ladder (sender._stray)
        reads = [c for c in ops.calls if c == ("menu_titles",)][1:]
        self.assertEqual(len(reads), 3)
        self.assertLessEqual(reply.MENU_WAIT * len(reads), 1.5)
        self.assertGreater(ops.t, before)

    def test_a_quote_of_another_message_is_closed_and_reply_failed(self):
        for message in (M[2], M[-1]):
            with self.subTest(message=message):
                ops = ReplyWa(quoted="Something else entirely")
                res = go(ops, message)
                self.assert_untouched(ops, res, "reply_failed")
                self.assertIn(("perform", tuple(QCLOSE_PATH), "AXPress", "AXButton"), ops.calls)
                self.assertEqual((step(res, "reply_close")["ok"],
                                  step(res, "reply_close")["code"]), (True, "ok"))

    def test_a_reply_that_opens_no_quote_is_reply_failed(self):
        class NoQuote(ReplyWa):
            def press_menu_item(self, title):
                out = super().press_menu_item(title)
                self.quote = None
                return out
        ops = NoQuote()
        res = go(ops, M[2])
        self.assert_untouched(ops, res, "reply_failed")
        self.assertEqual(step(res, "reply_close")["code"], "none")

    def test_a_quote_already_open_before_the_run_stops_it_as_today(self):
        for job in (ph.job(), reply_job(M[2])):
            with self.subTest(reply="reply" in job):
                ops = ReplyWa()
                ops.quote = "Hello, is the lesson still on?"  # left open by a person
                res = sender.run_send(job, ph.rcpt(), ops)
                self.assertEqual((res["state"], res["code"]), ("failed", "chat_not_open"))
                self.assertEqual(typed(ops), [])
                self.assertEqual(presses(ops), [])


class ReplyAfterQuoteTest(unittest.TestCase):
    """Every stop after the quote opened: the box cleared, then the quote closed."""

    def assert_tidy(self, ops, res, code):
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", code, False), res)
        self.assertNotIn("press_button", names(ops))
        self.assertEqual(ops.value, "")
        self.assertIsNone(ops.quote)
        s = steps(res)
        self.assertEqual(s[-2:], ["clear", "reply_close"])
        self.assertTrue(step(res, "reply_close")["ok"])

    def test_review_focus_2_the_quote_dropped_after_the_fill_is_quote_lost(self):
        ops = ReplyWa(hooks={"wake": lambda o: setattr(o, "quote", None)})
        res = go(ops, M[2])
        self.assert_tidy(ops, res, "quote_lost")
        self.assertEqual((step(res, "quote_filled")["ok"], step(res, "quote_filled")["code"]),
                         (False, "quote_lost"))
        self.assertEqual(step(res, "reply_close")["code"], "none")

    def test_review_focus_2_the_quote_changed_after_the_fill_is_closed(self):
        ops = ReplyWa(hooks={"wake": lambda o: setattr(o, "quote", "Hello, is the lesson")})
        res = go(ops, M[2])
        self.assert_tidy(ops, res, "quote_lost")
        self.assertIn(("perform", tuple(QCLOSE_PATH), "AXPress", "AXButton"), ops.calls)
        self.assertEqual(step(res, "reply_close")["code"], "ok")

    def test_review_focus_2_the_quote_gone_at_the_last_look_is_quote_lost(self):
        clean = ReplyWa()
        go(clean, M[2])
        last = clean.snaps  # no snapshot after the press: the last one is contents_press's
        ops = ReplyWa(hooks={"snap": {last: lambda o: setattr(o, "quote", None)}})
        res = go(ops, M[2])
        self.assert_tidy(ops, res, "quote_lost")
        self.assertEqual(step(res, "quote_filled")["ok"], True)
        self.assertEqual((step(res, "quote_press")["ok"], step(res, "quote_press")["code"]),
                         (False, "quote_lost"))

    def test_review_focus_3_a_dry_reply_leaves_no_quote_and_no_text(self):
        for message in (M[2], M[-1]):
            with self.subTest(message=message):
                ops = ReplyWa()
                res = go(ops, message, dry=True)
                self.assertEqual((res["state"], res["code"], res["pressed"]),
                                 ("dry", "dry_stop", False))
                self.assertIs(res["reply"], True)
                self.assertEqual((ops.value, ops.model), ("", ""))
                self.assertIsNone(ops.quote)
                self.assertNotIn("press_button", names(ops))
                self.assertEqual(steps(res)[-3:], ["clear", "reply_close", "dry_stop"])
                self.assertEqual(step(res, "reply_close")["code"], "ok")
                self.assertEqual(step(res, "clear")["code"], "ok")

    def test_review_focus_3_a_stop_at_the_header_check_closes_the_quote(self):
        ops = ReplyWa(wake_mangle=lambda v: v + "x")  # the box no longer holds the job's text
        res = go(ops, M[2])
        self.assertEqual((res["state"], res["code"]), ("failed", "header_mismatch"))
        self.assertIsNone(ops.quote)
        self.assertEqual(steps(res)[-2:], ["clear", "reply_close"])
        self.assertIn(("perform", tuple(QCLOSE_PATH), "AXPress", "AXButton"), ops.calls)
        self.assertNotIn("press_button", names(ops))

    def test_a_pre_press_stop_clears_then_closes(self):
        ops = ReplyWa()
        res = sender.run_send(reply_job(M[2]), ph.rcpt(), ops, before_press=lambda: "stale")
        self.assert_tidy(ops, res, "stale")

    def test_an_exception_after_the_quote_opened_clears_and_closes(self):
        def boom(o):
            raise RuntimeError("the AX read failed")
        ops = ReplyWa(hooks={"wake": boom})
        with self.assertRaises(RuntimeError):
            go(ops, M[2])
        self.assertEqual(ops.value, "")
        self.assertIsNone(ops.quote)
        self.assertNotIn("press_button", names(ops))
        n = names(ops)
        clear_at = max(i for i, c in enumerate(ops.calls) if c[0] == "set_text" and c[2] == "")
        close_at = ops.calls.index(("perform", tuple(QCLOSE_PATH), "AXPress", "AXButton"))
        self.assertLess(clear_at, close_at)
        self.assertIn("set_text", n)

    def test_a_close_that_does_not_close_is_failed(self):
        ops = ReplyWa(closes=False, quoted="Something else entirely")
        res = go(ops, M[2])
        self.assertEqual(res["code"], "reply_failed")
        self.assertEqual((step(res, "reply_close")["ok"], step(res, "reply_close")["code"]),
                         (False, "failed"))


def quote_snap(label):
    """The measured Air tree whose quote bar's description is `label` (U+200E-marked)."""
    snap = measured_tree(AIR)
    q = next(e for e in snap["elements"] if e.get("path") == QUOTE_PATH)
    q["desc"] = LRM + label
    return snap


def quote_holds(label, text, others=()):
    snap = quote_snap(label)
    ok, _, box = ax.chat_view(snap, ph.HEADER, ph.DIGITS, quote=True)
    assert ok
    return reply.quote_ok(snap, box, {"from_me": False, "text": text, "at": float(T0)}, others)


class QuoteBoundaryTest(unittest.TestCase):
    """Final review, Important 1: the tagged text's head must stand in the quote label at a
    field boundary (the label's start or ", " before it; when the head is the whole text, the
    label's end or ", " after it too), and no other message's head may stand there."""

    def test_a_short_text_inside_another_message_is_not_its_quote(self):
        self.assertFalse(quote_holds("Brooke, Sure thing", "ok"))
        self.assertFalse(quote_holds("SNOWBOX.CO, ok see you at 10", "ok"))
        self.assertFalse(quote_holds("Nika, Yes please, tomorrow", "Yes"))

    def test_the_right_message_in_a_longer_label_passes(self):
        self.assertTrue(quote_holds("Replying to SNOWBOX.CO, Probe 1, 16:03", "Probe 1"))
        self.assertTrue(quote_holds("SNOWBOX.CO, Probe 1", "Probe 1"))
        self.assertTrue(quote_holds("SNOWBOX.CO, ok", "ok"))
        self.assertTrue(quote_holds("Replying to Nika, Yes, 16:03, Read", "Yes"))
        long = "Probe 1 is a long message with more words in it"
        self.assertTrue(quote_holds("Replying to SNOWBOX.CO, Probe 1 is a long message with "
                                    "more..., 16:03", long))
        self.assertTrue(quote_holds("Probe 1 is a long message", long))  # the label's start

    def test_a_head_not_at_a_field_start_fails(self):
        long = "Probe 1 is a long message with more words in it"
        self.assertFalse(quote_holds("SNOWBOX.CO, xProbe 1 is a long message", long))
        self.assertFalse(quote_holds("Replying to SNOWBOX.CO,Probe 1, 16:03", "Probe 1"))
        self.assertFalse(quote_holds("SNOWBOX.CO, Probe 12", "Probe 1"))

    def test_another_messages_head_at_the_boundaries_refuses(self):
        label = "Brooke, ok, see you at 10"
        self.assertTrue(quote_holds(label, "ok"))  # the tagged head alone stands there
        self.assertFalse(quote_holds(label, "ok", others=["Sure", "ok, see you at 10"]))
        self.assertFalse(quote_holds("Replying to Nika, Yes, please, 16:03", "Yes",
                                     others=["Yes, please"]))

    def test_others_that_are_the_tagged_text_or_its_prefix_do_not_refuse(self):
        self.assertTrue(quote_holds("Brooke, ok, see you at 10", "ok, see you at 10",
                                    others=["ok", "Sure", "ok, see you at 10"]))
        self.assertTrue(quote_holds("Nika Client, Great", "Great",
                                    others=[t for _, _, t in M if t != "Great"]))
        long = "Probe 1 is a long message with more words in it"
        self.assertTrue(quote_holds("SNOWBOX.CO, Probe 1 is a long message with more...",
                                    long, others=["Probe 1 is a long message, but another"]))

    def test_another_message_quoted_end_to_end_is_reply_failed(self):
        screen = msgs((False, "ok"), (True, "Sure"), (False, "ok, see you at 10"))
        ops = ReplyWa(screen=screen, db=screen, quoted="ok, see you at 10")
        res = go(ops, screen[0])
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "reply_failed", False), res)
        self.assertEqual(typed(ops), [])
        self.assertIsNone(ops.quote)
        self.assertEqual(step(res, "reply_close")["code"], "ok")

    def test_the_tagged_message_missing_from_the_db_tail_stops_before_acting(self):
        class Short(ReplyWa):
            def recent_tail(self, chat_pk, n):
                rows = super().recent_tail(chat_pk, n)
                return [r for r in rows if r[3] != "Great"] if n == reply.OTHERS_N else rows
        ops = Short()
        res = go(ops, M[2])
        self.assertEqual((res["state"], res["code"]), ("failed", "reply_not_on_screen"), res)
        self.assertEqual(presses(ops), [])


class PinTest(unittest.TestCase):
    """Final review, Important 2: the action that opens a quote acts on the tagged message."""

    def test_a_message_landing_before_the_menu_bar_press_is_reply_failed(self):
        screen = msgs((False, "Hello, is the lesson still on?"), (True, "Yes, 10:00 at the lift"),
                      (False, "ok"))

        class Race(ReplyWa):
            def press_menu_bar(self, menu, item):
                new = (False, self.db[-1][1] + 40, "ok")  # the client writes "ok" again
                self.db.append(new)
                self.screen.append(new)
                return super().press_menu_bar(menu, item)  # it quotes the new newest
        ops = Race(screen=screen, db=screen)
        res = go(ops, screen[-1])
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "reply_failed", False), res)
        self.assertEqual(step(res, "reply")["path"], "menu_bar")
        self.assertEqual(typed(ops), [])
        self.assertNotIn("press_button", names(ops))
        self.assertIsNone(ops.quote)
        self.assertEqual(steps(res)[-1], "reply_close")
        self.assertEqual(step(res, "reply_close")["code"], "ok")

    def test_the_menu_bar_path_still_sends_when_the_newest_is_unchanged(self):
        ops = ReplyWa()
        res = go(ops, M[-1])
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
        self.assertIn(("recent_tail", ph.CHAT_PK, 1), ops.calls[ops.calls.index(
            ("press_menu_bar", "Chat", "Reply to Last Message")):])

    def test_a_bubble_that_moved_before_the_menu_opens_is_refused_untouched(self):
        class Scroll(ReplyWa):
            scrolled = False

            def perform(self, path, action, role, label=None):
                if action == "AXShowMenu" and not self.scrolled:
                    self.scrolled = True
                    self.screen = self.screen[1:]  # the list scrolled: every index moved up one
                return super().perform(path, action, role, label)
        ops = Scroll()
        res = go(ops, M[2])
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "reply_failed", False), res)
        self.assertEqual(ops.labels, [ax._norm(bubbles(M)[2]["desc"])])
        self.assertNotIn("press_menu_item", names(ops))
        self.assertNotIn("cancel_menu", names(ops))  # it opened nothing, it closes nothing
        self.assertNotIn("reply_close", steps(res))
        self.assertIsNone(ops.quote)
        self.assertFalse(ops.menu_open)
        self.assertEqual(typed(ops), [])

    def test_the_unmoved_bubble_is_re_checked_by_its_label_and_replied_to(self):
        ops = ReplyWa()
        res = go(ops, M[2])
        self.assertEqual(res["code"], "ok", res)
        self.assertEqual(ops.labels, [ax._norm(bubbles(M)[2]["desc"])])


class ReplyMinorTest(unittest.TestCase):
    def test_a_menu_that_opens_late_is_cancelled_again(self):
        class Late(ReplyWa):
            late = False

            def perform(self, path, action, role, label=None):
                out = super().perform(path, action, role, label)
                if action == "AXShowMenu" and out == "ok":
                    self.menu_open, self.late = False, True  # not there yet
                return out

            def cancel_menu(self):
                out = super().cancel_menu()
                if self.late:
                    self.late, self.menu_open = False, True  # it opens right after
                return out

            def sleep(self, s):
                self.calls.append(("sleep", s))
                super().sleep(s)
        ops = Late()
        res = go(ops, M[2])
        self.assertEqual((res["state"], res["code"]), ("failed", "reply_older_unsupported"))
        self.assertFalse(ops.menu_open)
        self.assertNotIn("press_menu_item", names(ops))
        at = [i for i, c in enumerate(ops.calls) if c == ("cancel_menu",)]
        self.assertEqual(len(at), 2)
        between = [c for c in ops.calls[at[0]:at[1]] if c[0] == "sleep"]
        self.assertEqual(between, [("sleep", reply.CANCEL_WAIT)])
        self.assertAlmostEqual(reply.CANCEL_WAIT, 0.5)

    def test_a_menu_bar_press_answering_failed_closes_the_quote(self):
        for answer in ("failed", "something odd"):
            with self.subTest(answer=answer):
                class BarFail(ReplyWa):
                    def press_menu_bar(self, menu, item):
                        super().press_menu_bar(menu, item)  # it acted: the quote opened
                        return answer
                ops = BarFail()
                res = go(ops, M[-1])
                self.assertEqual((res["state"], res["code"], res["pressed"]),
                                 ("failed", "reply_failed", False))
                s = step(res, "reply")
                self.assertEqual((s["path"], s["menu_bar"]), ("menu_bar", "failed"))
                self.assertIsNone(ops.quote)
                self.assertEqual(step(res, "reply_close")["code"], "ok")
                self.assertFalse([c for c in ops.calls if c[0] == "perform"
                                  and c[2] == "AXShowMenu"])
                self.assertNotIn("press_menu_item", names(ops))
                self.assertEqual(typed(ops), [])

    def test_an_exception_reading_the_menu_cancels_it_and_is_raised(self):
        class Boom(ReplyWa):
            def menu_titles(self):
                if not self.menu_open:  # the stray step's read, before the ladder
                    return super().menu_titles()
                raise RuntimeError("the AX read failed")
        ops = Boom()
        with self.assertRaises(RuntimeError):
            go(ops, M[2])
        self.assertIn(("cancel_menu",), ops.calls)
        self.assertFalse(ops.menu_open)
        self.assertNotIn("press_menu_item", names(ops))
        self.assertIsNone(ops.quote)
        self.assertEqual(typed(ops), [])

    def test_an_exception_after_the_menus_reply_press_cancels_and_the_rescue_closes(self):
        class Boom(ReplyWa):
            def press_menu_item(self, title):
                super().press_menu_item(title)  # the quote opened
                raise RuntimeError("the AX call failed")
        ops = Boom()
        with self.assertRaises(RuntimeError):
            go(ops, M[2])
        n = names(ops)
        self.assertLess(n.index("press_menu_item"), n.index("cancel_menu"))
        self.assertIn(("perform", tuple(QCLOSE_PATH), "AXPress", "AXButton"), ops.calls)
        self.assertIsNone(ops.quote)
        self.assertFalse(ops.menu_open)
        self.assertNotIn("press_button", n)


class NativePerformLabelTest(unittest.TestCase):
    """ax.perform with a label: the element re-read at path must still carry the snapshot's
    description (normalised), else label_changed and no action (as press_button's re-check)."""

    def native(self, attrs, same):
        done = []
        with mock.patch.object(axnative, "_perform_named", lambda e, a: done.append(a) or 0), \
                mock.patch.object(axnative, "attr", lambda e, n: attrs.get(n)), \
                mock.patch.object(axnative, "at_path", lambda pid, path, fn, *a: fn("EL")):
            return axnative.perform(1, [0, 1, 26], "AXShowMenu", "AXStaticText", same), done

    def test_native_perform_refuses_a_changed_label_before_acting(self):
        bubble = {"AXRole": "AXStaticText", "AXDescription": LRM + "Nika, Great, 10:13"}
        self.assertEqual(self.native(bubble, None), ("ok", ["AXShowMenu"]))
        self.assertEqual(self.native(bubble, lambda d: d == LRM + "Nika, Great, 10:13"),
                         ("ok", ["AXShowMenu"]))
        self.assertEqual(self.native(bubble, lambda d: False), ("label_changed", []))
        self.assertEqual(self.native(dict(bubble, AXRole="AXButton"), lambda d: True),
                         ("role_changed", []))

    def test_ax_perform_compares_the_normalised_description(self):
        seen = []

        class Native:
            @staticmethod
            def whatsapp_pid():
                return 1

            @staticmethod
            def perform(pid, path, action, role, same=None):
                seen.append(same)
                if same is None:
                    return "ok"
                return "ok" if same(LRM + "Nika,\u00a0Great, 10:13") else "label_changed"
        self.assertEqual(ax.perform([0], "AXShowMenu", "AXStaticText", native=Native), "ok")
        self.assertIsNone(seen[-1])
        self.assertEqual(ax.perform([0], "AXShowMenu", "AXStaticText", native=Native,
                                    label="Nika, Great, 10:13"), "ok")
        self.assertEqual(ax.perform([0], "AXShowMenu", "AXStaticText", native=Native,
                                    label="Nika, Thanks!, 10:13"), "label_changed")
        self.assertIn("label_changed", ax.PERFORM_CODES)


class AgentReplyTest(AgentCase):
    """The agent hands the job's `reply` to the run as job.parse read it."""

    def ops(self, **kw):
        class AgentReplyWa(ReplyWa):
            def lookup_chat(self, jid):
                self.calls.append(("lookup_chat", jid))
                return ph.rcpt()
        return AgentReplyWa(**kw)

    def test_a_reply_job_file_goes_out_as_a_reply(self):
        ops = self.ops()
        res = self.handle(self.put(reply_job(M[2])), ops)
        self.assertEqual((res["state"], res["code"], res.get("reply")), ("sent", "ok", True), res)
        self.assertEqual(ops.sent_quote, "Great")
        self.assertEqual(self.result()["reply"], True)

    def test_a_dry_reply_job_file_ends_dry_stop_with_nothing_left(self):
        ops = self.ops()
        res = self.handle(self.put(reply_job(M[2], dry=True)), ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        self.assertIsNone(ops.quote)
        self.assertEqual(ops.value, "")


class OldJobTest(unittest.TestCase):
    def test_a_job_without_reply_runs_exactly_todays_steps_and_calls(self):
        today = BubbleWa()
        res_today = sender.run_send(ph.job(), ph.rcpt(), today)
        ops = ReplyWa()
        res = sender.run_send(ph.job(), ph.rcpt(), ops)
        self.assertEqual(steps(res_today), FLOW)
        self.assertEqual(steps(res), FLOW)
        self.assertEqual(res["steps"], res_today["steps"])
        # the one extra call is the stray step's menu read (sender._stray; BubbleWa does not
        # record it)
        self.assertEqual(ops.calls[2], ("menu_titles",))
        self.assertEqual(ops.calls[:2] + ops.calls[3:], today.calls)
        self.assertNotIn("reply", res)
        for key in ("state", "code", "pressed", "wa_pk"):
            self.assertEqual(res[key], res_today[key])

    def test_a_dry_job_without_reply_is_unchanged(self):
        today = BubbleWa()
        res_today = sender.run_send(dict(ph.job(), dry=True), ph.rcpt(), today)
        ops = ReplyWa()
        res = sender.run_send(dict(ph.job(), dry=True), ph.rcpt(), ops)
        self.assertEqual(res["steps"], res_today["steps"])
        self.assertEqual(ops.calls[2], ("menu_titles",))  # the stray step's read
        self.assertEqual(ops.calls[:2] + ops.calls[3:], today.calls)
        self.assertEqual(steps(res)[-2:], ["clear", "dry_stop"])


if __name__ == "__main__":
    unittest.main()


# ---- WhatsApp 27.1.19's quote bar (live on the Air, 2026-12-22) ----
# An AXGenericElement above the compose box whose description is "<writer>, <text>" (no
# U+200E), with an AXButton described exactly "Close" INSIDE its frame, at its right end.
# Measured: bar [422, 788.5, 1011, 60], close [1405, 792.5, 24, 24], box [464, 865, 923, 21].
# The sender did not see it: a group reply that opened it left it open, and the instructor's next
# plain send would have gone out as a reply to that message.

AIR27 = {"quote": (422, 788.5, 1011, 60), "close": (1405, 792.5, 24, 24),
         "box": (464, 865, 923, 21)}


def quote_bar_27(text, author=ph.HEADER, frame=(330, 662, 760, 50), close=(1060, 675, 24, 24),
                 close_desc="Close"):
    out = [el("AXGenericElement", *frame, desc=author + ", " + text, path=QUOTE_PATH)]
    if close is not None:
        out.append(el("AXButton", *close, desc=close_desc, path=QCLOSE_PATH))
    return out


def tree_27(mac=AIR27, close=True, close_desc="Close", quoted="Two", box_value=""):
    els = [el("AXWindow", 0, 0, 1600, 1000, title="WhatsApp", path=[0]),
           el("AXStaticText", 20, 100, 260, 20, value=ph.HEADER, path=[0, 0, 1]),
           el("AXGroup", 400, 0, 1200, 1000, path=[0, 1]),
           el("AXStaticText", 640, 20, 300, 30, value=ph.HEADER, path=[0, 1, 0]),
           el("AXTextArea", *mac["box"], value=box_value, path=[0, 1, 5])]
    els += quote_bar_27(quoted, frame=mac["quote"], close=mac["close"] if close else None,
                        close_desc=close_desc)
    return {"ok": True, "frontmost": True, "truncated": False, "windows": 1, "elements": els}


class Quote27Test(unittest.TestCase):
    def test_the_measured_27_bar_is_a_quote_bar(self):
        snap = tree_27()
        q, b = ax.quote_parts(snap)
        self.assertIsNotNone(q)
        self.assertEqual((box_frame(q), box_frame(b)), (list(AIR27["quote"]),
                                                        list(AIR27["close"])))
        ok, code, box = ax.chat_view(snap, ph.HEADER, ph.DIGITS, quote=True)
        self.assertEqual((ok, code, box_frame(box)), (True, "ok", list(AIR27["box"])))
        self.assertTrue(reply.quote_ok(snap, box, {"from_me": False, "text": "Two",
                                                   "at": float(T0)}))
        self.assertFalse(reply.quote_ok(snap, box, {"from_me": False, "text": "One",
                                                    "at": float(T0)}))

    def test_a_close_not_inside_a_bar_over_the_box_is_no_quote(self):
        self.assertEqual(ax.quote_parts(tree_27(close=False)), (None, None))
        self.assertEqual(ax.quote_parts(tree_27(close_desc="Close chat")), (None, None))
        snap = tree_27()
        btn = next(e for e in snap["elements"] if e.get("path") == QCLOSE_PATH)
        btn["pos"] = [100, 792.5]  # outside the bar
        self.assertEqual(ax.quote_parts(snap), (None, None))
        snap = tree_27()
        bar = next(e for e in snap["elements"] if e.get("path") == QUOTE_PATH)
        bar["pos"] = [422, 870]  # not above the box
        self.assertEqual(ax.quote_parts(snap), (None, None))
        snap = tree_27()
        snap["elements"].append(el("AXButton", 1405, 820, 24, 24, desc="Close", path=[0, 1, 12]))
        self.assertEqual(ax.quote_parts(snap), (None, None))  # two Close buttons

    def test_a_reply_through_the_27_bar_is_sent_once(self):
        ops = ReplyWa(bar=quote_bar_27)
        res = go(ops, M[2])
        self.assertEqual((res["state"], res.get("reply")), ("sent", True), res)
        self.assertEqual(ops.sent_quote, M[2][2])

    def test_a_27_bar_of_another_text_is_closed_after_reply_failed(self):
        ops = ReplyWa(bar=quote_bar_27, quoted="Something else entirely")
        res = go(ops, M[2])
        self.assertEqual(res["code"], "reply_failed")
        self.assertEqual(step(res, "reply_close")["code"], "ok")
        self.assertIsNone(ops.quote)
        self.assertEqual(typed(ops), [])

    def test_a_plain_send_with_a_quote_bar_open_is_refused_before_typing(self):
        # 26.x's bar is a second text area: chat_not_open (box_ambiguous), as before
        for bar, code in ((quote_bar_27, "quote_open"), (quote_bar, "chat_not_open")):
            with self.subTest(bar=bar.__name__):
                ops = ReplyWa(bar=bar)
                ops.quote = M[1][2]  # left open in WhatsApp before the job
                res = sender.run_send(ph.job(), ph.rcpt(), ops)
                self.assertEqual((res["state"], res["code"], res["pressed"]),
                                 ("failed", code, False), res)
                self.assertEqual(typed(ops), [])
                self.assertEqual(presses(ops), [])
                self.assertEqual(ops.quote, M[1][2])  # never closed: not this run's quote

    def test_a_reply_job_with_a_quote_already_open_is_refused_before_acting(self):
        ops = ReplyWa(bar=quote_bar_27)
        ops.quote = M[1][2]
        res = go(ops, M[2])
        self.assertEqual((res["state"], res["code"]), ("failed", "quote_open"), res)
        self.assertEqual(presses(ops), [])
        self.assertEqual(typed(ops), [])


# ---- the quote_open guard is looser than quote_parts (post-review, 2026-12-23) ----
# quote_parts answers "is MY quote open?" and wants exactly one clear bar; the guard asks
# "might ANY quote be open?": any Close / Remove quoted message button inside or beside an
# element just above the compose box refuses, labelled or not, one or several.

def two_bars_27(text, **kw):
    out = quote_bar_27(text, **kw)
    wrap = dict(out[0], path=[0, 1, 9], desc="Reply preview")  # a labelled wrapper, same frame
    return [wrap] + out


def unlabelled_bar_27(text, **kw):
    out = quote_bar_27(text, **kw)
    out[0] = {k: v for k, v in out[0].items() if k != "desc"}  # a reply to a photo: no words
    return out


class QuoteGuardTest(unittest.TestCase):
    def test_a_27_bar_quote_parts_cannot_pin_still_refuses_a_plain_send(self):
        for bar in (two_bars_27, unlabelled_bar_27):
            with self.subTest(bar=bar.__name__):
                ops = ReplyWa(bar=bar)
                ops.quote = M[1][2]
                res = sender.run_send(ph.job(), ph.rcpt(), ops)
                self.assertEqual((res["state"], res["code"], res["pressed"]),
                                 ("failed", "quote_open", False), res)
                self.assertEqual(typed(ops), [])
                self.assertEqual(presses(ops), [])

    def test_quote_near_reads_every_shape(self):
        box = next(e for e in tree_27()["elements"] if e.get("role") == "AXTextArea")
        self.assertTrue(ax.quote_near(tree_27(), box))
        snap = tree_27()
        snap["elements"].append(el("AXButton", 1405, 820, 24, 24, desc="Close", path=[0, 1, 12]))
        self.assertTrue(ax.quote_near(snap, box))  # two Close buttons: still a maybe
        snap = tree_27()
        snap["elements"] = [e for e in snap["elements"] if e.get("path") != QCLOSE_PATH] + [
            el("AXButton", 1440, 790, 29, 38, desc=LRM + REMOVE, path=[0, 1, 13]),
            el("AXButton", 1440, 830, 29, 38, desc=LRM + REMOVE, path=[0, 1, 14])]
        self.assertTrue(ax.quote_near(snap, box))  # two 26.x buttons beside the bar

    def test_quote_near_is_quiet_without_a_close_near_the_box(self):
        box = next(e for e in tree_27()["elements"] if e.get("role") == "AXTextArea")
        self.assertFalse(ax.quote_near(tree_27(close=False), box))
        self.assertFalse(ax.quote_near(tree_27(close_desc="Close chat"), box))
        snap = tree_27()
        bar = next(e for e in snap["elements"] if e.get("path") == QUOTE_PATH)
        btn = next(e for e in snap["elements"] if e.get("path") == QCLOSE_PATH)
        bar["pos"], btn["pos"] = [422, 300], [1405, 304]  # a banner far above the box
        self.assertFalse(ax.quote_near(snap, box))


class CloseLabelTest(unittest.TestCase):
    def test_closing_its_own_27_quote_rechecks_the_close_label(self):
        class Moved(ReplyWa):
            def perform(self, path, action, role, label=None):
                if action == "AXPress" and list(path) == QCLOSE_PATH:
                    self.labels.append(label)
                    self.calls.append(("perform", tuple(path), action, role))
                    return "label_changed"  # another button now sits at that index path
                return super().perform(path, action, role, label)
        ops = Moved(bar=quote_bar_27, quoted="Something else entirely")
        res = go(ops, M[2])
        self.assertEqual(res["code"], "reply_failed")
        self.assertEqual(step(res, "reply_close")["code"], "failed")
        self.assertIn("Close", ops.labels)
        self.assertIsNotNone(ops.quote)  # nothing was pressed
        self.assertEqual(typed(ops), [])
