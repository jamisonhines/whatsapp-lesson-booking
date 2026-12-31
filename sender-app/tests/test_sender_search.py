"""Reach any chat, Task 4: the search rung and the search clear.

When the recipient's row is not on screen after chats_top, the open-chat ladder types the
chat's number (a phone chat) or name (an @lid chat, a group) into WhatsApp's chat-list search
box, waits SEARCH_WAIT, looks once, and reads rows only from the one "Search results" group
WhatsApp draws at the chat list's old path (live file, "How WhatsApp draws search results"):
the hidden "List of chats" is never counted and never pressed. One row there carrying the
header is the row the row rungs press; two are search_ambiguous (nothing pressed); none, or no
results group, clears the search and chats_down goes on. Once the chat opened through the
search, the search is cleared (step search_cleared) before the first contents check, and a
fresh look must still show the chat. A clear that fails twice stops the run
search_not_cleared, nothing typed into the compose box.

Fake AX only: nothing here touches AX, an event or WhatsApp. Every label is a planted secret."""
from __future__ import annotations

import json
import unittest
from unittest import mock

import sender_helpers as ph
from sender_helpers import el
from sender import ax, sender
from test_sender_flow import LRM, Wa, step, steps

FIELD = [0, 0, 0]
LIST = [0, 0, 1]     # the chat list, and in search mode the "Search results" group
HIDDEN = [0, 0, 2]   # where "List of chats" moves, hidden, in search mode
BOX = [0, 1, 5]
SEND = [0, 1, 6]
MIC = [0, 1, 8]
OTHERS = ("Tamar Planted", "Levan Planted", "Ana Planted")
SEARCH_DESC = "\u200eSearch"
RESULTS = "\u200eSearch results"
UP, DOWN = "AXScrollUpByPage", "AXScrollDownByPage"


def chat_rows(at, labels, top):
    """Row-shaped AXButtons under the group at `at`, the chat's name in the description."""
    return [el("AXButton", 0, top + 70 * i, 440, 69, desc=lab, path=at + [i])
            for i, lab in enumerate(labels)]


def tree(search=None, results=None, open_=False, value="", send=False, on_screen=False,
         hidden_header=False, field=True):
    """WhatsApp's main window as measured on 26.49: the sidebar (0 to 440) with the search box
    (an AXStaticText described Search, its value what it holds) above the "List of chats"
    group, which spans the whole sidebar; the conversation pane on the right (from 440), with
    the recipient's chat open (open_) or another chat. `results` (search mode, a tuple of row
    labels): a group described "Search results" takes the list's path, holding a 74 px section
    and then one row per label, and "List of chats" moves, hidden, to HIDDEN (hidden_header:
    it also holds a row carrying the header). on_screen: the recipient's row shows in the
    normal list."""
    els = [el("AXWindow", 0, 0, 1440, 800, title="WhatsApp", path=[0]),
           el("AXGroup", 0, 0, 440, 800, path=[0, 0])]
    if field:
        els.append(el("AXStaticText", 12, 60, 416, 36, value=search, desc=SEARCH_DESC,
                      path=list(FIELD)))
    normal = OTHERS[:1] + (ph.HEADER,) + OTHERS[1:] if on_screen else OTHERS
    if results is None:
        els.append(el("AXGroup", 0, 24, 440, 776, desc=ax.CHATS_LIST, path=list(LIST)))
        els += chat_rows(LIST, normal, 110)
    else:
        els += [el("AXGroup", 0, 24, 440, 776, desc=RESULTS, path=list(LIST)),
                el("AXGroup", 0, 100, 440, 74, desc="Chats", path=LIST + [0])]
        els += [el("AXButton", 0, 180 + 70 * i, 440, 69, desc=lab, path=LIST + [1 + i])
                for i, lab in enumerate(results)]
        hid = normal + ((ph.HEADER,) if hidden_header else ())
        els.append(el("AXGroup", 0, 24, 440, 776, desc=ax.CHATS_LIST, path=list(HIDDEN)))
        els += chat_rows(HIDDEN, hid, 110)
    els += [el("AXGroup", 440, 0, 1000, 800, path=[0, 1]),
            el("AXStaticText", 480, 20, 300, 30, value=ph.HEADER if open_ else "Other Chat",
               path=[0, 1, 0]),
            el("AXButton", 450, 725, 24, 30, desc=LRM + "Attach", path=[0, 1, 4]),
            el("AXTextArea", 480, 720, 900, 40, value=value, path=list(BOX))]
    if send:
        els.append(el("AXButton", 1390, 725, 30, 30, desc=LRM + "Send", path=list(SEND),
                      identifier=ph.SEND_ID))
    else:
        els.append(el("AXButton", 1390, 725, 30, 30, desc=LRM + "Record voice message",
                      path=list(MIC)))
    return {"ok": True, "frontmost": False, "truncated": False, "windows": 1, "elements": els}


