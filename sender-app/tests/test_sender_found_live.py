"""Two states found live on the MacBook Air (WhatsApp 27.1.19, 2026-12-23) that stopped a send
before anything was pressed, and the one press that gets out of each.

(a) WhatsApp minimized and hidden: the background reopen (`open -g`) left it with no window at
all (ax_blind). Its own menu item WhatsApp > "Open main window", pressed by AX, brought the
window back without bringing WhatsApp forward. ax.snapshot's first recovery for a WhatsApp
that reads but shows no window is now that press; the old reopen follows only when it fails.

(b) WhatsApp left inside a community: the chat list is replaced by the community's own list,
and the left pane's header holds a "Chats" back button at its far left. The chat's row is not
found (row_not_found). The open-chat ladder presses that exact button once (rung chats_back),
looks again, and looks for the row in the fresh look.

No test touches AX, open or WhatsApp."""
from __future__ import annotations

import unittest
from unittest import mock

import sender_helpers as ph
from sender_helpers import el
from sender import ax, axnative, sender
from test_sender_flow import Wa, list_only_tree, run, step
from test_sender_ax import BUSY, NOWIN, OK1, FakeNative

LRM = "\u200e"


# ---- (a) the "Open main window" menu item ----

def menu(*tops):
    """tops: (title, [(role, title, enabled), ...]) -> the shape axnative.pick_main_item reads,
    each item carrying its own index as its reference."""
    out, n = [], 0
    for title, items in tops:
        row = []
        for role, t, enabled in items:
            row.append({"ref": n, "role": role, "title": t, "enabled": enabled})
            n += 1
        out.append({"title": title, "items": row})
    return out


AIR_APP_MENU = [("AXMenuItem", "About WhatsApp", True), ("AXMenuItem", "", False),
                ("AXMenuItem", LRM + "Settings", True),
                ("AXMenuItem", LRM + "Check for updates", True),
                ("AXMenuItem", LRM + "Open main window", True),
                ("AXMenuItem", "Hide WhatsApp", True), ("AXMenuItem", "Quit WhatsApp", True)]


class PickMainItemTest(unittest.TestCase):
    def test_the_air_menu_gives_the_one_item(self):
        tops = menu(("Apple", []), ("WhatsApp", AIR_APP_MENU),
                    ("Window", [("AXMenuItem", LRM + "WhatsApp", True)]))
        self.assertEqual(axnative.pick_main_item(tops), 4)

    def test_only_the_app_menu_counts(self):
        tops = menu(("File", [("AXMenuItem", "Open main window", True)]))
        self.assertIsNone(axnative.pick_main_item(tops))

    def test_words_must_be_whole(self):
        for t in ("Open main window…", "Open main windows", "Open", ""):
            with self.subTest(t=t):
                tops = menu(("WhatsApp", [("AXMenuItem", t, True)]))
                self.assertIsNone(axnative.pick_main_item(tops))

    def test_disabled_or_not_a_menu_item_or_two_of_them_is_none(self):
        for items in ([("AXMenuItem", "Open main window", False)],
                      [("AXButton", "Open main window", True)],
                      [("AXMenuItem", "Open main window", True)] * 2):
            with self.subTest(items=items):
                self.assertIsNone(axnative.pick_main_item(menu(("WhatsApp", items))))

    def test_two_app_menus_is_none(self):
        one = [("AXMenuItem", "Open main window", True)]
        self.assertIsNone(axnative.pick_main_item(menu(("WhatsApp", one), ("WhatsApp", one))))

    def test_odd_input_is_none(self):
        for tops in (None, [], [None], [{"title": "WhatsApp", "items": None}],
                     [{"title": "WhatsApp", "items": [None, 3]}]):
            with self.subTest(tops=tops):
                self.assertIsNone(axnative.pick_main_item(tops))


