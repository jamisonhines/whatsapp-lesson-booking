"""The chat list left scrolled down (found live on the MacBook Air, WhatsApp 27.1.19,
2026-12-28): the "List of chats" group showed chats from days before, so the recipient's row
was not rendered and the open-chat ladder ran out with row_not_found (an @lid chat has no URL
rung). AXScrollUpByPage on that group, twice, brought the list back to the top and the row
was found.

Rung chats_top: only when the row is not found and the latest look holds exactly one "List of
chats" group that offers AXScrollUpByPage, that group is scrolled up one page at a time, a
fresh look after each page, until something carrying the header shows, the list stops changing
(the top), or a fixed cap or the budget is reached. The row is then looked for again in the
last look, and the ladder's row rungs go on exactly as before. Nothing is pressed, selected or
typed by the rung itself.

No test touches AX, open or WhatsApp."""
from __future__ import annotations

import unittest

import sender_helpers as ph
from sender_helpers import el
from sender import ax, sender
from test_sender_flow import Wa, run, step

LIST = [0, 0, 1, 0, 0, 1, 0, 0]
ROW = LIST + [1]  # the recipient's row, the second newest chat (as measured)


def scrolled_tree(down, has_row=True, label="List of chats", role="AXGroup", twice=False,
                  blind=False):
    """The Air's chat list as measured on 2026-12-28: window [0, 25] 1440x875, the left
    pane's "List of chats" AXGroup [0, 25] 414x875 holding one AXButton per chat, 68.5 high,
    the chat's name in its description. `down`: how many pages the list is scrolled down;
    the recipient's row (when has_row) is rendered only at the top (down 0). Another chat is
    open on the right."""
    els = [el("AXWindow", 0, 25, 1440, 875, title="WhatsApp", path=[0]),
           el("AXHeading", 189, 62, 37, 16, desc="Chats", path=[0, 0, 1, 0, 0, 0, 1]),
           el(role, 0, 25, 414, 875, desc=label, path=LIST)]
    for i in range(6):
        name = f"Chat {down}-{i}"
        if down == 0 and i == 1 and has_row:
            name = ph.HEADER
        els.append(el("AXButton", 0, 127 + 68.5 * i, 414, 68.5, desc=name, path=LIST + [i]))
    if twice:
        els.append(el(role, 0, 25, 414, 875, desc=label, path=[0, 0, 1, 0, 0, 2]))
    els += [el("AXStaticText", 440, 60, 300, 30, value="Other Chat", path=[0, 0, 1, 2, 0]),
            el("AXTextArea", 430, 850, 900, 40, value="", path=[0, 0, 1, 2, 1, 5])]
    snap = {"ok": True, "frontmost": False, "truncated": False, "windows": 1, "elements": els}
    if blind:
        snap["blind"] = True
    return snap


class ScrolledWa(Wa):
    """Wa whose chat list is scrolled `down` pages. perform(AXScrollUpByPage) on the list
    scrolls it up one page (never past the top) and answers `scroll_code`; raw_actions gives
    `actions`. The ladder's press on the row opens the chat (Wa's opens_at), and the fake
    records the path it was handed."""

    def __init__(self, down=2, has_row=True, actions=("AXScrollToVisible", "AXCancel",
                 "AXScrollDownByPage", "AXScrollUpByPage", "AXShowMenu"), scroll_code="ok",
                 tree=scrolled_tree, **kw):
        kw.setdefault("open", False)
        kw.setdefault("url_opens", False)
        super().__init__(**kw)
        self.down, self.has_row, self.actions = down, has_row, actions
        self.scroll_code, self.make_tree = scroll_code, tree

    def ax_snapshot(self):
        if self.open:
            return super().ax_snapshot()
        self.calls.append("ax_snapshot")
        return self.make_tree(self.down, self.has_row)

    def raw_actions(self, path):
        self.calls.append(("raw_actions", tuple(path)))
        return list(self.actions)

    def perform(self, path, action, role, label=None):
        self.calls.append(("perform", tuple(path), action, role, label))
        if self.scroll_code == "ok" and action == "AXScrollUpByPage" and self.down > 0:
            self.down -= 1
        return self.scroll_code


def rungs(st):
    return [r["rung"] for r in st["routes"]]


def top_route(st):
    hits = [r for r in st["routes"] if r["rung"] == "chats_top"]
    if len(hits) != 1:
        return None
    assert hits[0]["stop"] in sender.CHATS_TOP_STOPS, hits[0]
    return hits[0]


def scrolls(ops, action="AXScrollUpByPage"):
    """The page scrolls in one direction; chats_down's pages (the next rung) are its own."""
    return [c for c in ops.calls
            if isinstance(c, tuple) and c[0] == "perform" and c[2] == action]


def lid():
    return ph.rcpt(url=False)


ACTS = ("row_act", "select_child", "click_row", "set_text", "press_button", "wake")


def acts(ops):
    return [c for c in ops.calls if isinstance(c, tuple) and c[0] in ACTS]


