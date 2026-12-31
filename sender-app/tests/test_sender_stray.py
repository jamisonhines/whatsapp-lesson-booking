"""Reach any chat, Task 6: a stray screen fixed before the open-chat ladder (sender._stray).

Right before the ladder of every open step, step `stray` closes what a person or an earlier
run left on WhatsApp's screen, each only when present and each followed by its own fresh look:
an open menu (ops.cancel_menu), then one sheet left open (the New chat sheet: AXCancel when it
offers it, else the one close button in its header), then, when the chat list is missing, the
sidebar showing another tab (the Tab Bar's one "Chats" radio button; live file, "The Air was
ignoring presses"). A press code is never the proof: the fresh look decides (stray_left when it
is still there). Anything that cannot be told apart is left alone (stray_ambiguous). At most
one of each per send, the reopen's second open step included. The run goes on in every case.

Fake AX only: nothing here touches AX, an event or WhatsApp. Every label is a planted secret."""
from __future__ import annotations

import json
import unittest

import sender_helpers as ph
from sender_helpers import el
from sender import ax, sender
from test_sender_flow import LRM, step, steps
from test_sender_search import COMPOSE, FIELD, LIST, OTHERS, SearchWa, calls, go
import test_sender_reopen as reopen

SHEET = [0, 2]
CLOSE = SHEET + [0, 0]
BAR = [0, 3]
TABS = ("Updates", "Calls", "Communities", "Chats", "Settings")
CHATS_TAB = BAR + [3]
MENU_ITEM = "Planted menu item"


def sheet_els(closes=1):
    """The New chat sheet as group_walk.header reads it: close (closes buttons: Close, then
    Cancel) and the search field sharing one parent, close wholly above the field, and the
    contact rows in another group below."""
    words = ("Close", "Cancel")
    els = [el("AXSheet", 300, 40, 500, 600, path=list(SHEET)),
           el("AXGroup", 300, 40, 500, 120, path=SHEET + [0])]
    els += [el("AXButton", 310 + 40 * i, 50, 30, 30, desc=LRM + words[i], path=SHEET + [0, i])
            for i in range(closes)]
    els += [el("AXTextField", 310, 110, 480, 36, desc=LRM + "Search name or number",
               path=SHEET + [0, closes]),
            el("AXGroup", 300, 160, 500, 400, path=SHEET + [1]),
            el("AXButton", 310, 170, 480, 44, desc=LRM + "New group", path=SHEET + [1, 0]),
            el("AXButton", 310, 220, 480, 44, desc=OTHERS[2], path=SHEET + [1, 1])]
    return els


def bar_els(chats=1, label="Tab Bar"):
    """WhatsApp 26.49's Tab Bar (an AXGroup labelled Tab Bar, five AXRadioButtons); chats: how
    many of them read Chats (0: none, 2: a second one at the end)."""
    labels = [t for t in TABS if chats or t != "Chats"] + (["Chats"] if chats == 2 else [])
    els = [el("AXGroup", 0, 740, 440, 60, desc=LRM + label, path=list(BAR))]
    els += [el("AXRadioButton", 88 * i, 745, 80, 50, desc=LRM + lab, path=BAR + [i])
            for i, lab in enumerate(labels)]
    return els


