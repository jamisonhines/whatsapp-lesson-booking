"""A chat left scrolled up reopens by its link, once (sender.sender._reopen). The live case
(2026-12-21, the MacBook Air): the recipient's chat is open but one message above the newest,
WhatsApp shows no scroll-to-newest arrow, and every run stopped not_at_newest before typing.
After the run's first contents look ends not_at_newest and the scroll press did not make it a
match, a phone chat (the URL rung allowed) is opened by its URL once, proven by the header rule,
and ONE new contents look decides. An @lid chat or a group (no link, Task 5) first gets the menu
item Chat > Jump to End and ONE look; still not a match, the topmost read row of the chat list
that is not the recipient's is opened (nothing typed there), the recipient's chat is opened
again by the open ladder (search allowed, cleared after) and ONE new look decides. A fake
WhatsApp; no test touches AX, open or WhatsApp. Every label is a planted secret."""
from __future__ import annotations

import json
import unittest

import sender_helpers as ph
from contents_helpers import bubbles, msgs
from sender_helpers import el
from sender import ax, sender
from test_sender_contents import BubbleWa
from test_sender_flow import LRM, assert_no_press, names, run, step, steps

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
        self.assertNotIn("press_menu_bar", names(ops))  # a phone chat never gets the menu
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


# ---- an @lid chat or a group: Chat > Jump to End, then another chat and back (Task 5) ----

FIELD = [0, 0, 0]    # the chat-list search box
LIST = [0, 0, 1]     # "List of chats", and in search mode the "Search results" group
HIDDEN = [0, 0, 2]   # where "List of chats" moves, hidden, in search mode
OTHERS = ("Tamar Planted", "Levan Planted", "Ana Planted")
UNREAD = "2 unread messages"
PREVIEW = "Planted preview line"
ARCHIVED = "Archived"
JUMP = ("press_menu_bar", "Chat", "Jump to End")
UP_PAGE, DOWN_PAGE = "AXScrollUpByPage", "AXScrollDownByPage"