class ChatsListShapeTest(unittest.TestCase):
    def test_the_measured_list_gives_its_path(self):
        self.assertEqual(ax.chats_list(scrolled_tree(2)), LIST)

    def test_only_one_group_with_that_whole_label(self):
        for kw in ({"label": "List of chats and more"}, {"label": "Chats"},
                   {"role": "AXButton"}, {"twice": True}):
            with self.subTest(kw=kw):
                self.assertIsNone(ax.chats_list(scrolled_tree(2, **kw)))

    def test_direction_marks_do_not_matter(self):
        self.assertEqual(ax.chats_list(scrolled_tree(2, label="\u200eList of chats")), LIST)

    def test_odd_snapshots_give_nothing(self):
        for snap in ({}, {"ok": False}, {"ok": True, "elements": None},
                     {"ok": True, "elements": [None, 3]}, scrolled_tree(2, blind=True)):
            with self.subTest(snap=snap):
                self.assertIsNone(ax.chats_list(snap))

    def test_the_scroll_re_reads_the_live_description_first(self):
        # what RealOps.perform does with the rung's arguments (ax.perform, label given)
        for live, want in (("\u200eList of chats", "ok"), ("List of calls", "label_changed"),
                           (None, "label_changed")):
            seen = []

            class N:
                def whatsapp_pid(self):
                    return 4242

                def perform(self, pid, path, action, role, same=None):
                    seen.append((path, action, role))
                    return "ok" if same(live) else "label_changed"
            with self.subTest(live=live):
                self.assertEqual(ax.perform(LIST, ax.SCROLL_UP, "AXGroup", native=N(),
                                            label=ax.CHATS_LIST), want)
                self.assertEqual(seen, [(LIST, "AXScrollUpByPage", "AXGroup")])

    def test_the_view_changes_with_a_page_and_not_without_one(self):
        a, b = ax.list_view(scrolled_tree(2), LIST), ax.list_view(scrolled_tree(1), LIST)
        self.assertNotEqual(a, b)
        self.assertEqual(a, ax.list_view(scrolled_tree(2), LIST))
        self.assertTrue(a)