class SearchWa(Wa):
    """Wa (the compose box, WhatsApp's draft, Send) with the measured sidebar and its search
    box. Another chat is open and the recipient's row is not on screen (on_screen: it is). The
    list offers page scrolls that never move it (at its top and its bottom).
    open_search: the box focused and search mode on (press_ignored: search_press_ignored; or
    open_code). type_search: the box holds the text (type_code: that code; focus_lost: two
    characters landed, then search_focus_lost). While the box holds text, `results` (labels,
    default the recipient's chat alone) is drawn as the "Search results" group, unless drawn is
    False. cancel_search: AXCancel on the box at FIELD (any other path: search_field_changed)
    empties it and leaves search mode (cancel_holds: search_not_cleared, the text stays;
    cancel_closes: the open chat goes too). row_act press level 0 opens the recipient's chat
    only on the row that carries it in what is drawn (row_opens False: never; row_raises: it
    raises)."""

    def __init__(self, results=(ph.HEADER,), drawn=True, on_screen=False, hidden_header=False,
                 field=True, press_ignored=False, open_code=None, type_code=None,
                 focus_lost=False, cancel_holds=False, cancel_closes=False, row_raises=False,
                 row_opens=True, **kw):
        kw.setdefault("open", False)
        kw.setdefault("url_opens", False)
        super().__init__(**kw)
        self.search, self.mode = None, False
        self.results, self.drawn, self.on_screen = results, drawn, on_screen
        self.hidden_header, self.field = hidden_header, field
        self.press_ignored, self.open_code, self.type_code = press_ignored, open_code, type_code
        self.focus_lost, self.cancel_holds = focus_lost, cancel_holds
        self.cancel_closes, self.row_raises, self.row_opens = cancel_closes, row_raises, row_opens

    def shown(self):
        return self.results if (self.mode and self.search and self.drawn) else None

    def ax_snapshot(self):
        self.calls.append("ax_snapshot")
        return tree(search=self.search, results=self.shown(), open_=self.open,
                    value=self.value, send=bool(self.model), on_screen=self.on_screen,
                    hidden_header=self.hidden_header, field=self.field)

    def row_path(self):
        shown = self.shown()
        if shown is not None:
            return LIST + [1 + shown.index(ph.HEADER)] if ph.HEADER in shown else None
        return LIST + [1] if self.on_screen else None

    def row_act(self, path, header_name, digits, how, level):
        self.calls.append(("row_act", tuple(path), how, level))
        if self.row_raises:
            raise RuntimeError("planted")
        if self.row_opens and (how, level) == ("press", 0) and list(path) == self.row_path():
            self.open = True
            return "ok"
        return "no_action"

    def raw_actions(self, path):
        self.calls.append(("raw_actions", tuple(path)))
        return ["AXScrollToVisible", UP, DOWN, "AXShowMenu"]

    def perform(self, path, action, role, label=None):
        self.calls.append(("perform", tuple(path), action, role, label))
        return "ok"

    def open_search(self, path):
        self.calls.append(("open_search", tuple(path)))
        if self.press_ignored:
            return "search_press_ignored"
        if self.open_code:
            return self.open_code
        self.mode = True
        return "ok"

    def type_search(self, path, text):
        self.calls.append(("type_search", tuple(path), text))
        if self.focus_lost:
            self.search = text[:2]
            return "search_focus_lost"
        if self.type_code:
            return self.type_code
        self.search = text
        return "ok"

    def cancel_search(self, path):
        self.calls.append(("cancel_search", tuple(path)))
        if list(path) != FIELD:
            return "search_field_changed"
        if self.cancel_holds:
            return "search_not_cleared"
        self.search, self.mode = None, False
        if self.cancel_closes:
            self.open = False
        return "ok"


def lid(**kw):
    return ph.rcpt(url=False, **kw)


def group():
    return dict(ph.rcpt(url=False), group=True)


def dry(**over):
    return dict(ph.job(), dry=True, **over)


def go(ops, job=None, rcpt=None):
    return sender.run_send(job or dry(), rcpt or lid(), ops)


def rungs(st):
    return [r["rung"] for r in st["routes"]]


