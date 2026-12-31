"""Rung chats_down: a chat older than the ones on screen is not rendered, so the chat list is
scrolled down a page at a time until its row shows.

Only when the row is not found and the latest look holds exactly one "List of chats" group that
offers AXScrollDownByPage, that group is scrolled down one page at a time, a fresh look after
each page, until something carrying the header shows, the list stops changing (the bottom), or a
fixed cap or the budget is reached. It runs after chats_top has brought the list to its top.
Nothing is pressed, selected or typed by the rung itself.

No test touches AX, open or WhatsApp."""
from __future__ import annotations

import unittest

import sender_helpers as ph
from sender_helpers import el
from sender import sender
from test_sender_chats_top import LIST, ROW, ScrolledWa, acts, lid, rungs, scrolls, top_route
from test_sender_flow import run, step

DOWN = "AXScrollDownByPage"


def paged_tree(at, row_at, label="List of chats", twice=False):
    """The chat list `at` pages down from its top; the recipient's row (the second one, ROW) is
    rendered only on page `row_at` (None: never). Another chat is open on the right."""
    els = [el("AXWindow", 0, 25, 1440, 875, title="WhatsApp", path=[0]),
           el("AXGroup", 0, 25, 414, 875, desc=label, path=LIST)]
    for i in range(6):
        name = ph.HEADER if at == row_at and i == 1 else f"Chat {at}-{i}"
        els.append(el("AXButton", 0, 127 + 68.5 * i, 414, 68.5, desc=name, path=LIST + [i]))
    if twice:
        els.append(el("AXGroup", 0, 25, 414, 875, desc=label, path=[0, 0, 1, 0, 0, 2]))
    els += [el("AXStaticText", 440, 60, 300, 30, value="Other Chat", path=[0, 0, 1, 2, 0]),
            el("AXTextArea", 430, 850, 900, 40, value="", path=[0, 0, 1, 2, 1, 5])]
    return {"ok": True, "frontmost": False, "truncated": False, "windows": 1, "elements": els}


class PagedWa(ScrolledWa):
    """A list at its top whose recipient row is `row_at` pages down and whose last page is
    `bottom`. Each page down takes `page_s` seconds."""

    def __init__(self, row_at=3, bottom=50, twice=False, page_s=0, **kw):
        super().__init__(down=0, **kw)
        self.row_at, self.bottom, self.twice, self.page_s = row_at, bottom, twice, page_s
        self.at = 0

    def ax_snapshot(self):
        if self.open:
            return super().ax_snapshot()
        self.calls.append("ax_snapshot")
        return paged_tree(self.at, self.row_at, twice=self.twice)

    def perform(self, path, action, role, label=None):
        got = super().perform(path, action, role, label)
        if action == DOWN:
            self.t += self.page_s
            if got == "ok":
                self.at = min(self.at + 1, self.bottom)
        return got


def down_route(st):
    hits = [r for r in st["routes"] if r["rung"] == "chats_down"]
    if len(hits) != 1:
        return None
    assert hits[0]["stop"] in sender.CHATS_DOWN_STOPS, hits[0]
    return hits[0]


def downs(ops):
    return scrolls(ops, DOWN)