class ListWa(BubbleWa):
    """The recipient's chat open one message above the newest, with the measured sidebar: the
    search box over "List of chats", one row-shaped AXButton per label (`labels`, the
    recipient's own row among them unless listed is False), each with the measured three
    labels on and under it (its own, a preview and a time under it; `bare`: labels whose row
    has its own label only). unread: labels whose row shows an
    unread mark (unread_in "child": a small text under the row; "value": the row's own value).
    jump: what Chat > Jump to End answers; jump_lands: it brings the newest in. A row press
    (level 0, held to the label the sender gives, as the live re-check) opens that row's chat:
    another chat (other_opens False: nothing changes) or the recipient's (row_opens False:
    nothing changes; back_lands: it opens on the newest). The search box: typing the header
    draws `results` as the "Search results" group; AXCancel empties it. Every write to a box
    records which chat was open (writes)."""

    def __init__(self, labels=(ph.HEADER,) + OTHERS, unread=(), unread_in="child", arrow=False,
                 scroll_lands=False, jump="ok", jump_lands=False, other_opens=True,
                 row_opens=True, back_lands=True, listed=True, results=(ph.HEADER,), bare=(),
                 **kw):
        super().__init__(screen=UP, db=DB, **kw)
        self.bare = set(bare)
        self.labels, self.unread, self.unread_in = tuple(labels), set(unread), unread_in
        self.arrow, self.scroll_lands = arrow, scroll_lands
        self.jump, self.jump_lands = jump, jump_lands
        self.other_opens, self.row_opens, self.back_lands = other_opens, row_opens, back_lands
        self.listed, self.results = listed, results
        self.chat = ph.HEADER  # the open chat's name
        self.search, self.mode = None, False
        self.writes = []

    def listed_labels(self):
        return [lab for lab in self.labels if self.listed or lab != ph.HEADER]

    def shown(self):
        return self.results if (self.mode and self.search) else None

    def list_els(self, at, labels):
        out = []
        for i, lab in enumerate(labels):
            y = 110 + 70 * i
            out.append(el("AXButton", 0, y, 300, 69, desc=lab, path=at + [i],
                          value=UNREAD if (lab in self.unread and self.unread_in == "value")
                          else None))
            if lab in self.unread and self.unread_in == "child":
                out.append(el("AXStaticText", 240, y + 20, 50, 20, desc=UNREAD,
                              path=at + [i, 0]))
            if lab not in self.bare:
                out += [el("AXStaticText", 60, y + 35, 170, 20, value=PREVIEW,
                           path=at + [i, 1]),
                        el("AXStaticText", 240, y + 5, 50, 20, value="09:41", path=at + [i, 2])]
        return out

    def draw(self):
        els = [el("AXWindow", 0, 0, 1200, 800, title="WhatsApp", path=[0]),
               el("AXGroup", 0, 0, 300, 800, path=[0, 0]),
               el("AXStaticText", 12, 60, 276, 36, value=self.search, desc=LRM + "Search",
                  path=list(FIELD))]
        shown = self.shown()
        if shown is None:
            els.append(el("AXGroup", 0, 24, 300, 776, desc=ax.CHATS_LIST, path=list(LIST)))
            els += self.list_els(LIST, self.listed_labels())
        else:
            els += [el("AXGroup", 0, 24, 300, 776, desc=LRM + "Search results", path=list(LIST)),
                    el("AXGroup", 0, 100, 300, 74, desc="Chats", path=LIST + [0])]
            els += [el("AXButton", 0, 180 + 70 * i, 300, 69, desc=lab, path=LIST + [1 + i])
                    for i, lab in enumerate(shown)]
            els.append(el("AXGroup", 0, 24, 300, 776, desc=ax.CHATS_LIST, path=list(HIDDEN)))
            els += self.list_els(HIDDEN, self.listed_labels())
        mine = self.chat == ph.HEADER
        els += [el("AXGroup", 300, 0, 900, 800, path=[0, 1]),
                el("AXStaticText", 340, 20, 300, 30, value=self.chat, path=[0, 1, 0]),
                el("AXButton", 300, 725, 24, 30, desc=LRM + "Attach", path=[0, 1, 4]),
                el("AXTextArea", 330, 720, 760, 40, value=self.value, path=[0, 1, 5])]
        if self.model:
            els.append(el("AXButton", 1110, 725, 30, 30, desc=LRM + "Send", path=[0, 1, 6],
                          identifier=ph.SEND_ID))
        else:
            els.append(el("AXButton", 1110, 725, 30, 30, desc=LRM + "Record voice message",
                          path=[0, 1, 8]))
        if mine:
            els += bubbles(self.screen, self.fmt, gap=self.gap)
            if self.arrow and self.screen != self.db:
                els += scroll_arrow()
        return {"ok": True, "frontmost": False, "truncated": False, "windows": 1,
                "elements": els}

    def ax_snapshot(self):
        self.calls.append("ax_snapshot")
        self.snaps += 1
        fn = self.hooks.get("snap", {}).get(self.snaps)
        if fn:
            fn(self)
        return self.draw()

    def label_at(self, path):
        shown = self.shown()
        if shown is not None:
            i = path[-1] - 1
            ok = path[:-1] == LIST and 0 <= i < len(shown)
            return shown[i] if ok else None
        labels = self.listed_labels()
        ok = path[:-1] == LIST and 0 <= path[-1] < len(labels)
        return labels[path[-1]] if ok else None

    def row_act(self, path, header_name, digits, how, level):
        self.calls.append(("row_act", tuple(path), how, level))
        if (how, level) != ("press", 0):
            return "no_action"
        lab = self.label_at(list(path))
        if lab is None:
            return "path_gone"
        if not ax.is_header_label(ax._norm(lab), header_name, digits):
            return "row_changed"
        if lab == ph.HEADER:
            if self.row_opens:
                if self.chat != ph.HEADER and self.back_lands:
                    self.screen = list(self.db)
                self.chat = ph.HEADER
        elif self.other_opens:
            self.chat = lab
        return "ok"

    def press_scroll(self, button):
        self.calls.append(("press_scroll", tuple(button["path"])))
        if self.scroll_lands:
            self.screen = list(self.db)
        return "ok"

    def press_menu_bar(self, menu, item):
        self.calls.append(("press_menu_bar", menu, item))
        if self.jump in ("ok", "failed") and self.jump_lands and self.chat == ph.HEADER:
            self.screen = list(self.db)
        return self.jump

    def set_text(self, path, text, before, how):
        self.writes.append(self.chat)
        return super().set_text(path, text, before, how)

    def wake(self, path, text):
        self.writes.append(self.chat)
        return super().wake(path, text)

    def raw_actions(self, path):
        self.calls.append(("raw_actions", tuple(path)))
        return [UP_PAGE, DOWN_PAGE]

    def perform(self, path, action, role, label=None):
        self.calls.append(("perform", tuple(path), action, role, label))
        return "ok"  # the list never moves: its top and its bottom

    def open_search(self, path):
        self.calls.append(("open_search", tuple(path)))
        self.mode = True
        return "ok"

    def type_search(self, path, text):
        self.calls.append(("type_search", tuple(path), text))
        self.search = text
        return "ok"

    def cancel_search(self, path):
        self.calls.append(("cancel_search", tuple(path)))
        if list(path) != FIELD:
            return "search_field_changed"
        self.search, self.mode = None, False
        return "ok"