def route(st, name):
    hits = [r for r in st["routes"] if r["rung"] == name]
    if len(hits) != 1:
        return None
    if "results" in hits[0]:
        assert hits[0]["results"] in ("ok",) + sender.SEARCH_RESULT_CODES, hits[0]
    return hits[0]


def calls(ops, *names):
    return [c for c in ops.calls if isinstance(c, tuple) and c[0] in names]


def downs(ops):
    return [c for c in calls(ops, "perform") if c[2] == DOWN]


COMPOSE = ("set_text", "wake", "press_button")


class SearchResultsShapeTest(unittest.TestCase):
    def test_the_one_search_results_group_gives_its_path(self):
        self.assertEqual(ax.search_results(tree(search=ph.HEADER, results=(ph.HEADER,))), LIST)
        self.assertEqual(ax.search_results(tree(search=ph.HEADER, results=())), LIST)

    def test_anything_else_gives_none(self):
        self.assertIsNone(ax.search_results(tree()))
        t = tree(search=ph.HEADER, results=(ph.HEADER,))
        t["elements"].append(el("AXGroup", 0, 24, 440, 776, desc=RESULTS, path=[0, 0, 3]))
        self.assertIsNone(ax.search_results(t))  # two
        for change in ({"desc": "Search results for chats"}, {"role": "AXList"},
                       {"desc": None}):
            with self.subTest(change=change):
                t = tree(search=ph.HEADER, results=(ph.HEADER,))
                next(e for e in t["elements"] if e["path"] == LIST).update(change)
                self.assertIsNone(ax.search_results(t))
        for snap in ({}, {"ok": False}, {"ok": True, "elements": None},
                     dict(tree(search=ph.HEADER, results=(ph.HEADER,)), blind=True)):
            with self.subTest(snap=snap):
                self.assertIsNone(ax.search_results(snap))


class ChatRowSearchTest(unittest.TestCase):
    """chat_row leaves the search box out (it holds the name), and with `within` reads only
    rows under that group."""

    def test_the_search_box_holding_the_name_is_never_a_row_candidate(self):
        t = tree(search=ph.HEADER, on_screen=True)
        row, code = ax.chat_row(t, ph.HEADER, ph.DIGITS)
        self.assertEqual((row["path"], code), (LIST + [1], "ok"))
        self.assertEqual(ax.chat_row(tree(search=ph.HEADER), ph.HEADER, ph.DIGITS),
                         (None, "row_not_found"))

    def test_within_reads_only_the_results_group(self):
        t = tree(search=ph.HEADER, results=(OTHERS[0], ph.HEADER), hidden_header=True)
        row, code = ax.chat_row(t, ph.HEADER, ph.DIGITS, within=LIST)
        self.assertEqual((row["path"], code), (LIST + [2], "ok"))
        self.assertEqual(ax.row_refused(t, ph.HEADER, ph.DIGITS, within=LIST), 0)
        # judged over the whole window, the hidden list's row makes two
        self.assertEqual(ax.chat_row(t, ph.HEADER, ph.DIGITS)[1], "row_ambiguous")

    def test_two_results_rows_carrying_the_header_are_ambiguous(self):
        t = tree(search=ph.HEADER, results=(ph.HEADER, ph.HEADER))
        self.assertEqual(ax.chat_row(t, ph.HEADER, ph.DIGITS, within=LIST),
                         (None, "row_ambiguous"))
        self.assertEqual(ax.row_refused(t, ph.HEADER, ph.DIGITS, within=LIST), 2)

    def test_no_results_row_carrying_it_is_not_found(self):
        t = tree(search=ph.HEADER, results=(OTHERS[0],), hidden_header=True)
        self.assertEqual(ax.chat_row(t, ph.HEADER, ph.DIGITS, within=LIST),
                         (None, "row_not_found"))

    def test_the_census_within_counts_only_the_results_group(self):
        t = tree(search=ph.HEADER, results=(ph.HEADER,), hidden_header=True)
        c = ax.row_census(t, ph.HEADER, ph.DIGITS, within=LIST)
        self.assertEqual((c["totals"]["shaped"], c["totals"]["carriers"], c["totals"]["ok"]),
                         (2, 1, 1))