class OpenMainWindowNativeTest(unittest.TestCase):
    def test_presses_the_picked_item_and_nothing_else(self):
        done = []

        class AX:
            def AXUIElementPerformAction(self, el, name):
                done.append((el, name))
                return 0
        tops = menu(("WhatsApp", AIR_APP_MENU))
        with mock.patch.object(axnative, "trusted", return_value=True), \
                mock.patch.object(axnative, "_libs", lambda: (None, AX())), \
                mock.patch.object(axnative, "cfstr", lambda s: s), \
                mock.patch.object(axnative, "App", mock.MagicMock()), \
                mock.patch.object(axnative, "_menu_tops", lambda app, held: tops), \
                mock.patch.object(axnative, "_release", lambda held: None):
            self.assertTrue(axnative.open_main_window(4242))
        self.assertEqual(done, [(4, "AXPress")])

    def test_no_item_presses_nothing(self):
        done = []

        class AX:
            def AXUIElementPerformAction(self, el, name):
                done.append((el, name))
                return 0
        with mock.patch.object(axnative, "trusted", return_value=True), \
                mock.patch.object(axnative, "_libs", lambda: (None, AX())), \
                mock.patch.object(axnative, "App", mock.MagicMock()), \
                mock.patch.object(axnative, "_menu_tops", lambda app, held: []), \
                mock.patch.object(axnative, "_release", lambda held: None):
            self.assertFalse(axnative.open_main_window(4242))
        self.assertEqual(done, [])

    def test_untrusted_is_false(self):
        with mock.patch.object(axnative, "trusted", return_value=False):
            self.assertFalse(axnative.open_main_window(4242))


class MenuNative(FakeNative):
    def __init__(self, snaps, main_ok=True, **kw):
        super().__init__(snaps, **kw)
        self.main_ok = main_ok

    def open_main_window(self, pid):
        self.calls.append(("open_main_window", pid))
        return self.main_ok


class RecoveryMenuFirstTest(unittest.TestCase):
    def snap(self, native):
        waits = []
        return ax.snapshot(native=native, sleep=waits.append), waits

    def test_no_window_presses_open_main_window_first(self):
        n = MenuNative([NOWIN, OK1])
        s, waits = self.snap(n)
        self.assertEqual(s["windows"], 1)
        self.assertEqual(s["recovery"], ["open_main"])
        self.assertEqual(n.calls, ["snapshot", ("open_main_window", 4242), "snapshot"])
        self.assertNotIn("reopen", n.calls)
        self.assertEqual(waits, [3])

    def test_a_failed_press_falls_back_to_the_old_reopen(self):
        n = MenuNative([NOWIN, OK1], main_ok=False)
        s, _ = self.snap(n)
        self.assertEqual(s["recovery"], ["open_main_failed", "reopen"])
        self.assertEqual(n.calls, ["snapshot", ("open_main_window", 4242), "reopen", "snapshot"])

    def test_still_no_window_then_brought_forward_once(self):
        n = MenuNative([NOWIN, NOWIN, OK1])
        s, waits = self.snap(n)
        self.assertEqual(s["recovery"], ["open_main", "reopen_front"])
        self.assertEqual(waits, [3, 5])

    def test_a_busy_app_is_never_asked_through_its_menu(self):
        n = MenuNative([BUSY, OK1])
        s, _ = self.snap(n)
        self.assertEqual(s["recovery"], ["reopen"])
        self.assertNotIn(("open_main_window", 4242), n.calls)

    def test_a_window_cut_off_by_the_cap_is_never_asked_to_open_another(self):
        capped = {"ok": True, "windows": 1, "truncated": True, "frontmost": False,
                  "elements": [{"role": "AXWindow"}] * ax.MAX_ELEMENTS}
        n = MenuNative([capped, OK1])
        s, _ = self.snap(n)
        self.assertEqual(s["recovery"], ["reopen"])
        self.assertNotIn(("open_main_window", 4242), n.calls)

    def test_new_codes_are_known(self):
        for c in ("open_main", "open_main_failed"):
            self.assertIn(c, ax.RECOVERY_CODES)

    def test_a_press_that_raises_is_ax_exception_never_a_send(self):
        class Raising(MenuNative):
            def open_main_window(self, pid):
                raise OSError("boom")
        s, _ = self.snap(Raising([NOWIN, OK1]))
        self.assertEqual((s["ok"], s["error"]), (False, "ax_exception"))


# ---- (b) the community view's "Chats" back button ----