def lid():
    return ph.rcpt(url=False)


def group(url=False):
    return dict(ph.rcpt(url=url, name_unique=False), group=True)


def presses(ops, path=None):
    """The row presses, or only those on the row at path."""
    return [c for c in ops.calls if isinstance(c, tuple) and c[0] in ("row_act", "select_child")
            and (path is None or list(c[1]) == list(path))]


def jumps(ops):
    return [c for c in ops.calls if c == JUMP]


def row(i):
    return LIST + [i]


class OtherRowTest(unittest.TestCase):
    """ax.other_row: the topmost visible row of the chat list that is not the recipient's and
    shows no unread mark, with the label its press is held to."""

    def test_the_recipients_row_on_top_is_passed_over(self):
        snap = ListWa().draw()
        self.assertEqual(ax.other_row(snap, ph.HEADER, ph.DIGITS), (row(1), OTHERS[0]))

    def test_an_unread_row_is_passed_over_in_its_value_or_under_it(self):
        for where in ("child", "value"):
            with self.subTest(where=where):
                snap = ListWa(unread={OTHERS[0]}, unread_in=where).draw()
                self.assertEqual(ax.other_row(snap, ph.HEADER, ph.DIGITS), (row(2), OTHERS[1]))
        snap = ListWa(labels=(OTHERS[0],), unread={OTHERS[0]}).draw()
        next(e for e in snap["elements"] if e.get("desc") == UNREAD)["desc"] = "UNREAD"
        self.assertEqual(ax.other_row(snap, ph.HEADER, ph.DIGITS), (None, None))

    def test_a_row_outside_the_list_frame_is_not_visible(self):
        snap = ListWa().draw()
        next(e for e in snap["elements"] if e["path"] == row(1))["pos"] = [0, 760]
        self.assertEqual(ax.other_row(snap, ph.HEADER, ph.DIGITS), (row(2), OTHERS[1]))

    def test_an_archived_entry_on_top_is_never_the_other_chat(self):
        # final review I2: an "Archived" entry is row-shaped and has a label of its own, but
        # pressing it changes the sidebar; its own label, _norm and casefolded, decides
        for lab in (ARCHIVED, "ARCHIVED", LRM + "archived", "Archived\u00a0"):
            with self.subTest(lab=lab):
                snap = ListWa(labels=(lab, ph.HEADER) + OTHERS).draw()
                self.assertEqual(ax.other_row(snap, ph.HEADER, ph.DIGITS), (row(2), OTHERS[0]))
        # a chat whose name only contains the word is still a chat
        snap = ListWa(labels=("Archived Planted Trips",) + OTHERS).draw()
        self.assertEqual(ax.other_row(snap, ph.HEADER, ph.DIGITS),
                         (row(0), "Archived Planted Trips"))

    def test_a_row_with_fewer_than_two_labels_is_never_the_other_chat(self):
        # final review I2: a measured chat row carries three labels on and under it
        snap = ListWa(bare={OTHERS[0]}).draw()
        self.assertEqual(ax.other_row(snap, ph.HEADER, ph.DIGITS), (row(2), OTHERS[1]))
        snap = ListWa(bare=set(OTHERS)).draw()
        self.assertEqual(ax.other_row(snap, ph.HEADER, ph.DIGITS), (None, None))

    def test_none_when_nothing_qualifies(self):
        self.assertEqual(ax.other_row(ListWa(labels=(ph.HEADER,)).draw(), ph.HEADER, ph.DIGITS),
                         (None, None))
        self.assertEqual(ax.other_row(ListWa(unread=set(OTHERS)).draw(), ph.HEADER, ph.DIGITS),
                         (None, None))
        for snap in ({}, {"ok": False}, dict(ListWa().draw(), blind=True)):
            with self.subTest(snap=snap):
                self.assertEqual(ax.other_row(snap, ph.HEADER, ph.DIGITS), (None, None))