class SearchRungTest(unittest.TestCase):
    def test_the_rung_sits_between_chats_top_and_chats_down(self):
        r = sender.LADDER_RUNGS
        self.assertEqual(r.index("search"), r.index("chats_top") + 1)
        self.assertEqual(r.index("chats_down"), r.index("search") + 1)
        self.assertEqual((sender.SEARCH_WAIT, sender.SEARCH_CLEAR_TRIES), (1.5, 2))

    def test_lid_chat_far_down_found_by_search(self):
        ops = SearchWa()
        res = go(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("dry", "dry_stop", False),
                         res)
        st = step(res, "open_chat")
        self.assertEqual(rungs(st), ["already_open", "frontmost", "chats_top", "search", "press"])
        s = route(st, "search")
        self.assertEqual((s["code"], s["acted"], s["open"], s["type"], s["results"]),
                         ("ok", True, "ok", "ok", "ok"))
        self.assertEqual((s["rows"], s["header_rows"]), (2, 1))  # the section and the row
        self.assertEqual((st["search"], st["row"], st["how"]), ("ok", "ok", "press"))
        self.assertNotIn("chats_down", st)
        self.assertEqual(downs(ops), [])
        self.assertEqual(calls(ops, "open_search", "type_search")[:2],
                         [("open_search", tuple(FIELD)),
                          ("type_search", tuple(FIELD), ph.HEADER)])
        self.assertEqual(calls(ops, "row_act")[0], ("row_act", tuple(LIST + [1]), "press", 0))
        self.assertIn(sender.SEARCH_WAIT, ops.sleeps)
        self.assertIsNone(ops.search)

    def test_phone_chat_searched_by_number(self):
        ops = SearchWa()
        res = go(ops, rcpt=ph.rcpt())  # url True: the URL rung went first (deferred here)
        self.assertEqual(res["code"], "dry_stop", res)
        self.assertEqual(calls(ops, "type_search"), [("type_search", tuple(FIELD), ph.DIGITS)])
        self.assertLess(ops.calls.index("open_url"), ops.calls.index(("open_search",
                                                                       tuple(FIELD))))

    def test_group_searched_by_name(self):
        for rcpt in (group(), dict(ph.rcpt(), group=True)):
            with self.subTest(url=rcpt["url"]):
                ops = SearchWa()
                res = go(ops, rcpt=rcpt)
                self.assertEqual(calls(ops, "type_search"),
                                 [("type_search", tuple(FIELD), ph.HEADER)])
                self.assertIs(step(res, "open_chat")["ok"], True)

    def test_not_asked_when_the_row_is_on_screen_or_the_chat_is_open(self):
        for ops in (SearchWa(on_screen=True), SearchWa(open=True)):
            with self.subTest(open=ops.open):
                res = go(ops)
                self.assertEqual(res["code"], "dry_stop", res)
                self.assertEqual(calls(ops, "open_search", "type_search", "cancel_search"), [])
                self.assertNotIn("search", rungs(step(res, "open_chat")))
                self.assertNotIn("search_cleared", steps(res))

    def test_two_header_rows_stop_search_ambiguous(self):
        ops = SearchWa(results=(ph.HEADER, ph.HEADER))
        res = go(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "search_ambiguous", False))
        st = step(res, "open_chat")
        self.assertEqual((st["ok"], st["search"], route(st, "search")["results"]),
                         (False, "search_ambiguous", "search_ambiguous"))
        self.assertEqual(rungs(st)[-1], "search")  # the row phase ended: no press, no select
        self.assertEqual(calls(ops, "row_act", "select_child", "click_row"), [])
        self.assertEqual(downs(ops), [])
        self.assertEqual(step(res, "search_cleared")["ok"], True)
        self.assertIsNone(ops.search)
        self.assertEqual(calls(ops, *COMPOSE), [])

    def test_hidden_list_row_is_neither_counted_nor_pressed(self):
        ops = SearchWa(hidden_header=True)
        res = go(ops)
        self.assertEqual(res["code"], "dry_stop", res)
        st = step(res, "open_chat")
        self.assertEqual((route(st, "search")["results"], route(st, "search")["header_rows"]),
                         ("ok", 1))
        self.assertTrue(calls(ops, "row_act"))
        self.assertEqual({c[1] for c in calls(ops, "row_act")}, {tuple(LIST + [1])})
        self.assertFalse([c for c in calls(ops, "row_act") if c[1][:len(HIDDEN)]
                          == tuple(HIDDEN)])

    def test_no_results_group_clears_and_chats_down_goes_on(self):
        ops = SearchWa(drawn=False)
        res = go(ops)
        st = step(res, "open_chat")
        self.assertEqual((res["code"], st["search"], route(st, "search")["results"]),
                         ("chat_not_open", "search_no_results", "search_no_results"))
        self.assertEqual(step(res, "search_cleared")["code"], "ok")
        self.assertEqual(rungs(st).index("chats_down"), rungs(st).index("search") + 1)
        self.assertTrue(downs(ops))
        # chats_down scrolls the chat list the look after the clear shows, never a hidden one
        self.assertEqual({c[1] for c in downs(ops)}, {tuple(LIST)})
        self.assertLess(ops.calls.index(("cancel_search", tuple(FIELD))),
                        ops.calls.index(downs(ops)[0]))

    def test_no_results_row_carrying_the_header_clears_and_chats_down_goes_on(self):
        ops = SearchWa(results=(OTHERS[0],), hidden_header=True)
        res = go(ops)
        st = step(res, "open_chat")
        self.assertEqual(st["search"], "search_row_not_found")
        self.assertEqual(calls(ops, "row_act"), [])
        self.assertTrue(downs(ops))
        self.assertIsNone(ops.search)

    def test_field_missing_falls_to_chats_down(self):
        ops = SearchWa(field=False)
        res = go(ops)
        st = step(res, "open_chat")
        self.assertEqual(st["search"], "search_field_not_found")
        self.assertNotIn("search", rungs(st))  # skipped, nothing acted
        self.assertEqual(calls(ops, "open_search", "type_search", "cancel_search"), [])
        self.assertTrue(downs(ops))
        self.assertNotIn("search_cleared", steps(res))
        self.assertEqual(res["code"], "chat_not_open")

    def test_no_search_switch_skips_rung(self):
        ops = SearchWa()
        res = go(ops, job=dry(test=frozenset({"no_search"})))
        st = step(res, "open_chat")
        self.assertNotIn("search", rungs(st))
        self.assertNotIn("search", st)
        self.assertEqual(calls(ops, "open_search", "type_search", "cancel_search"), [])
        self.assertTrue(downs(ops))

    def test_no_scroll_switch_skips_chats_down(self):
        ops = SearchWa(drawn=False)
        res = go(ops, job=dry(test=frozenset({"no_scroll"})))
        st = step(res, "open_chat")
        self.assertIn("search", rungs(st))
        self.assertNotIn("chats_down", rungs(st))
        self.assertEqual(downs(ops), [])
        ops = SearchWa()
        res = go(ops, job=dry(test=frozenset({"no_search", "no_scroll"})))
        st = step(res, "open_chat")
        self.assertEqual([r for r in rungs(st) if r in ("search", "chats_down")], [])

    def test_press_ignored_clears_and_chats_down_goes_on(self):
        ops = SearchWa(press_ignored=True)
        res = go(ops)
        st = step(res, "open_chat")
        s = route(st, "search")
        self.assertEqual((s["code"], s["open"], s["type"], st["search"]),
                         ("search_press_ignored", "search_press_ignored", None,
                          "search_press_ignored"))
        self.assertEqual(calls(ops, "type_search"), [])
        self.assertEqual(calls(ops, "cancel_search"), [("cancel_search", tuple(FIELD))])
        self.assertEqual(step(res, "search_cleared")["ok"], True)
        self.assertTrue(downs(ops))

    def test_type_failures_clear_and_chats_down_goes_on(self):
        for code in ("search_field_changed", "search_text_mismatch", "search_keys_failed"):
            with self.subTest(code=code):
                ops = SearchWa(type_code=code)
                res = go(ops)
                st = step(res, "open_chat")
                self.assertEqual((route(st, "search")["type"], st["search"]), (code, code))
                self.assertEqual(step(res, "search_cleared")["ok"], True)
                self.assertEqual(calls(ops, "row_act"), [])
                self.assertTrue(downs(ops))

    def test_focus_leaves_field_between_keys_stops(self):
        ops = SearchWa(focus_lost=True)
        res = go(ops)
        st = step(res, "open_chat")
        self.assertEqual((route(st, "search")["type"], st["search"]),
                         ("search_focus_lost", "search_focus_lost"))
        # one typing call, which stops at the key focus left on (axnative.type_box)
        self.assertEqual(len(calls(ops, "type_search")), 1)
        self.assertEqual(calls(ops, "row_act"), [])
        self.assertIsNone(ops.search)
        self.assertEqual(step(res, "search_cleared")["ok"], True)
        self.assertEqual(calls(ops, *COMPOSE), [])

    def test_search_cleared_before_first_contents_check(self):
        ops = SearchWa()
        res = go(ops)
        names = steps(res)
        i = names.index("open_chat")
        self.assertEqual(names[i:i + 3], ["open_chat", "search_cleared", "contents"])
        sc = step(res, "search_cleared")
        self.assertEqual((sc["ok"], sc["code"], sc["cleared"], sc["view"]),
                         (True, "ok", True, "ok"))
        cancel = ops.calls.index(("cancel_search", tuple(FIELD)))
        self.assertLess(cancel, next(i for i, c in enumerate(ops.calls)
                                     if isinstance(c, tuple) and c[0] == "recent_tail"))
        self.assertLess(cancel, ops.calls.index(calls(ops, "set_text")[0]))
        # one fresh look after the clear's own, before the contents check reads anything
        self.assertEqual(ops.calls[cancel + 1:cancel + 3], ["ax_snapshot", "ax_snapshot"])

    def test_clear_fails_twice_stops_search_not_cleared_nothing_typed(self):
        ops = SearchWa(cancel_holds=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "search_not_cleared", False))
        self.assertIs(step(res, "open_chat")["ok"], True)
        sc = step(res, "search_cleared")
        self.assertEqual((sc["ok"], sc["code"], sc["cleared"]),
                         (False, "search_not_cleared", False))
        self.assertEqual(len(calls(ops, "cancel_search")), sender.SEARCH_CLEAR_TRIES)
        self.assertEqual(calls(ops, *COMPOSE), [])
        self.assertNotIn("contents", steps(res))

    def test_a_clear_that_fails_inside_the_rung_stops_the_ladder(self):
        ops = SearchWa(drawn=False, cancel_holds=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "search_not_cleared"))
        st = step(res, "open_chat")
        self.assertEqual(rungs(st)[-1], "search")
        self.assertEqual(downs(ops), [])
        self.assertEqual(calls(ops, "row_act", "select_child"), [])
        self.assertEqual(len(calls(ops, "cancel_search")), sender.SEARCH_CLEAR_TRIES)
        self.assertEqual(calls(ops, *COMPOSE), [])
        self.assertEqual(steps(res).count("search_cleared"), 1)

    def test_a_clear_that_changes_the_view_stops_chat_not_open(self):
        ops = SearchWa(cancel_closes=True)
        res = go(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "chat_not_open", False))
        sc = step(res, "search_cleared")
        self.assertEqual((sc["ok"], sc["code"], sc["cleared"], sc["view"]),
                         (False, "chat_not_open", True, "chat_not_open"))
        self.assertEqual(calls(ops, *COMPOSE), [])
        self.assertNotIn("contents", steps(res))

    def test_contents_mismatch_after_search_still_clears(self):
        ops = SearchWa()
        bad = {"result": "mismatch", "reason": "differs", "expected": 3, "observed": 3,
               "matched": 0}
        with mock.patch.object(sender.contents, "check", return_value=bad):
            res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("failed", "contents_mismatch"))
        names = steps(res)
        self.assertLess(names.index("search_cleared"), names.index("contents"))
        self.assertIsNone(ops.search)
        self.assertFalse(ops.mode)
        self.assertEqual(calls(ops, *COMPOSE), [])

    def test_an_open_that_failed_to_open_the_chat_still_clears(self):
        ops = SearchWa(row_opens=False)
        res = go(ops)
        self.assertEqual(res["code"], "chat_not_open")
        self.assertEqual(step(res, "search_cleared")["ok"], True)
        self.assertIsNone(ops.search)

    def test_an_exception_after_the_search_opened_still_clears(self):
        ops = SearchWa(row_raises=True)
        with self.assertRaises(RuntimeError):
            go(ops)
        self.assertEqual(calls(ops, "cancel_search"), [("cancel_search", tuple(FIELD))])
        self.assertIsNone(ops.search)

    def test_search_text_never_reaches_compose_box(self):
        for rcpt, text in ((lid(), ph.HEADER), (ph.rcpt(), ph.DIGITS)):
            with self.subTest(text=text):
                ops = SearchWa()
                res = go(ops, rcpt=rcpt)
                self.assertEqual(res["code"], "dry_stop", res)
                self.assertEqual({c[1] for c in calls(ops, "open_search", "type_search",
                                                      "cancel_search")}, {tuple(FIELD)})
                for c in calls(ops, "set_text", "wake"):
                    self.assertNotEqual(c[1], tuple(FIELD))
                    self.assertIn(c[2], (ph.TEXT, ""))
                blob = json.dumps(res)
                for secret in (ph.HEADER, ph.DIGITS, ph.TEXT) + OTHERS:
                    self.assertNotIn(secret, blob)