def community_tree(label=LRM + "Chats", pos=(0, 53), size=(34, 38), heading=False, win=(0, 25),
                   twice=False, role="AXButton"):
    """The Air's community view, as measured: window [0, 25] 1440x875, the left pane's header
    with "Chats" at its far left and More at its right, the community's own rows, no chat row
    for the recipient."""
    els = [el("AXWindow", win[0], win[1], 1440, 875, title="WhatsApp", path=[0]),
           el(role, pos[0], pos[1], size[0], size[1], desc=label, path=[0, 0, 1, 0, 0, 0, 0]),
           el("AXButton", 374, 53, 32, 38, desc=LRM + "More", path=[0, 0, 1, 0, 0, 0, 1]),
           el("AXButton", 78, 91, 129, 44, desc="Ski club 2026", path=[0, 0, 1, 0, 0, 1, 0, 0, 0]),
           el("AXButton", 0, 160, 414, 68, desc="House chat 2026", path=[0, 0, 1, 0, 0, 1, 0, 0, 1]),
           el("AXStaticText", 440, 60, 300, 30, value="Other Chat", path=[0, 0, 1, 2, 0]),
           el("AXTextArea", 430, 850, 900, 40, value="", path=[0, 0, 1, 2, 1, 5])]
    if twice:
        els.append(el("AXButton", 2, 55, 30, 30, desc=LRM + "Chats", path=[0, 0, 1, 0, 0, 0, 2]))
    if heading:
        els.append(el("AXHeading", 189, 62, 37, 16, desc=LRM + "Chats", path=[0, 0, 1, 0, 0, 0, 3]))
    return {"ok": True, "frontmost": True, "truncated": False, "windows": 1, "elements": els}


BACK = [0, 0, 1, 0, 0, 0, 0]


class ChatsBackShapeTest(unittest.TestCase):
    def test_the_measured_view_gives_the_button(self):
        self.assertEqual(ax.chats_back(community_tree()), BACK)

    def test_the_chat_list_gives_nothing(self):
        # the chat list's header: an AXHeading "Chats", no button of that name
        self.assertIsNone(ax.chats_back(list_only_tree()))
        self.assertIsNone(ax.chats_back(community_tree(heading=True)))

    def test_only_the_whole_word_far_left_at_the_top(self):
        for kw in ({"label": "Chats list"}, {"label": "Chat"}, {"pos": (200, 53)},
                   {"pos": (0, 300)}, {"size": (120, 38)}, {"role": "AXStaticText"},
                   {"twice": True}):
            with self.subTest(kw=kw):
                self.assertIsNone(ax.chats_back(community_tree(**kw)))

    def test_measured_from_the_window_not_the_screen(self):
        t = community_tree(pos=(500, 528), win=(500, 500))
        self.assertEqual(ax.chats_back(t), BACK)

    def test_odd_snapshots_give_nothing(self):
        for snap in ({}, {"ok": False}, {"ok": True, "elements": None},
                     {"ok": True, "elements": [None, 3]}, dict(community_tree(), blind=True)):
            with self.subTest(snap=snap):
                self.assertIsNone(ax.chats_back(snap))


class PressBackTest(unittest.TestCase):
    def press(self, desc, title=None, identifier=None):
        seen = {}

        class N:
            def whatsapp_pid(self):
                return 4242

            def press_path(self, pid, path, is_label):
                seen["path"] = path
                return "ok" if is_label(desc, title, identifier) else "label_changed"
        return ax.press_back(BACK, native=N()), seen

    def test_exact_label_is_pressed(self):
        self.assertEqual(self.press(LRM + "Chats"), ("ok", {"path": BACK}))
        self.assertEqual(self.press(None, title="Chats")[0], "ok")

    def test_any_other_label_is_refused(self):
        for d in ("Chats list", "More", "", None):
            with self.subTest(d=d):
                self.assertEqual(self.press(d)[0], "label_changed")

    def test_an_exception_is_press_failed(self):
        class N:
            def whatsapp_pid(self):
                raise OSError("x")
        self.assertEqual(ax.press_back(BACK, native=N()), "press_failed")


