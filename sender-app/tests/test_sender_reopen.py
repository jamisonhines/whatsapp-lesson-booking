"""A chat left scrolled up reopens by its link, once (sender.sender._reopen). The live case
(2026-12-21, the MacBook Air): the recipient's chat is open but one message above the newest,
WhatsApp shows no scroll-to-newest arrow, and every run stopped not_at_newest before typing.
After the run's first contents look ends not_at_newest and the scroll press did not make it a
match, a phone chat (the URL rung allowed) is opened by its URL once, proven by the header rule,
and ONE new contents look decides. A fake WhatsApp; no test touches AX, open or WhatsApp."""
from __future__ import annotations

import json
import unittest

import sender_helpers as ph
from contents_helpers import msgs
from sender_helpers import el
from sender import sender
from test_sender_contents import BubbleWa
from test_sender_flow import assert_no_press, names, run, step

DB = msgs((False, "Hello, is the lesson still on?"), (True, "Yes, 10:00 at the lift"),
          (False, "Great"), (True, "See you there"), (False, "Thanks!"),
          (True, "Sent from the other Mac"))
UP = DB[:-1]  # the screen one message above the newest
DRY = dict(ph.job(), dry=True)


def scroll_arrow():
    """WhatsApp's scroll-to-newest button in its measured shape (ax.scroll_button): a 32 px
    AXButton, the only child of an AXGroup in the conversation pane, right of the compose box
    and just above it, a 25 character description and no help string."""
    return [el("AXGroup", 1118, 678, 36, 36, path=[0, 1, 99]),
            el("AXButton", 1120, 680, 32, 32, desc="d" * 25, path=[0, 1, 99, 0])]


class Behind(BubbleWa):
    """The recipient's chat open one message above the newest. arrow: the scroll button shows
    while the view is up; scroll_lands: its press brings the newest in; url_lands: opening the
    chat's URL brings the newest in; url_header: False makes the URL leave another chat open."""

    def __init__(self, arrow=False, scroll_lands=False, url_lands=True, url_header=True, **kw):
        super().__init__(screen=UP, db=DB, **kw)
        self.arrow, self.scroll_lands = arrow, scroll_lands
        self.url_lands, self.url_header = url_lands, url_header

    def ax_snapshot(self):
        snap = super().ax_snapshot()
        if self.open and self.arrow and self.screen != self.db:
            snap["elements"] = list(snap["elements"]) + scroll_arrow()
        return snap

    def press_scroll(self, button):
        self.calls.append(("press_scroll", tuple(button["path"])))
        if self.scroll_lands:
            self.screen = list(self.db)
        return "ok"

    def open_url(self, url):
        out = super().open_url(url)
        if self.url_lands:
            self.screen = list(self.db)
        if not self.url_header:
            self.open = False
        return out


def typed(ops):
    return [c for c in ops.calls if isinstance(c, tuple) and c[0] in ("set_text", "wake")]