class MovedRowTest(unittest.TestCase):
    """The row was on screen, but the look just before the press saw another element there
    (row_changed; the Pro, 2026-12-30 13:51): one fresh look, then the search."""

    class Gone(SearchWa):
        """The first `gone` row rungs answer row_changed; hides: the row leaves the screen with
        the first of them; twin: a second row carrying the header shows then."""
        gone, hides, twin = 1, False, False

        def row_act(self, path, header_name, digits, how, level):
            if self.gone:
                self.gone -= 1
                self.calls.append(("row_act", tuple(path), how, level))
                self.on_screen = self.on_screen and not self.hides
                self.hidden = self.twin
                return "row_changed"
            return super().row_act(path, header_name, digits, how, level)

        hidden = False

        def ax_snapshot(self):
            snap = super().ax_snapshot()
            if self.hidden:
                snap["elements"].append(el("AXButton", 0, 600, 440, 69, desc=ph.HEADER,
                                           path=LIST + [9]))
            return snap

    def go(self, ops, **over):
        for k in ("gone", "hides", "twin"):
            if k in over:
                setattr(ops, k, over.pop(k))
        res = go(ops, dry(**over)) if over else go(ops)
        return res, step(res, "open_chat")

    def test_the_fresh_look_finds_the_row_and_it_is_pressed(self):
        ops = self.Gone(on_screen=True)
        res, st = self.go(ops)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        self.assertEqual(rungs(st)[-3:], ["press", "row_again", "press"])
        self.assertEqual((st["row_open"], st["how"]), ("ok", "press"))
        self.assertEqual(calls(ops, "open_search"), [])

    def test_the_row_no_longer_on_screen_is_searched_for(self):
        ops = self.Gone(on_screen=True)
        res, st = self.go(ops, hides=True)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        self.assertEqual(rungs(st)[-4:], ["press", "row_again", "search", "press"])
        self.assertEqual(route(st, "row_again")["code"], "row_not_found")
        self.assertEqual(st["search"], "ok")

    def test_gone_twice_goes_on_to_the_search_once(self):
        ops = self.Gone(on_screen=True)
        res, st = self.go(ops, gone=2)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"), res)
        self.assertEqual(rungs(st)[-5:], ["press", "row_again", "press", "search", "press"])

    def test_a_row_that_never_stays_ends_the_step(self):
        ops = self.Gone(on_screen=True)
        res, st = self.go(ops, gone=99)
        self.assertEqual((res["state"], res["code"], st["row_open"]),
                         ("failed", "chat_not_open", "row_changed"), res)
        self.assertEqual(rungs(st)[-5:], ["press", "row_again", "press", "search", "press"])
        self.assertEqual(rungs(st).count("row_again"), 1)
        self.assertFalse([c for c in ops.calls if c[0] in ("set_text", "press_button")])
        self.assertEqual(step(res, "search_cleared")["code"], "ok")

    def test_two_rows_in_the_fresh_look_end_it_nothing_pressed(self):
        ops = self.Gone(on_screen=True)
        res, st = self.go(ops, twin=True)
        self.assertEqual((res["code"], st["row"]), ("chat_not_open", "row_ambiguous"))
        self.assertEqual(rungs(st)[-2:], ["press", "row_again"])
        self.assertEqual(len(calls(ops, "row_act")), 1)

    def test_a_chat_that_opened_by_the_fresh_look_is_not_recorded_as_a_moved_row(self):
        class Opens(self.Gone):
            def row_act(self, *a):
                got = super().row_act(*a)
                self.open = True  # the first press landed late, or a person opened it
                return got
        res, st = self.go(Opens(on_screen=True))
        self.assertEqual((res["code"], st["ok"]), ("dry_stop", True), res)
        self.assertEqual(rungs(st)[-2:], ["press", "row_again"])
        # nothing acted on a row, so the record says nothing about one
        self.assertEqual([k for k in ("row_open", "row_how", "row_level") if k in st], [])

    def test_no_search_switch_never_searches(self):
        ops = self.Gone(on_screen=True)
        res, st = self.go(ops, gone=99, test=["no_search"])
        self.assertEqual((res["code"], rungs(st)[-3:]),
                         ("chat_not_open", ["press", "row_again", "press"]))
        self.assertEqual(calls(ops, "open_search"), [])