class ReopenOtherChatTest(unittest.TestCase):
    def test_stale_before_the_other_chat_reopen_ends_the_run_with_nothing_typed(self):
        # final review M4: a job that would pass its age limit within one more open step
        # (STALE_AHEAD) ends stale before the reopen does anything
        ops = ListWa()
        asked = []

        def stale(ahead=0):
            asked.append(ahead)
            return True
        res = sender.run_send(DRY, lid(), ops, stale=stale)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "stale", False))
        self.assertEqual(asked, [sender.STALE_AHEAD])
        r = step(res, "reopen")
        self.assertEqual((r["ok"], r["code"], r["how"]), (False, "stale", "none"))
        s = step(res, "contents")
        self.assertEqual((s["ok"], s["code"], s["reopen"], s["reopen_check"]),
                         (False, "stale", "none", "stale"))
        self.assertEqual(jumps(ops), [])
        self.assertEqual(presses(ops), [])
        self.assertEqual(typed(ops), [])
        self.assertEqual(steps(res).count("open_chat"), 1)

    def test_not_stale_the_reopen_goes_on(self):
        ops = ListWa()
        res = sender.run_send(DRY, lid(), ops, stale=lambda ahead=0: False)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        self.assertEqual(step(res, "reopen")["how"], "other_chat")

    def test_an_archived_entry_on_top_is_passed_over_for_the_next_chat(self):
        ops = ListWa(labels=(ARCHIVED, ph.HEADER) + OTHERS)
        res = run(ops, job=DRY, rcpt=lid())
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        self.assertEqual(presses(ops)[0], ("row_act", tuple(row(2)), "press", 0))
        self.assertEqual(presses(ops, row(0)), [])

    def test_only_an_archived_entry_and_bare_rows_give_reopen_no_other_row(self):
        ops = ListWa(labels=(ARCHIVED, ph.HEADER) + OTHERS, bare=set(OTHERS))
        res = run(ops, rcpt=lid())
        assert_no_press(self, ops, res, "reopen_no_other_row")
        self.assertEqual(presses(ops), [])

    def test_lid_chat_scrolled_up_reopened_through_other_chat(self):
        ops = ListWa()
        res = run(ops, job=DRY, rcpt=lid())
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("dry", "dry_stop", False),
                         res)
        r = step(res, "reopen")
        self.assertEqual((r["ok"], r["code"], r["how"], r["jump"], r["jump_check"], r["other"],
                          r["other_how"], r["other_level"], r["open"]),
                         (True, "match", "other_chat", "ok", "not_at_newest", "ok", "press", 0,
                          "ok"))
        s = step(res, "contents")
        self.assertEqual((s["ok"], s["code"], s["reopen"], s["reopen_check"]),
                         (True, "match", "other_chat", "match"))
        self.assertEqual(jumps(ops), [JUMP])
        # the other chat (the topmost row that is not the recipient's), then the recipient's
        self.assertEqual(presses(ops), [("row_act", tuple(row(1)), "press", 0),
                                        ("row_act", tuple(row(0)), "press", 0)])
        self.assertNotIn("open_url", names(ops))
        # each open step starts with the stray screen fix (sender._stray)
        self.assertEqual(steps(res)[:7], ["app_running", "db_baseline", "stray", "open_chat",
                                          "stray", "open_chat", "reopen"])
        self.assertEqual(steps(res)[7:9], ["contents", "fill"])
        blob = json.dumps(res)
        for secret in OTHERS + (ph.HEADER, ph.DIGITS, "Sent from the other Mac"):
            self.assertNotIn(secret, blob)
        for v in r.values():
            self.assertIsInstance(v, (str, int, bool))

    def test_group_same(self):
        for url in (False, True):
            with self.subTest(url=url):
                ops = ListWa()
                res = run(ops, job=DRY, rcpt=group(url))
                self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
                r = step(res, "reopen")
                self.assertEqual((r["how"], r["code"], r["other"]), ("other_chat", "match", "ok"))
                self.assertNotIn("open_url", names(ops))
                self.assertEqual(len(presses(ops, row(1))), 1)

    def test_only_once_per_send(self):
        # the reopen does not bring the newest in: one menu press, one other chat, then stop
        ops = ListWa(back_lands=False)
        res = run(ops, rcpt=lid())
        assert_no_press(self, ops, res, "not_at_newest")
        self.assertEqual(ops.writes, [])
        self.assertEqual(len(jumps(ops)), 1)
        self.assertEqual(len(presses(ops, row(1))), 1)
        self.assertEqual((step(res, "reopen")["code"], step(res, "contents")["reopen_check"]),
                         ("not_at_newest", "not_at_newest"))
        # the reopen matched; the chat scrolls up again before the filled look: no second reopen
        ops = ListWa()
        ops.hooks = {"wake": lambda o: setattr(o, "screen", list(UP))}
        res = run(ops, job=DRY, rcpt=lid())
        self.assertEqual((res["state"], res["code"]), ("failed", "not_at_newest"), res)
        self.assertEqual(step(res, "contents_filled")["code"], "not_at_newest")
        self.assertEqual((len(jumps(ops)), len(presses(ops, row(1)))), (1, 1))
        self.assertEqual(steps(res).count("reopen"), 1)
        self.assertEqual(steps(res)[-1], "clear")

    def test_never_before_scroll_button_tried(self):
        ops = ListWa(arrow=True, scroll_lands=False)
        res = run(ops, job=DRY, rcpt=lid())
        self.assertEqual(res["code"], "dry_stop", res)
        n = ops.calls
        first = next(i for i, c in enumerate(n) if isinstance(c, tuple) and c[0] == "row_act")
        self.assertLess(n.index(("press_scroll", (0, 1, 99, 0))), n.index(JUMP))
        self.assertLess(n.index(JUMP), first)
        s = step(res, "contents")
        self.assertEqual((s["scroll_pressed"], s["scroll_check"], s["reopen"]),
                         (True, "not_at_newest", "other_chat"))
        # the arrow brings the newest in: no menu, no other chat
        ops = ListWa(arrow=True, scroll_lands=True)
        res = run(ops, job=DRY, rcpt=lid())
        self.assertEqual(res["code"], "dry_stop", res)
        self.assertEqual((jumps(ops), presses(ops)), ([], []))
        self.assertNotIn("reopen", steps(res))
        self.assertNotIn("reopen", step(res, "contents"))

    def test_nothing_typed_in_the_other_chat(self):
        seen = []
        ops = ListWa()
        ops.hooks = {"snap": {n: (lambda o: seen.append(o.chat)) for n in range(1, 60)}}
        res = run(ops, job=DRY, rcpt=lid())
        self.assertEqual(res["code"], "dry_stop", res)
        self.assertIn(OTHERS[0], seen)  # the other chat was open for a while
        self.assertTrue(ops.writes)
        self.assertEqual(set(ops.writes), {ph.HEADER})  # every box write in the recipient's
        n = names(ops)
        self.assertLess(len(n) - n[::-1].index("row_act"), n.index("set_text"))

    def test_search_reopen_cleared_before_the_one_check(self):
        # the recipient's row is not on screen once the other chat is open: found by search
        ops = ListWa()
        ops.hooks = {"snap": {}}
        orig = ops.row_act

        def hide_after_other(path, header_name, digits, how, level):
            out = orig(path, header_name, digits, how, level)
            if ops.chat == OTHERS[0]:
                ops.listed = False
            return out
        ops.row_act = hide_after_other
        res = run(ops, job=DRY, rcpt=lid())
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        self.assertEqual(steps(res)[2:9], ["stray", "open_chat", "stray", "open_chat",
                                           "search_cleared", "reopen", "contents"])
        second = [s for s in res["steps"] if s["step"] == "open_chat"][1]
        self.assertEqual((second["ok"], second["search"]), (True, "ok"))
        self.assertEqual(step(res, "search_cleared")["code"], "ok")
        self.assertEqual([c for c in ops.calls if isinstance(c, tuple) and c[0] == "type_search"],
                         [("type_search", tuple(FIELD), ph.HEADER)])
        self.assertIsNone(ops.search)
        n = ops.calls
        cancel = n.index(("cancel_search", tuple(FIELD)))
        self.assertLess(cancel, next(i for i, c in enumerate(n)
                                     if isinstance(c, tuple) and c[0] == "set_text"))
        self.assertEqual(set(ops.writes), {ph.HEADER})

    def test_an_exception_after_the_reopen_search_opened_still_clears(self):
        ops = ListWa(listed=False)
        ops.labels = OTHERS  # the recipient's row is not on screen: the search rung runs
        orig = ops.row_act

        def raise_on_results(path, header_name, digits, how, level):
            if ops.shown() is not None:
                raise RuntimeError("planted")
            return orig(path, header_name, digits, how, level)
        ops.row_act = raise_on_results
        res = run(ops, job=DRY, rcpt=lid())
        assert_no_press(self, ops, res, "internal_error")
        self.assertEqual(ops.writes, [])
        self.assertIsNone(ops.search)
        self.assertEqual((step(res, "search_cleared")["ok"], step(res, "contents")["code"]),
                         (True, "exception"))

    def test_an_exception_in_the_clear_after_the_reopen_search_still_clears(self):
        # the open step's search worked; the clear right after it (_open_done) raises once
        ops = ListWa(listed=False)
        ops.labels = OTHERS  # the recipient's row is not on screen: the search rung runs
        orig = ops.cancel_search
        raised = []

        def raise_once(path):
            if not raised:
                raised.append(True)
                ops.calls.append(("cancel_search", tuple(path)))
                raise RuntimeError("planted")
            return orig(path)
        ops.cancel_search = raise_once
        res = run(ops, job=DRY, rcpt=lid())
        assert_no_press(self, ops, res, "internal_error")
        self.assertEqual(raised, [True])
        self.assertEqual(ops.writes, [])
        self.assertIsNone(ops.search)
        self.assertEqual((step(res, "search_cleared")["ok"], step(res, "contents")["code"]),
                         (True, "exception"))

    def test_open_back_that_fails_stops_with_its_code_nothing_typed(self):
        # the recipient's row press changes nothing and no search may help
        ops = ListWa(row_opens=False)
        res = run(ops, job=dict(DRY, test=frozenset({"no_search"})), rcpt=lid())
        assert_no_press(self, ops, res, "chat_not_open")
        self.assertEqual((ops.writes, ops.chat), ([], OTHERS[0]))  # the other chat stays open
        r = step(res, "reopen")
        self.assertEqual((r["ok"], r["code"], r["open"]), (False, "chat_not_open", "chat_not_open"))
        self.assertEqual(step(res, "contents")["code"], "chat_not_open")
        # two rows carrying the header in the search results: search_ambiguous, nothing pressed
        ops = ListWa(listed=False, results=(ph.HEADER, ph.HEADER))
        ops.labels = OTHERS  # the recipient's row is not on screen
        res = run(ops, job=DRY, rcpt=lid())
        assert_no_press(self, ops, res, "search_ambiguous")
        self.assertEqual(ops.writes, [])
        self.assertEqual(presses(ops), [("row_act", tuple(row(0)), "press", 0)])
        self.assertIsNone(ops.search)

    def test_a_row_that_changed_before_its_press_is_not_pressed_again(self):
        # the list reorders between the look and the press: the live re-check refuses
        ops = ListWa()
        orig = ops.row_act

        def reorder(path, header_name, digits, how, level):
            ops.labels = (ph.HEADER,) + tuple(reversed(OTHERS))
            return orig(path, header_name, digits, how, level)
        ops.row_act = reorder
        res = run(ops, rcpt=lid())
        assert_no_press(self, ops, res, "not_at_newest")
        r = step(res, "reopen")
        self.assertEqual((r["code"], r["other"], r["other_how"], r["other_level"]),
                         ("row_changed", "row_changed", "press", 0))
        self.assertEqual(presses(ops), [("row_act", tuple(row(1)), "press", 0)])
        self.assertEqual((ops.writes, ops.chat), ([], ph.HEADER))

    def test_the_other_chat_that_does_not_open_keeps_the_refusal(self):
        ops = ListWa(other_opens=False)
        res = run(ops, rcpt=lid())
        assert_no_press(self, ops, res, "not_at_newest")
        r = step(res, "reopen")
        self.assertEqual((r["code"], r["other"]), ("other_not_open", "other_not_open"))
        self.assertNotIn("open", r)
        self.assertEqual(steps(res).count("open_chat"), 1)
        self.assertEqual(ops.writes, [])