class ReopenTest(unittest.TestCase):
    def test_scrolled_up_with_no_arrow_reopens_by_url_and_the_dry_run_goes_on(self):
        ops = Behind()
        res = run(ops, job=DRY)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("dry", "dry_stop", False),
                         res)
        s = step(res, "contents")
        self.assertEqual((s["ok"], s["code"], s["scroll"], s["scroll_pressed"]),
                         (True, "match", "none", False))
        self.assertEqual((s["reopen"], s["reopen_open"], s["reopen_check"]),
                         ("url", "ok", "match"))
        # the chat URL carries no text: nothing is pasted, only the chat switched to
        self.assertEqual(ops.urls, ["whatsapp://send?phone=" + ph.DIGITS])
        self.assertNotIn("text=", ops.urls[0])
        self.assertEqual(names(ops).count("open_url"), 1)
        # the reopen and its look come before anything is typed
        n = names(ops)
        self.assertLess(n.index("open_url"), n.index("set_text"))
        for v in s.values():
            self.assertIsInstance(v, (str, int, bool, list))
        self.assertNotIn("Sent from the other Mac", json.dumps(res))

    def test_still_not_at_newest_after_the_reopen_stops_with_nothing_typed(self):
        ops = Behind(url_lands=False)
        res = run(ops)
        assert_no_press(self, ops, res, "not_at_newest")
        self.assertEqual(typed(ops), [])
        self.assertEqual(names(ops).count("open_url"), 1)
        s = step(res, "contents")
        self.assertEqual((s["ok"], s["code"], s["reopen"], s["reopen_open"], s["reopen_check"]),
                         (False, "not_at_newest", "url", "ok", "not_at_newest"))

    def test_an_lid_chat_is_never_reopened_and_stops_as_today(self):
        ops = Behind()
        res = run(ops, rcpt=ph.rcpt(url=False))
        assert_no_press(self, ops, res, "not_at_newest")
        self.assertEqual(typed(ops), [])
        self.assertNotIn("open_url", names(ops))
        s = step(res, "contents")
        self.assertEqual((s["code"], s["reopen"]), ("not_at_newest", "none"))
        self.assertNotIn("reopen_open", s)

    def test_a_group_is_never_reopened_even_with_the_url_flag(self):
        ops = Behind()
        res = run(ops, rcpt=dict(ph.rcpt(name_unique=False), group=True))
        assert_no_press(self, ops, res, "not_at_newest")
        self.assertNotIn("open_url", names(ops))
        self.assertEqual(step(res, "contents")["reopen"], "none")

    def test_an_arrow_press_that_matches_needs_no_reopen(self):
        ops = Behind(arrow=True, scroll_lands=True)
        res = run(ops, job=DRY)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        s = step(res, "contents")
        self.assertEqual((s["code"], s["scroll"], s["scroll_pressed"], s["scroll_check"]),
                         ("match", "one", True, "match"))
        self.assertNotIn("reopen", s)
        self.assertNotIn("open_url", names(ops))

    def test_an_arrow_press_that_does_not_match_reopens_once(self):
        ops = Behind(arrow=True, scroll_lands=False)
        res = run(ops, job=DRY)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        s = step(res, "contents")
        self.assertEqual((s["scroll_pressed"], s["scroll_check"], s["reopen"], s["reopen_check"]),
                         (True, "not_at_newest", "url", "match"))
        self.assertEqual(names(ops).count("press_scroll"), 1)
        self.assertEqual(names(ops).count("open_url"), 1)

    def test_a_failed_header_check_after_the_reopen_stops_with_nothing_typed(self):
        ops = Behind(url_header=False)
        res = run(ops)
        assert_no_press(self, ops, res, "chat_not_open")
        self.assertEqual(typed(ops), [])
        self.assertEqual(names(ops).count("open_url"), 1)
        s = step(res, "contents")
        self.assertEqual((s["ok"], s["code"], s["reopen"], s["reopen_open"], s["reopen_check"]),
                         (False, "chat_not_open", "url", "ok", "chat_not_open"))

    def test_a_url_that_does_not_open_keeps_the_refusal(self):
        ops = Behind(opened=False)
        res = run(ops)
        assert_no_press(self, ops, res, "not_at_newest")
        self.assertEqual(typed(ops), [])
        s = step(res, "contents")
        self.assertEqual((s["reopen"], s["reopen_open"]), ("url", "open_failed"))
        self.assertNotIn("reopen_check", s)

    def test_a_wrong_chat_is_never_reopened(self):
        from test_sender_contents import OTHER
        ops = BubbleWa(screen=OTHER)
        res = run(ops)
        assert_no_press(self, ops, res, "contents_mismatch")
        self.assertNotIn("open_url", names(ops))
        self.assertNotIn("reopen", step(res, "contents"))


if __name__ == "__main__":
    unittest.main()