class SearchLookStoppedTest(unittest.TestCase):
    """Final review: the open and the typing went, but the look after the typing stopped the
    ladder (here a blind look), so no results were read: the outcome is search_look_stopped,
    never "ok"; the caller still clears the search."""

    def test_a_blind_look_after_the_typing_records_search_look_stopped(self):
        class BlindOnce(SearchWa):
            def type_search(self, path, text):
                self.blind_next = True
                return super().type_search(path, text)

            def ax_snapshot(self):
                snap = super().ax_snapshot()
                if getattr(self, "blind_next", False):
                    self.blind_next = False
                    snap = dict(snap, blind=True)
                return snap
        ops = BlindOnce()
        res = go(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "ax_blind", False))
        st = step(res, "open_chat")
        s = route(st, "search")
        self.assertEqual((s["code"], s["open"], s["type"], s["results"]),
                         ("ok", "ok", "ok", "search_look_stopped"))
        self.assertEqual(st["search"], "search_look_stopped")
        self.assertIn("search_look_stopped", sender.SEARCH_RESULT_CODES)
        self.assertEqual(rungs(st)[-1], "search")
        self.assertEqual(calls(ops, "row_act", "select_child"), [])
        self.assertEqual(step(res, "search_cleared")["ok"], True)
        self.assertIsNone(ops.search)
        self.assertEqual(calls(ops, *COMPOSE), [])