class StrayWa(SearchWa):
    """SearchWa with the recipient's row on screen (so press level 0 opens the chat) and a
    stray screen. menu: a context menu is open (menu_sticks: AXCancel leaves it). sheet: the
    New chat sheet is open over the window and takes every row press (closes: close buttons in
    its header; sheet_cancel: the sheet offers AXCancel; sheet_sticks: nothing closes it).
    tab: the sidebar shows another tab, so no chat list and no search box (chats: Chats
    buttons in its Tab Bar; tab_sticks: the press brings nothing). bar: the Tab Bar shows
    under the chat list (the Chats tab already selected)."""

    def __init__(self, menu=False, menu_sticks=False, sheet=False, closes=1,
                 sheet_cancel=False, sheet_sticks=False, tab=False, chats=1, tab_sticks=False,
                 bar=False, **kw):
        kw.setdefault("on_screen", True)
        super().__init__(**kw)
        self.menu, self.menu_sticks = menu, menu_sticks
        self.sheet, self.closes = sheet, closes
        self.sheet_cancel, self.sheet_sticks = sheet_cancel, sheet_sticks
        self.tab, self.chats, self.tab_sticks, self.bar = tab, chats, tab_sticks, bar

    def menu_titles(self):
        self.calls.append("menu_titles")
        return [MENU_ITEM] if self.menu else None

    def cancel_menu(self):
        self.calls.append(("cancel_menu",))
        if not self.menu:
            return "no_menu"
        if not self.menu_sticks:
            self.menu = False
        return "ok"

    def ax_snapshot(self):
        snap = super().ax_snapshot()
        els = snap["elements"]
        if self.tab:
            els = [e for e in els if e["path"][:len(LIST)] != LIST and e["path"] != FIELD]
        if self.tab or self.bar:
            els += bar_els(self.chats)
        if self.sheet:
            els += sheet_els(self.closes)
        snap["elements"] = els
        return snap

    def raw_actions(self, path):
        if list(path) == SHEET:
            self.calls.append(("raw_actions", tuple(path)))
            return ["AXRaise", "AXCancel"] if self.sheet_cancel else ["AXRaise"]
        return super().raw_actions(path)

    def perform(self, path, action, role, label=None):
        self.calls.append(("perform", tuple(path), action, role, label))
        p = list(path)
        if self.sheet and not self.sheet_sticks and (
                (p, action, role) == (SHEET, "AXCancel", "AXSheet") or
                (p, action, role) == (CLOSE, "AXPress", "AXButton")):
            self.sheet = False
        if self.tab and not self.tab_sticks and \
                (p, action, role) == (CHATS_TAB, "AXPress", "AXRadioButton"):
            self.tab = False
        return "ok"

    def row_act(self, path, header_name, digits, how, level):
        if self.sheet:  # the sheet takes the press: nothing behind it changes
            self.calls.append(("row_act", tuple(path), how, level))
            return "ok"
        return super().row_act(path, header_name, digits, how, level)


def acted(ops, at):
    """The performs on any path under `at`."""
    return [c for c in calls(ops, "perform") if list(c[1])[:len(at)] == at]


def assert_codes_only(t, res):
    blob = json.dumps(res)
    for secret in OTHERS + (ph.HEADER, ph.DIGITS, MENU_ITEM, "Close", "Cancel", "Tab Bar",
                            "Updates"):
        t.assertNotIn(secret, blob)
    for s in res["steps"]:
        if s["step"] == "stray":
            for k, v in s.items():
                t.assertTrue(v is None or isinstance(v, (str, bool, list)), (k, v))
                if isinstance(v, list):
                    t.assertTrue(set(v) <= set(sender.STRAY_KINDS), v)


class MenuTest(unittest.TestCase):
    def test_an_open_menu_is_closed_then_the_ladder_runs(self):
        ops = StrayWa(menu=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        s = step(res, "stray")
        self.assertEqual((s["ok"], s["code"], s["closed"]), (True, "ok", "menu"))
        self.assertNotIn("closed_all", s)
        self.assertEqual(calls(ops, "cancel_menu"), [("cancel_menu",)])
        # closed before the ladder's first look, and proven by a fresh menu read after it
        first = ops.calls.index("ax_snapshot")
        cancel = ops.calls.index(("cancel_menu",))
        self.assertLess(cancel, first)
        self.assertEqual(ops.calls[cancel - 1:cancel + 2], ["menu_titles", ("cancel_menu",),
                                                            "menu_titles"])
        self.assertEqual(steps(res)[2:4], ["stray", "open_chat"])
        self.assertTrue(step(res, "open_chat")["ok"])
        assert_codes_only(self, res)

    def test_a_menu_still_open_after_the_cancel_is_stray_left_and_the_run_goes_on(self):
        ops = StrayWa(menu=True, menu_sticks=True)
        res = go(ops)
        s = step(res, "stray")
        self.assertEqual((s["ok"], s["code"], s["closed"]), (False, "stray_left", None))
        self.assertEqual(len(calls(ops, "cancel_menu")), 1)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)