class ChatsTopLadderTest(unittest.TestCase):
    def test_a_scrolled_list_is_scrolled_up_and_the_row_opens_the_chat(self):
        ops = ScrolledWa(down=2)
        res = run(ops, rcpt=lid())
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
        st = step(res, "open_chat")
        self.assertEqual(rungs(st)[:4], ["already_open", "frontmost", "chats_top", "press"])
        top = top_route(st)
        self.assertEqual((top["code"], top["acted"], top["verify"], top["pages"], top["stop"]),
                         ("ok", True, False, 2, "row"))
        self.assertEqual(st["chats_top"], "ok")
        self.assertEqual(st["row"], "ok")
        self.assertEqual(st["how"], "press")
        self.assertEqual(scrolls(ops), [("perform", tuple(LIST), "AXScrollUpByPage", "AXGroup",
                                         "List of chats")] * 2)
        # the row press is handed the row the fresh look found, nothing else
        self.assertEqual(acts(ops)[0], ("row_act", tuple(ROW), "press", 0))

    def test_still_not_found_refuses_as_before_with_the_scroll_recorded(self):
        ops = ScrolledWa(down=2, has_row=False)
        res = run(ops, rcpt=lid())
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "chat_not_open", False))
        st = step(res, "open_chat")
        self.assertEqual((st["code"], st["row"]), ("chat_not_open", "row_not_found"))
        top = top_route(st)
        # two pages moved the list, the third did not: the top
        self.assertEqual((top["code"], top["acted"], top["pages"], top["stop"]),
                         ("ok", True, 3, "top"))
        self.assertEqual(st["chats_top"], "ok")
        self.assertEqual(acts(ops), [])  # nothing pressed, selected or typed
        self.assertEqual(rungs(st)[rungs(st).index("chats_top") + 1:],
                         ["chats_down"] + ["press"] * 4 + ["select"] * 4 + ["selected_children"])

    def test_a_list_already_at_the_top_costs_one_page(self):
        ops = ScrolledWa(down=0, has_row=False)
        st = step(run(ops, rcpt=lid()), "open_chat")
        top = top_route(st)
        self.assertEqual((top["pages"], top["stop"]), (1, "top"))
        self.assertEqual(len(scrolls(ops)), 1)

    def test_no_scroll_action_leaves_the_ladder_as_it_was(self):
        ops = ScrolledWa(down=2, actions=("AXScrollToVisible", "AXCancel", "AXShowMenu"))
        res = run(ops, rcpt=lid())
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "chat_not_open", False))
        st = step(res, "open_chat")
        self.assertEqual(rungs(st), ["already_open", "frontmost"] + ["press"] * 4
                         + ["select"] * 4 + ["selected_children"])
        self.assertNotIn("chats_top", st)
        self.assertEqual(st["row"], "row_not_found")
        self.assertEqual(scrolls(ops), [])
        self.assertEqual(acts(ops), [])

    def test_no_chat_list_group_asks_nothing(self):
        # the plain test tree (no "List of chats"): not even the actions are read
        ops = Wa(open=False, url_opens=False, rows=0, opens_at=None)
        st = step(run(ops, rcpt=lid()), "open_chat")
        self.assertNotIn("chats_top", rungs(st))
        self.assertNotIn("chats_top", st)

    def test_the_cap_is_respected(self):
        ops = ScrolledWa(down=50, has_row=False)
        res = run(ops, rcpt=lid())
        st = step(res, "open_chat")
        top = top_route(st)
        self.assertEqual((top["pages"], top["stop"]), (sender.CHATS_TOP_PAGES, "cap"))
        self.assertEqual(len(scrolls(ops)), sender.CHATS_TOP_PAGES)
        self.assertEqual((res["code"], st["row"]), ("chat_not_open", "row_not_found"))

    def test_a_list_left_as_far_down_as_chats_down_goes_is_brought_back(self):
        ops = ScrolledWa(down=sender.CHATS_DOWN_PAGES)
        res = run(ops, rcpt=lid())
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
        st = step(res, "open_chat")
        top = top_route(st)
        self.assertEqual((top["pages"], top["stop"]), (20, "row"))
        self.assertIs(st["budget_hit"], False)
        self.assertLessEqual(st["ms"], sender.OPEN_BUDGET * 1000)
        self.assertEqual(sender.CHATS_TOP_PAGES, sender.CHATS_DOWN_PAGES + 1)

    def test_a_refused_scroll_is_recorded_and_not_asked_again(self):
        ops = ScrolledWa(down=2, scroll_code="label_changed")
        res = run(ops, rcpt=lid())
        st = step(res, "open_chat")
        top = top_route(st)
        self.assertEqual((top["code"], top["acted"], top["pages"], top["stop"]),
                         ("label_changed", False, 0, "refused"))
        self.assertEqual(st["chats_top"], "label_changed")
        self.assertEqual(len(scrolls(ops)), 1)
        self.assertEqual((res["code"], st["row"]), ("chat_not_open", "row_not_found"))
        self.assertEqual(acts(ops), [])

    def test_a_page_that_does_not_fit_the_budget_is_not_scrolled(self):
        class Slow(ScrolledWa):
            def make_frontmost(self):
                self.t += sender.OPEN_BUDGET - 3  # no page and row rung fit after this
                return super().make_frontmost()
        ops = Slow(down=2)
        res = run(ops, rcpt=lid())
        st = step(res, "open_chat")
        self.assertEqual(st.get("chats_top"), "budget")
        self.assertEqual(scrolls(ops), [])
        self.assertTrue(st["budget_hit"])
        self.assertEqual(res["code"], "chat_not_open")

    def test_scrolling_stops_while_a_row_rung_still_fits(self):
        class Slow(ScrolledWa):
            def perform(self, path, action, role, label=None):
                self.t += 20  # each page is slow
                return super().perform(path, action, role, label)
        ops = Slow(down=50, has_row=False)
        st = step(run(ops, rcpt=lid()), "open_chat")
        top = top_route(st)
        self.assertEqual(top["stop"], "budget")
        self.assertLess(top["pages"], sender.CHATS_TOP_PAGES)
        self.assertTrue(st["budget_hit"])

    def test_a_blind_look_after_a_page_stops_the_step_blind(self):
        def tree(down, has_row):
            return scrolled_tree(down, has_row, blind=down < 2)
        ops = ScrolledWa(down=2, tree=tree)
        res = run(ops, rcpt=lid())
        st = step(res, "open_chat")
        self.assertEqual((res["code"], st["code"]), ("ax_blind", "ax_blind"))
        self.assertEqual((top_route(st)["pages"], top_route(st)["stop"]), (1, "look"))
        self.assertEqual(acts(ops), [])

    def test_the_url_comes_first_for_a_phone_chat(self):
        ops = ScrolledWa(down=2, url_opens=True)
        res = run(ops)
        self.assertEqual(res["state"], "sent", res)
        self.assertEqual(rungs(step(res, "open_chat")), ["already_open", "url"])
        self.assertEqual(scrolls(ops), [])

    def test_a_found_row_never_scrolls(self):
        ops = ScrolledWa(down=0)
        res = run(ops, rcpt=lid())
        self.assertEqual(res["state"], "sent", res)
        self.assertNotIn("chats_top", rungs(step(res, "open_chat")))
        self.assertEqual(scrolls(ops), [])

    def test_a_group_send_uses_the_same_rung(self):
        # a group send opens its chat by the same ladder (no URL rung, digits None)
        ops = ScrolledWa(down=1)
        res = run(ops, rcpt=dict(lid(), digits=None))
        st = step(res, "open_chat")
        self.assertIs(st["ok"], True, st)
        self.assertEqual((top_route(st)["pages"], top_route(st)["stop"]), (1, "row"))

    def test_the_rung_is_named_in_the_ladder(self):
        self.assertEqual(sender.LADDER_RUNGS.index("chats_top"),
                         sender.LADDER_RUNGS.index("chats_back") + 1)


if __name__ == "__main__":
    unittest.main()