class ChatsDownLadderTest(unittest.TestCase):
    def test_row_three_pages_down_is_found_and_opened(self):
        ops = PagedWa(row_at=3)
        res = run(ops, job=dict(ph.job(), dry=True), rcpt=lid())
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("dry", "dry_stop", False),
                         res)
        st = step(res, "open_chat")
        down = down_route(st)
        self.assertEqual((down["code"], down["acted"], down["verify"], down["pages"],
                          down["stop"]), ("ok", True, False, 3, "row"))
        self.assertEqual((st["chats_down"], st["row"], st["how"]), ("ok", "ok", "press"))
        self.assertEqual(downs(ops), [("perform", tuple(LIST), DOWN, "AXGroup",
                                       "List of chats")] * 3)
        self.assertEqual(acts(ops)[0], ("row_act", tuple(ROW), "press", 0))

    def test_runs_only_after_chats_top_found_nothing(self):
        st = step(run(PagedWa(row_at=2), rcpt=lid()), "open_chat")
        self.assertEqual(rungs(st)[:5],
                         ["already_open", "frontmost", "chats_top", "chats_down", "press"])
        self.assertEqual(top_route(st)["stop"], "top")
        # a row the scroll up brought back is never scrolled past
        ops = ScrolledWa(down=2)
        self.assertNotIn("chats_down", step(run(ops, rcpt=lid()), "open_chat"))
        self.assertEqual(downs(ops), [])

    def test_stops_at_bottom_when_list_stops_moving(self):
        ops = PagedWa(row_at=None, bottom=2)
        res = run(ops, rcpt=lid())
        st = step(res, "open_chat")
        down = down_route(st)
        # two pages moved the list, the third did not
        self.assertEqual((down["pages"], down["stop"]), (3, "bottom"))
        self.assertEqual((res["code"], st["code"], res["pressed"]),
                         ("chat_not_open", "chat_not_open", False))

    def test_stops_at_cap(self):
        ops = PagedWa(row_at=None)
        res = run(ops, rcpt=lid())
        st = step(res, "open_chat")
        down = down_route(st)
        self.assertEqual(sender.CHATS_DOWN_PAGES, 20)
        self.assertEqual((down["pages"], down["stop"]), (20, "cap"))
        self.assertEqual(len(downs(ops)), 20)
        self.assertEqual((res["code"], st["row"]), ("chat_not_open", "row_not_found"))

    def test_budget_stops_before_a_page_that_would_cross_it(self):
        ops = PagedWa(row_at=None, page_s=19)  # three pages fit in 90 s, a fourth does not
        res = run(ops, rcpt=lid())
        st = step(res, "open_chat")
        down = down_route(st)
        self.assertEqual((down["pages"], down["stop"]), (3, "budget"))
        self.assertIs(st["budget_hit"], True)
        self.assertEqual(res["code"], "chat_not_open")
        self.assertLessEqual(st["ms"], sender.OPEN_BUDGET * 1000)

    def test_a_refused_scroll_is_recorded_and_not_asked_again(self):
        ops = PagedWa(scroll_code="label_changed")
        st = step(run(ops, rcpt=lid()), "open_chat")
        down = down_route(st)
        self.assertEqual((down["code"], down["acted"], down["pages"], down["stop"]),
                         ("label_changed", False, 0, "refused"))
        self.assertEqual(len(downs(ops)), 1)

    def test_skipped_without_scroll_down_action(self):
        ops = PagedWa(actions=("AXScrollToVisible", "AXScrollUpByPage"))
        st = step(run(ops, rcpt=lid()), "open_chat")
        self.assertNotIn("chats_down", rungs(st))
        self.assertNotIn("chats_down", st)
        self.assertEqual(downs(ops), [])

    def test_skipped_with_two_lists(self):
        ops = PagedWa(twice=True)
        st = step(run(ops, rcpt=lid()), "open_chat")
        self.assertNotIn("chats_down", rungs(st))
        self.assertNotIn("chats_down", st)
        self.assertEqual(downs(ops), [])

    def test_never_presses_or_types(self):
        ops = PagedWa(row_at=3)
        run(ops, rcpt=lid())
        first = ops.calls.index(acts(ops)[0])
        top = next(i for i, c in enumerate(ops.calls)
                   if isinstance(c, tuple) and c[0] == "perform")
        acted = [c[2] if c[0] == "perform" else c[0] for c in ops.calls[top + 1:first]
                 if isinstance(c, tuple) and c[0] != "raw_actions"]
        self.assertEqual(acted, [DOWN] * 3)

    def test_the_rung_is_named_in_the_ladder(self):
        # the search rung (Task 4) sits between chats_top and chats_down
        self.assertEqual(sender.LADDER_RUNGS.index("chats_down"),
                         sender.LADDER_RUNGS.index("chats_top") + 2)
        self.assertEqual((sender.OPEN_BUDGET, sender.OPEN_CEILING), (90, 110))


if __name__ == "__main__":
    unittest.main()