class CommunityWa(Wa):
    """Wa that starts inside a community: until the back button is pressed the screen is the
    community view (no row for the recipient); after it, the chat list with the row, and the
    ladder's row press opens the chat."""

    def __init__(self, back_code="ok", back_works=True, **kw):
        kw.setdefault("open", False)
        kw.setdefault("url_opens", False)
        super().__init__(**kw)
        self.community, self.back_code, self.back_works = True, back_code, back_works

    def ax_snapshot(self):
        if self.community and not self.open:
            self.calls.append("ax_snapshot")
            return community_tree()
        return super().ax_snapshot()

    def press_back(self, path):
        self.calls.append(("press_back", tuple(path)))
        if self.back_code == "ok" and self.back_works:
            self.community = False
        return self.back_code


def rungs(st):
    return [r["rung"] for r in st["routes"]]


class ChatsBackLadderTest(unittest.TestCase):
    def test_the_back_press_then_the_row_opens_the_chat(self):
        ops = CommunityWa()
        res = run(ops, rcpt=ph.rcpt(url=False))
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
        st = step(res, "open_chat")
        self.assertEqual(rungs(st)[:4], ["already_open", "frontmost", "chats_back", "press"])
        back = st["routes"][2]
        self.assertEqual((back["code"], back["acted"], back["verify"]), ("ok", True, False))
        self.assertEqual(st["chats_back"], "ok")
        self.assertEqual(st["row"], "ok")
        self.assertEqual([c for c in ops.calls if c[0] == "press_back"], [("press_back", tuple(BACK))])

    def test_pressed_at_most_once(self):
        ops = CommunityWa(back_works=False)
        res = run(ops, rcpt=ph.rcpt(url=False))
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "chat_not_open", False))
        self.assertEqual(len([c for c in ops.calls if c[0] == "press_back"]), 1)
        st = step(res, "open_chat")
        self.assertEqual(st["row"], "row_not_found")

    def test_a_refused_press_is_recorded_and_nothing_else_acts_on_it(self):
        ops = CommunityWa(back_code="label_changed")
        res = run(ops, rcpt=ph.rcpt(url=False))
        st = step(res, "open_chat")
        self.assertEqual(st["chats_back"], "label_changed")
        back = [r for r in st["routes"] if r["rung"] == "chats_back"][0]
        self.assertIs(back["acted"], False)
        self.assertEqual(res["code"], "chat_not_open")

    def test_the_chat_list_never_presses_back(self):
        ops = Wa(open=False, url_opens=False, opens_at=("press", 0))
        res = run(ops)
        self.assertEqual(res["state"], "sent", res)
        self.assertNotIn("chats_back", rungs(step(res, "open_chat")))
        self.assertNotIn("chats_back", step(res, "open_chat"))

    def test_the_url_comes_first_for_a_phone_chat(self):
        ops = CommunityWa(url_opens=True)
        res = run(ops)
        self.assertEqual(res["state"], "sent", res)
        self.assertEqual(rungs(step(res, "open_chat")), ["already_open", "url"])
        self.assertNotIn("press_back", [c[0] for c in ops.calls if isinstance(c, tuple)])

    def test_a_budget_skip_presses_nothing_and_does_not_look_again(self):
        class Slow(CommunityWa):
            def make_frontmost(self):
                self.t += sender.OPEN_BUDGET - 2  # the back press cannot fit any more
                return super().make_frontmost()
        ops = Slow()
        res = run(ops, rcpt=ph.rcpt(url=False))
        st = step(res, "open_chat")
        self.assertEqual(st.get("chats_back"), "budget")
        self.assertNotIn("press_back", [c[0] for c in ops.calls if isinstance(c, tuple)])
        self.assertTrue(st["budget_hit"])

    def test_how_names_the_back_press_when_it_acted(self):
        ops = CommunityWa(back_works=False)
        st = step(run(ops, rcpt=ph.rcpt(url=False)), "open_chat")
        self.assertEqual(st["how"], "chats_back")

    def test_the_rung_is_named_in_the_ladder(self):
        self.assertIn("chats_back", sender.LADDER_RUNGS)


if __name__ == "__main__":
    unittest.main()