class SheetTest(unittest.TestCase):
    def test_the_new_chat_sheet_left_open_is_closed_then_the_row_is_found(self):
        ops = StrayWa(sheet=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        s = step(res, "stray")
        self.assertEqual((s["ok"], s["code"], s["closed"], s["sheet_how"]),
                         (True, "ok", "sheet", "close"))
        self.assertEqual(acted(ops, SHEET),
                         [("perform", tuple(CLOSE), "AXPress", "AXButton", "Close")])
        o = step(res, "open_chat")
        self.assertTrue(o["ok"])
        self.assertEqual((o["row"], o["row_how"], o["row_level"]), ("ok", "press", 0))
        # a fresh look after the press, before the ladder acted on anything
        i = ops.calls.index(acted(ops, SHEET)[0])
        self.assertEqual(ops.calls[i + 1], "ax_snapshot")
        assert_codes_only(self, res)

    def test_a_sheet_offering_axcancel_is_cancelled(self):
        ops = StrayWa(sheet=True, sheet_cancel=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        s = step(res, "stray")
        self.assertEqual((s["closed"], s["sheet_how"], s["sheet_code"]),
                         ("sheet", "cancel", "ok"))
        self.assertEqual(acted(ops, SHEET),
                         [("perform", tuple(SHEET), "AXCancel", "AXSheet", None)])

    def test_a_sheet_without_axcancel_and_with_two_close_candidates_is_left_alone(self):
        """No AXCancel on the sheet and two close buttons in its header: which to press cannot
        be told, so nothing is pressed (stray_ambiguous) and the run goes on. With AXCancel the
        sheet is cancelled whatever its header holds (the next test)."""
        ops = StrayWa(sheet=True, closes=2)
        res = go(ops)
        s = step(res, "stray")
        self.assertEqual((s["ok"], s["code"], s["closed"]), (False, "stray_ambiguous", None))
        self.assertEqual(acted(ops, SHEET), [])
        self.assertIn("open_chat", steps(res))  # the ladder still ran
        self.assertTrue(calls(ops, "row_act"))
        self.assertEqual((res["state"], res["code"]), ("failed", "chat_not_open"))
        self.assertEqual(calls(ops, *COMPOSE), [])
        assert_codes_only(self, res)

    def test_a_sheet_offering_axcancel_with_two_close_candidates_is_cancelled(self):
        """AXCancel names no button: two close candidates in the header do not matter, the
        sheet itself is cancelled and no button in it is pressed."""
        ops = StrayWa(sheet=True, closes=2, sheet_cancel=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        s = step(res, "stray")
        self.assertEqual((s["ok"], s["code"], s["closed"], s["sheet_how"], s["sheet_code"]),
                         (True, "ok", "sheet", "cancel", "ok"))
        self.assertEqual(acted(ops, SHEET),
                         [("perform", tuple(SHEET), "AXCancel", "AXSheet", None)])
        assert_codes_only(self, res)

    def test_a_sheet_still_there_after_the_close_is_stray_left(self):
        ops = StrayWa(sheet=True, sheet_sticks=True)
        res = go(ops)
        s = step(res, "stray")
        self.assertEqual((s["code"], s["closed"], s["sheet_code"]), ("stray_left", None, "ok"))
        self.assertEqual(len(acted(ops, SHEET)), 1)
        self.assertEqual((res["state"], res["code"]), ("failed", "chat_not_open"))


class TabTest(unittest.TestCase):
    def test_the_chats_tab_is_pressed_when_the_list_is_missing_and_the_list_comes_back(self):
        ops = StrayWa(tab=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        s = step(res, "stray")
        self.assertEqual((s["ok"], s["code"], s["closed"], s["tab_code"]),
                         (True, "ok", "tab", "ok"))
        self.assertEqual(acted(ops, BAR),
                         [("perform", tuple(CHATS_TAB), "AXPress", "AXRadioButton", "Chats")])
        assert_codes_only(self, res)

    def test_the_chats_tab_is_not_pressed_when_the_list_shows(self):
        ops = StrayWa(bar=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        s = step(res, "stray")
        self.assertEqual((s["ok"], s["code"], s["closed"]), (True, "ok", None))
        self.assertEqual(acted(ops, BAR), [])

    def test_a_tab_bar_with_no_or_two_chats_buttons_is_left_alone(self):
        for chats in (0, 2):
            with self.subTest(chats=chats):
                ops = StrayWa(tab=True, chats=chats)
                res = go(ops)
                s = step(res, "stray")
                self.assertEqual((s["ok"], s["code"], s["closed"]),
                                 (False, "stray_ambiguous", None))
                self.assertEqual(acted(ops, BAR), [])
                self.assertIn("open_chat", steps(res))
                self.assertEqual((res["state"], res["code"]), ("failed", "chat_not_open"))

    def test_a_tab_press_that_brings_no_list_is_stray_left(self):
        ops = StrayWa(tab=True, tab_sticks=True)
        res = go(ops)
        s = step(res, "stray")
        self.assertEqual((s["code"], s["closed"]), ("stray_left", None))
        self.assertEqual(len(acted(ops, BAR)), 1)
        self.assertEqual((res["state"], res["code"]), ("failed", "chat_not_open"))


LEFT = "Planted leftover"  # what a person (or a stopped run) left typed in the search box


def left_open(ops):
    """WhatsApp in search mode at the start of the run: the box holds LEFT and the "Search
    results" group covers the hidden "List of chats" (which holds the recipient's row)."""
    ops.mode, ops.search = True, LEFT
    return ops


class SearchLeftOpenTest(unittest.TestCase):
    """Final review M2: a search left open at the start of a run (a person, or a run stopped
    search_not_cleared) is cancelled through the search clear before the ladder, so the
    ladder never reads or scrolls the hidden "List of chats"."""

    def test_a_left_open_search_is_cancelled_and_the_row_is_found_in_the_real_list(self):
        ops = left_open(StrayWa(results=(OTHERS[0],)))
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        s = step(res, "stray")
        self.assertEqual((s["ok"], s["code"], s["closed"], s["search_code"]),
                         (True, "ok", "search", "ok"))
        self.assertEqual(calls(ops, "cancel_search"), [("cancel_search", tuple(FIELD))])
        self.assertEqual(calls(ops, "open_search", "type_search"), [])
        # cancelled before the ladder acted, then a fresh look
        cancel = ops.calls.index(("cancel_search", tuple(FIELD)))
        self.assertLess(cancel, ops.calls.index(calls(ops, "row_act")[0]))
        o = step(res, "open_chat")
        self.assertTrue(o["ok"])
        self.assertEqual((o["row"], o["row_how"], o["row_level"]), ("ok", "press", 0))
        self.assertEqual(calls(ops, "row_act")[0], ("row_act", tuple(LIST + [1]), "press", 0))
        self.assertNotIn("search_cleared", steps(res))  # not a search this run typed
        self.assertIsNone(ops.search)
        assert_codes_only(self, res)

    def test_a_box_that_will_not_clear_is_stray_left_and_the_run_goes_on(self):
        ops = left_open(StrayWa(results=(OTHERS[0],), cancel_holds=True))
        res = go(ops)
        s = step(res, "stray")
        self.assertEqual((s["ok"], s["code"], s["closed"], s["search_code"]),
                         (False, "stray_left", None, "search_not_cleared"))
        self.assertEqual(len(calls(ops, "cancel_search")), sender.SEARCH_CLEAR_TRIES)
        self.assertIn("open_chat", steps(res))  # the ladder still ran, by its own rules
        self.assertEqual((res["state"], res["pressed"]), ("failed", False))
        self.assertEqual(calls(ops, *COMPOSE), [])
        assert_codes_only(self, res)

    def test_no_search_box_in_the_look_leaves_it_alone(self):
        ops = left_open(StrayWa(results=(OTHERS[0],), field=False))
        res = go(ops)
        s = step(res, "stray")
        self.assertEqual((s["ok"], s["code"], s["closed"]), (False, "stray_ambiguous", None))
        self.assertEqual(calls(ops, "cancel_search"), [])

    def test_once_per_send(self):
        run = sender.Run("s1")
        ops = left_open(StrayWa(results=(OTHERS[0],)))
        sender._stray(run, ops)
        left_open(ops)
        sender._stray(run, ops)
        strays = [x for x in run.result["steps"] if x["step"] == "stray"]
        self.assertEqual([(x["code"], x["closed"]) for x in strays],
                         [("ok", "search"), ("stray_left", None)])
        self.assertEqual(len(calls(ops, "cancel_search")), 1)

    def test_the_kinds_in_order(self):
        self.assertEqual(sender.STRAY_KINDS, ("menu", "sheet", "search", "tab"))


class OrderTest(unittest.TestCase):
    def test_nothing_to_close_records_none_and_acts_on_nothing(self):
        ops = StrayWa()
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        s = step(res, "stray")
        self.assertEqual(s, {"step": "stray", "ok": True, "code": "ok", "closed": None})
        # no action and no extra look: the stray look is the ladder's first look
        base = SearchWa(on_screen=True)
        go(base)
        self.assertEqual([c for c in ops.calls if c != "menu_titles"], base.calls)

    def test_menu_then_sheet_then_tab_each_with_its_fresh_look(self):
        ops = StrayWa(menu=True, sheet=True, tab=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        s = step(res, "stray")
        self.assertEqual((s["code"], s["closed"], s["closed_all"]),
                         ("ok", "tab", ["menu", "sheet", "tab"]))
        acts = [c for c in ops.calls if c == ("cancel_menu",) or
                (isinstance(c, tuple) and c[0] == "perform")]
        self.assertEqual([c[0] if len(c) == 1 else tuple(c[1]) for c in acts[:3]],
                         ["cancel_menu", tuple(CLOSE), tuple(CHATS_TAB)])
        for c in acts[1:3]:
            self.assertEqual(ops.calls[ops.calls.index(c) + 1], "ax_snapshot")
        assert_codes_only(self, res)

    def test_each_kind_once_per_send(self):
        run = sender.Run("s1")
        run.stray = {"menu", "sheet", "tab"}
        ops = StrayWa(menu=True, sheet=True, tab=True)
        sender._stray(run, ops)
        s = step(run.result, "stray")
        self.assertEqual((s["code"], s["closed"]), ("stray_left", None))
        self.assertEqual(calls(ops, "cancel_menu", "perform", "raw_actions"), [])


class MenuAgainWa(reopen.ListWa):
    """ListWa (an @lid chat left scrolled up, reopened through another chat) with a menu open
    at the start and opening again once the other chat is open."""

    def __init__(self, **kw):
        super().__init__(**kw)
        self.menu = True

    def menu_titles(self):
        return [MENU_ITEM] if self.menu else None

    def cancel_menu(self):
        self.calls.append(("cancel_menu",))
        self.menu = False
        return "ok"

    def row_act(self, path, header_name, digits, how, level):
        out = super().row_act(path, header_name, digits, how, level)
        if self.chat != ph.HEADER:
            self.menu = True
        return out


class ReopenOnceTest(unittest.TestCase):
    def test_once_per_send_across_the_reopen(self):
        ops = MenuAgainWa()
        res = reopen.run(ops, job=reopen.DRY, rcpt=reopen.lid())
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        self.assertEqual(step(res, "reopen")["how"], "other_chat")
        strays = [s for s in res["steps"] if s["step"] == "stray"]
        self.assertEqual([(s["code"], s["closed"]) for s in strays],
                         [("ok", "menu"), ("stray_left", None)])
        self.assertEqual(calls(ops, "cancel_menu"), [("cancel_menu",)])
        self.assertEqual(steps(res)[2:4], ["stray", "open_chat"])
        assert_codes_only(self, res)


class ShapeTest(unittest.TestCase):
    def window(self, *extra):
        els = [el("AXWindow", 0, 0, 1200, 800, title="WhatsApp", path=[0]),
               el("AXGroup", 0, 0, 440, 800, path=[0, 0])]
        return {"ok": True, "frontmost": False, "truncated": False, "windows": 1,
                "elements": els + [e for x in extra for e in x]}

    def test_stray_sheet_is_the_one_sheet_in_the_window(self):
        self.assertEqual(ax.stray_sheet(self.window(sheet_els())), SHEET)
        self.assertIsNone(ax.stray_sheet(self.window()))
        two = sheet_els() + [el("AXSheet", 300, 40, 500, 600, path=[0, 4])]
        self.assertIsNone(ax.stray_sheet(self.window(two)))
        dialog = [el("AXDialog", 300, 40, 500, 600, path=[0, 2])]
        self.assertIsNone(ax.stray_sheet(self.window(dialog)))
        outside = [el("AXSheet", 300, 40, 500, 600, path=[1, 0])]
        self.assertIsNone(ax.stray_sheet(self.window(outside)))
        for snap in ({}, {"ok": False}, dict(self.window(sheet_els()), blind=True)):
            with self.subTest(snap=snap):
                self.assertIsNone(ax.stray_sheet(snap))

    def test_sheet_close_is_the_one_close_in_the_header(self):
        self.assertEqual(ax.sheet_close(self.window(sheet_els()), SHEET), (CLOSE, "ok"))
        self.assertEqual(ax.sheet_close(self.window(sheet_els(2)), SHEET),
                         (None, "control_ambiguous"))
        bare = [e for e in sheet_els() if e["role"] != "AXTextField"]
        self.assertEqual(ax.sheet_close(self.window(bare), SHEET), (None, "header_unknown"))

    def test_chats_tab_is_the_one_chats_button_of_the_one_tab_bar(self):
        self.assertEqual(ax.chats_tab(self.window(bar_els())), CHATS_TAB)
        self.assertTrue(ax.tab_bar(self.window(bar_els())))
        self.assertFalse(ax.tab_bar(self.window()))
        self.assertIsNone(ax.chats_tab(self.window()))
        for els in (bar_els(0), bar_els(2), bar_els() + [
                el("AXGroup", 0, 600, 440, 60, desc="Tab Bar", path=[0, 5])],
                bar_els(label="Tab Bar extra")):
            with self.subTest(n=len(els)):
                self.assertIsNone(ax.chats_tab(self.window(els)))
        whole = bar_els()
        whole[4]["desc"] = "Chats archived"
        self.assertIsNone(ax.chats_tab(self.window(whole)))
        self.assertIsNone(ax.chats_tab(dict(self.window(bar_els()), blind=True)))


if __name__ == "__main__":
    unittest.main()