class FarDownWa(SearchWa):
    """SearchWa whose chat list is left `down` pages down (its rows' labels change with every
    page, so chats_top sees it move until the top) and whose every look takes `look_s` seconds
    of the fake clock (the Pro's look takes about 8 s, live file). AXScrollUpByPage scrolls up
    one page, never past the top; the recipient's row is not in the list at any page."""

    def __init__(self, down=6, look_s=8.0, **kw):
        super().__init__(**kw)
        self.down, self.look_s = down, look_s

    def ax_snapshot(self):
        self.t += self.look_s
        snap = super().ax_snapshot()
        if self.shown() is None:
            n = len(LIST) + 1
            for e in snap["elements"]:
                p = e["path"]
                if len(p) == n and p[:-1] == LIST:
                    e["desc"] = "Planted Page %d Row %d" % (self.down, p[-1])
        return snap

    def perform(self, path, action, role, label=None):
        got = super().perform(path, action, role, label)
        if action == UP and self.down > 0:
            self.down -= 1
        return got


class SearchBudgetTest(unittest.TestCase):
    """Final review I1: chats_top keeps back the search rung's cost and one row rung when a
    search will follow, so a list left far down never uses up the open budget before it."""

    def test_list_six_pages_down_on_a_slow_mac_still_searches_and_wins(self):
        ops = FarDownWa(down=6)
        res = go(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("dry", "dry_stop", False),
                         res)
        st = step(res, "open_chat")
        self.assertEqual(rungs(st), ["already_open", "frontmost", "chats_top", "search", "press"])
        top = route(st, "chats_top")
        self.assertEqual(top["stop"], "budget")
        self.assertGreater(top["pages"], 0)
        s = route(st, "search")
        self.assertEqual((s["code"], s["acted"], s["results"]), ("ok", True, "ok"))
        self.assertIs(route(st, "press")["verify"], True)
        self.assertLessEqual(st["ms"], sender.OPEN_BUDGET * 1000)
        self.assertEqual(step(res, "search_cleared")["ok"], True)

    def test_without_a_search_to_follow_chats_top_climbs_to_the_top(self):
        for job, field in ((dry(test=frozenset({"no_search"})), True), (dry(), False)):
            with self.subTest(field=field):
                ops = FarDownWa(down=6, field=field)
                st = step(go(ops, job=job), "open_chat")
                # one row rung kept back only: all six pages fit (the seventh, which would
                # read the top, does not), and the list is back at its top
                self.assertEqual(route(st, "chats_top")["pages"], 6)
                self.assertEqual(ops.down, 0)

    def test_the_search_typing_allowance_grows_with_the_text(self):
        self.assertGreater(sender.SEARCH_KEY_EST, 0)


class SearchProbeRowsTest(unittest.TestCase):
    """R5: the probe's rows_after and header_rows count the "Search results" group, not the
    hidden "List of chats"."""

    def test_rows_after_count_the_results_group(self):
        ops = SearchWa(hidden_header=True)
        res = sender.run_send(dry(probe="search", test=frozenset()), lid(), ops)
        p = res["probe"]
        self.assertEqual((res["code"], p["rows_before"], p["rows_after"], p["header_rows"]),
                         ("probe_done", 3, 2, 1))
        self.assertIs(p["cleared"], True)


if __name__ == "__main__":
    unittest.main()