class JumpToEndTest(unittest.TestCase):
    def test_a_jump_that_lands_needs_no_other_chat(self):
        ops = ListWa(jump_lands=True)
        res = run(ops, job=DRY, rcpt=lid())
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        r = step(res, "reopen")
        self.assertEqual((r["ok"], r["code"], r["how"], r["jump"], r["jump_check"]),
                         (True, "match", "jump_to_end", "ok", "match"))
        self.assertNotIn("other", r)
        self.assertEqual(step(res, "contents")["reopen"], "jump_to_end")
        self.assertEqual((jumps(ops), presses(ops)), ([JUMP], []))
        self.assertEqual(steps(res).count("open_chat"), 1)
        n = names(ops)
        self.assertLess(n.index("press_menu_bar"), n.index("set_text"))

    def test_the_press_code_is_never_the_proof(self):
        # "failed" may have acted: the look decides, and it matches
        ops = ListWa(jump="failed", jump_lands=True)
        res = run(ops, job=DRY, rcpt=lid())
        self.assertEqual(res["code"], "dry_stop", res)
        r = step(res, "reopen")
        self.assertEqual((r["how"], r["jump"], r["jump_check"]), ("jump_to_end", "failed", "match"))
        self.assertEqual(presses(ops), [])

    def test_a_menu_that_provably_pressed_nothing_goes_to_the_other_chat_unlooked(self):
        for code in ("no_menu", "no_item", "disabled"):
            with self.subTest(code=code):
                ops = ListWa(jump=code)
                res = run(ops, job=DRY, rcpt=lid())
                self.assertEqual(res["code"], "dry_stop", res)
                r = step(res, "reopen")
                self.assertEqual((r["how"], r["jump"], r["code"]), ("other_chat", code, "match"))
                self.assertNotIn("jump_check", r)
                self.assertEqual(len(jumps(ops)), 1)

    def test_a_blind_look_after_the_jump_stops_nothing_typed(self):
        ops = ListWa()
        orig = ops.press_menu_bar

        def blind_after(menu, item):
            out = orig(menu, item)
            ops.draw = lambda: {"ok": True, "blind": True, "elements": []}
            return out
        ops.press_menu_bar = blind_after
        res = run(ops, rcpt=lid())
        assert_no_press(self, ops, res, "ax_blind")
        self.assertEqual(ops.writes, [])
        self.assertEqual(presses(ops), [])
        self.assertEqual(step(res, "reopen")["jump_check"], "ax_blind")


class UnreadRowTest(unittest.TestCase):
    def test_an_unread_row_above_is_skipped_for_a_read_one_below(self):
        for where in ("child", "value"):
            with self.subTest(where=where):
                ops = ListWa(unread={OTHERS[0]}, unread_in=where)
                res = run(ops, job=DRY, rcpt=lid())
                self.assertEqual(res["code"], "dry_stop", res)
                self.assertEqual(presses(ops, row(1)), [])
                self.assertEqual(len(presses(ops, row(2))), 1)

    def test_all_rows_unread_gives_reopen_no_other_row_and_nothing_pressed(self):
        ops = ListWa(unread=set(OTHERS))
        res = run(ops, rcpt=lid())
        assert_no_press(self, ops, res, "reopen_no_other_row")
        self.assertEqual((presses(ops), ops.writes), ([], []))
        r = step(res, "reopen")
        self.assertEqual((r["ok"], r["code"], r["how"], r["other"]),
                         (False, "reopen_no_other_row", "other_chat", "reopen_no_other_row"))
        s = step(res, "contents")
        self.assertEqual((s["code"], s["reopen"], s["reopen_check"]),
                         ("reopen_no_other_row", "other_chat", "reopen_no_other_row"))
        self.assertEqual(steps(res).count("open_chat"), 1)


if __name__ == "__main__":
    unittest.main()
