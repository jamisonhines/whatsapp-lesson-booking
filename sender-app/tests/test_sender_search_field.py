"""Reach any chat, Tasks 3 and 3b: the main window's chat-list search box as WhatsApp 26.49
draws it (ax.chat_search_field), its live route (axnative: press, typed keys, cancel; the
measured box is an AXStaticText with subrole AXSearchField whose AXValue is never settable)
and the dry search probe (job probe "search"), which opens the box, types the chat's header
name into it, counts the list's rows, cancels the search and records codes and counts only.
Fake AX only: nothing here touches AX, an event or WhatsApp. Every label is a planted
secret."""
from __future__ import annotations

import json
import unittest
from unittest import mock

import sender_helpers as ph
from ladder_fakes import AX_OK, NO_VALUE, Tree, node
from sender import ax, axnative, sender
from sender_helpers import el
from test_sender_search_shape import GEORGIAN, MESSAGE, PHONE_LABEL, box_tree

FIELD_PATH = [0, 0, 0, 0]
LIST_PATH = [0, 0, 0, 1]
COMPOSE_PATH = [0, 0, 1, 0, 0]
OTHERS = ("Tamar Planted", "Levan Planted", "Ana Planted")
CUSTOM = "Name:" + PHONE_LABEL + "\nTarget:0x600000c1\nSelector:(null)"
SEARCH_DESC = "\u200eSearch"  # WhatsApp wraps its own strings in direction marks
EMOJI = "\U0001f3c2"  # outside the BMP: two UTF-16 units


def rows(labels, top=110):
    """Chat-list rows as measured (an AXButton spanning its list's width, wide and short)."""
    return [el("AXButton", 0, top + 70 * i, 440, 69, desc=lab, path=LIST_PATH + [i])
            for i, lab in enumerate(labels)]


def main_tree(search=None, labels=OTHERS, field=None, top=110):
    """box_tree's window with WhatsApp 26.49's sidebar as measured: the search box is an
    AXStaticText described Search (with the direction mark), its value None while empty; the
    "List of chats" group spans the whole sidebar, so the box lies inside the group's frame
    but outside its subtree, above the first row; the compose box stays on the conversation
    side."""
    t = box_tree()
    els = t["elements"]
    els[3].update(role="AXStaticText", pos=[12, 60], size=[416, 36], value=search,
                  desc=SEARCH_DESC)
    els[3].update(field or {})
    els[4:4] = [el("AXGroup", 0, 24, 440, 800, desc=ax.CHATS_LIST, path=LIST_PATH)]
    els[5:5] = rows(labels, top)
    return t


def compose(t):
    return next(e for e in t["elements"] if e["path"] == COMPOSE_PATH)


class SearchFieldTest(unittest.TestCase):
    def test_the_measured_box_inside_the_list_frame_above_the_first_row_is_found(self):
        self.assertEqual(ax.chat_search_field(main_tree()), (FIELD_PATH, "ok"))

    def test_the_box_holding_the_typed_name_is_still_found(self):
        self.assertEqual(ax.chat_search_field(main_tree(search=ph.HEADER)), (FIELD_PATH, "ok"))

    def test_a_text_field_shaped_box_is_still_found(self):
        for desc in ("Search", "Search or start a new chat"):
            with self.subTest(desc=desc):
                t = main_tree(field={"role": "AXTextField", "value": "", "desc": desc})
                self.assertEqual(ax.chat_search_field(t), (FIELD_PATH, "ok"))

    def test_a_static_text_not_described_search_is_never_taken(self):
        for field in ({"desc": None}, {"desc": None, "value": "Search"},
                      {"desc": "Chats"}, {"desc": "Search chats and messages"}):
            with self.subTest(field=field):
                t = main_tree(field=field)
                self.assertEqual(ax.chat_search_field(t), (None, "search_field_not_found"))

    def test_the_compose_box_is_never_picked(self):
        t = main_tree(field={"desc": None})
        compose(t).update(role="AXTextField", value="", desc="Search")
        self.assertEqual(ax.chat_search_field(t), (None, "search_field_not_found"))
        t = main_tree(field={"desc": None})
        compose(t).update(role="AXStaticText", value=None, desc=SEARCH_DESC)
        self.assertEqual(ax.chat_search_field(t), (None, "search_field_not_found"))
        t = main_tree()
        compose(t).update(role="AXStaticText", value=None, desc=SEARCH_DESC)
        self.assertEqual(ax.chat_search_field(t), (FIELD_PATH, "ok"))

    def test_a_box_at_or_below_the_first_row_or_beside_the_list_is_not_picked(self):
        for frame in ({"pos": [12, 110], "size": [416, 36]},   # level with the first row
                      {"pos": [12, 200], "size": [416, 36]},   # among the rows
                      {"pos": [12, 60], "size": [600, 36]},    # wider than the list
                      {"pos": [-20, 60], "size": [416, 36]}):  # past its left edge
            with self.subTest(frame=frame):
                t = main_tree(field=frame)
                self.assertEqual(ax.chat_search_field(t), (None, "search_field_not_found"))

    def test_with_no_row_the_box_must_sit_in_the_lists_top_band(self):
        t = main_tree(labels=())
        self.assertEqual(ax.chat_search_field(t), (FIELD_PATH, "ok"))
        lo = 24 + ax.SEARCH_TOP_BAND
        t = main_tree(labels=(), field={"pos": [12, lo - 1]})
        self.assertEqual(ax.chat_search_field(t), (FIELD_PATH, "ok"))
        t = main_tree(labels=(), field={"pos": [12, lo]})
        self.assertEqual(ax.chat_search_field(t), (None, "search_field_not_found"))

    def test_a_box_inside_the_lists_subtree_is_not_picked(self):
        t = main_tree(field={"desc": None})
        t["elements"].append(el("AXStaticText", 12, 60, 416, 36, desc=SEARCH_DESC,
                                path=LIST_PATH + [7]))
        self.assertEqual(ax.chat_search_field(t), (None, "search_field_not_found"))

    def test_a_box_inside_a_sheet_is_not_picked(self):
        t = main_tree(field={"desc": None})
        t["elements"] += [el("AXSheet", 0, 24, 440, 300, path=[0, 1]),
                          el("AXStaticText", 12, 60, 416, 36, desc=SEARCH_DESC, path=[0, 1, 0])]
        self.assertEqual(ax.chat_search_field(t), (None, "search_field_not_found"))

    def test_a_box_in_another_window_is_not_picked(self):
        t = main_tree(field={"desc": None})
        t["elements"] += [el("AXWindow", 0, 24, 440, 300, path=[1]),
                          el("AXStaticText", 12, 60, 416, 36, desc=SEARCH_DESC, path=[1, 0])]
        self.assertEqual(ax.chat_search_field(t), (None, "search_field_not_found"))

    def test_two_candidates_are_ambiguous(self):
        t = main_tree()
        t["elements"].append(el("AXStaticText", 12, 30, 416, 30, desc=SEARCH_DESC,
                                path=[0, 0, 0, 2]))
        self.assertEqual(ax.chat_search_field(t), (None, "search_field_ambiguous"))

    def test_no_chat_list_or_a_blind_look_finds_nothing(self):
        t = main_tree()
        t["elements"] = [e for e in t["elements"] if e.get("desc") != ax.CHATS_LIST]
        self.assertEqual(ax.chat_search_field(t), (None, "search_field_not_found"))
        self.assertEqual(ax.chat_search_field({"ok": True, "blind": True, "elements": []}),
                         (None, "search_field_not_found"))


class ListRowsTest(unittest.TestCase):
    """Ruling 6: list_rows (and so header_rows) never counts the search box itself, even
    while it holds the header name."""

    def test_the_box_holding_the_name_outside_the_list_is_no_row(self):
        t = main_tree(search=ph.HEADER)
        self.assertEqual(ax.list_rows(t, LIST_PATH, ph.HEADER, ph.DIGITS), (3, 0))
        t = main_tree(search=ph.HEADER, labels=(ph.HEADER,))
        self.assertEqual(ax.list_rows(t, LIST_PATH, ph.HEADER, ph.DIGITS), (1, 1))

    def test_a_search_box_under_the_list_shaped_as_a_row_is_never_counted(self):
        for role in ("AXStaticText", "AXTextField", "AXSearchField"):
            with self.subTest(role=role):
                t = main_tree(search=ph.HEADER)
                t["elements"].append(el(role, 0, 40, 440, 36, value=ph.HEADER,
                                        desc=SEARCH_DESC, path=LIST_PATH + [5]))
                self.assertEqual(ax.list_rows(t, LIST_PATH, ph.HEADER, ph.DIGITS), (3, 0))


class Wa:
    """The measured search box (WhatsApp 26.49.75) as the live route reads it: role
    AXStaticText, subrole AXSearchField, AXValue None while empty. AXPress focuses it and
    makes it WhatsApp's focused element (press_works False: the Air ignoring presses);
    a typed key lands only while it is focused; AXCancel empties and unfocuses it
    (cancel_works False: the text stays). focus_to_compose_after: after that many keys the
    focus moves to the compose box. drop: a character WhatsApp never takes."""

    def __init__(self, press_works=True, cancel_works=True, focus_to_compose_after=None,
                 drop=None, value=None, focused=False, focus="none"):
        self.role, self.subrole = "AXStaticText", "AXSearchField"
        self.value, self.focused, self.focus = value, focused, focus
        self.press_works, self.cancel_works = press_works, cancel_works
        self.after, self.drop = focus_to_compose_after, drop
        self.log, self.keys, self.mode = [], 0, False  # mode: search mode open

    def live(self):
        return self.role == "AXStaticText" and self.subrole == "AXSearchField"

    def look(self):
        self.log.append("look")
        if not self.live():
            return None
        return {"box_focused": self.focused, "app_search": self.focus == "box",
                "value": self.value}

    def act(self, name):
        if not self.live():
            return "search_field_changed"
        self.log.append(name)
        if name == "AXPress" and self.press_works:
            self.focused, self.focus, self.mode = True, "box", True
        if name == "AXCancel" and self.cancel_works:
            self.value, self.focused, self.focus, self.mode = None, False, "none", False
        return "ok"

    def key(self, ch):
        self.log.append(("key", ch))
        if self.focused and self.focus == "box" and ch != self.drop:
            self.value = (self.value or "") + ch
        self.keys += 1
        if self.after is not None and self.keys == self.after:
            self.focused, self.focus = False, "compose"
        return True


def keys(wa):
    return [x[1] for x in wa.log if isinstance(x, tuple) and x[0] == "key"]


class LiveRouteTest(unittest.TestCase):
    """axnative's search box route over the measured shapes (open_box, type_box, cancel_box)."""

    def nap(self, s):
        pass

    def test_open_presses_and_proves_the_box_focused(self):
        wa = Wa()
        self.assertEqual(axnative.open_box(wa, self.nap), "ok")
        self.assertEqual(wa.log, ["AXPress", "look"])

    def test_a_press_that_changes_nothing_is_ignored(self):
        wa = Wa(press_works=False)
        self.assertEqual(axnative.open_box(wa, self.nap), "search_press_ignored")

    def test_focus_proof_needs_both_reads(self):
        wa = Wa(press_works=False, focused=True, focus="compose")  # AXFocused only
        self.assertEqual(axnative.open_box(wa, self.nap), "search_press_ignored")
        wa = Wa(press_works=False, focused=False, focus="box")  # WhatsApp's focus only
        self.assertEqual(axnative.open_box(wa, self.nap), "search_press_ignored")

    def test_a_box_that_is_no_longer_the_measured_box_is_never_acted_on(self):
        for change in ({"role": "AXTextField"}, {"subrole": None}, {"role": None}):
            with self.subTest(change=change):
                for fn in (lambda w: axnative.open_box(w, self.nap),
                           lambda w: axnative.type_box(w, ph.HEADER, self.nap),
                           lambda w: axnative.cancel_box(w, self.nap)):
                    wa = Wa(focused=True, focus="box", value=ph.HEADER)
                    wa.__dict__.update(change)
                    self.assertEqual(fn(wa), "search_field_changed")
                    self.assertFalse([x for x in wa.log if x != "look"])

    def test_typing_posts_one_key_per_character_each_after_a_fresh_focus_proof(self):
        wa = Wa(focused=True, focus="box")
        text = GEORGIAN + " " + EMOJI
        self.assertEqual(axnative.type_box(wa, text, self.nap), "ok")
        self.assertEqual(keys(wa), list(text))
        self.assertEqual(wa.value, text)
        # a look before every key, and one after the last for the value
        self.assertEqual(wa.log, [x for ch in text for x in ("look", ("key", ch))] + ["look"])

    def test_the_compose_box_focused_when_typing_would_start_gets_no_key(self):
        wa = Wa(focused=False, focus="compose")
        self.assertEqual(axnative.type_box(wa, ph.HEADER, self.nap), "search_focus_lost")
        self.assertEqual(keys(wa), [])

    def test_focus_moving_to_the_compose_box_between_keys_stops_the_keys(self):
        wa = Wa(focused=True, focus="box", focus_to_compose_after=2)
        self.assertEqual(axnative.type_box(wa, ph.HEADER, self.nap), "search_focus_lost")
        self.assertEqual(keys(wa), list(ph.HEADER[:2]))

    def test_a_box_that_does_not_hold_exactly_the_typed_text_is_a_mismatch(self):
        wa = Wa(focused=True, focus="box", drop="k")
        self.assertEqual(axnative.type_box(wa, ph.HEADER, self.nap), "search_text_mismatch")
        wa = Wa(focused=True, focus="box", value="x")  # a leftover before the first key
        self.assertEqual(axnative.type_box(wa, ph.HEADER, self.nap), "search_text_mismatch")

    def test_text_that_cannot_be_typed_gets_no_key(self):
        for text in ("", "Nika\nClient", "Nika\tClient", "\ud83c"):
            with self.subTest(text=text):
                wa = Wa(focused=True, focus="box")
                self.assertEqual(axnative.type_box(wa, text, self.nap), "search_text_untypeable")
                self.assertEqual(wa.log, [])

    def test_a_key_that_cannot_be_posted_stops(self):
        wa = Wa(focused=True, focus="box")
        wa.key = lambda ch: wa.log.append(("key", ch)) or False
        self.assertEqual(axnative.type_box(wa, ph.HEADER, self.nap), "search_keys_failed")
        self.assertEqual(keys(wa), [ph.HEADER[0]])

    def test_cancel_empties_and_unfocuses(self):
        wa = Wa(focused=True, focus="box", value=ph.HEADER)
        self.assertEqual(axnative.cancel_box(wa, self.nap), "ok")
        self.assertEqual(wa.log, ["AXCancel", "look"])

    def test_cancel_that_leaves_the_text_is_not_cleared(self):
        wa = Wa(focused=True, focus="box", value=ph.HEADER, cancel_works=False)
        self.assertEqual(axnative.cancel_box(wa, self.nap), "search_not_cleared")

    def test_cleared_means_no_value_or_exactly_empty_and_unfocused(self):
        self.assertTrue(axnative.box_clear({"value": None, "box_focused": False}))
        self.assertTrue(axnative.box_clear({"value": "", "box_focused": False}))
        for st in ({"value": " ", "box_focused": False}, {"value": "\u00a0", "box_focused": False},
                   {"value": None, "box_focused": True},
                   {"value": axnative.UNREAD, "box_focused": False}):
            with self.subTest(st=st):
                self.assertFalse(axnative.box_clear(st))

    def test_a_box_that_reads_clear_still_gets_axcancel(self):
        wa = Wa()
        self.assertEqual(axnative.cancel_box(wa, self.nap), "ok")
        self.assertEqual(wa.log, ["AXCancel", "look"])

    def test_focus_lost_before_the_first_key_still_leaves_search_mode(self):
        # review Important 2: the press opens search mode, the focus moves to the compose box
        # before the first key; the box then reads empty and unfocused, and only AXCancel
        # leaves search mode
        wa = Wa()
        self.assertEqual(axnative.open_box(wa, self.nap), "ok")
        wa.focused, wa.focus = False, "compose"
        self.assertEqual(axnative.type_box(wa, ph.HEADER, self.nap), "search_focus_lost")
        self.assertEqual(keys(wa), [])
        self.assertTrue(axnative.box_clear(wa.look()) and wa.mode)
        self.assertEqual(axnative.cancel_box(wa, self.nap), "ok")
        self.assertIn("AXCancel", wa.log)
        self.assertFalse(wa.mode)


class SearchTree(Tree):
    """ladder_fakes.Tree with the reads the live search box route makes: AXSubrole and
    AXFocused on elements, WhatsApp's AXFocusedUIElement, the box's AXValue (none while
    empty), and the keyboard events. AXPress on the box focuses it; a key posted while it is
    focused lands in it."""

    def __init__(self, box_role="AXStaticText", box_subrole="AXSearchField", press_works=True,
                 **kw):
        nodes = {
            (0,): node("AXWindow", (0, 0, 1200, 800)),
            (0, 0): node("AXGroup", (0, 0, 440, 800)),
            (0, 0, 0): node(box_role, (12, 60, 416, 36), desc=SEARCH_DESC),
            (0, 0, 1): node("AXTextArea", (460, 720, 700, 40), desc="compose"),
        }
        super().__init__(nodes, **kw)
        self.box, self.compose = (0, 0, 0), (0, 0, 1)
        self.subrole = {self.box: box_subrole}
        self.value, self.focus, self.press_works = None, None, press_works
        self.events, self.posted = {}, []

    def attr(self, el, name):
        if name == "AXSubrole":
            return self.subrole.get(el)
        if name == "AXFocused":
            return el == self.focus
        return super().attr(el, name)

    def copy_attr(self, el, name):
        if el == "app" and name == "AXFocusedUIElement":
            return (AX_OK, ("ref", self.focus)) if self.focus else (NO_VALUE, None)
        if el == self.box and name == "AXValue":
            return (AX_OK, ("str", self.value)) if self.value else (NO_VALUE, None)
        return super().copy_attr(el, name)

    def to_py(self, ref):
        return ref[1] if isinstance(ref, tuple) and ref[0] == "str" else None

    def ref_attr(self, ref, name):
        return self.attr(ref[1], name) if isinstance(ref, tuple) and ref[0] == "ref" else None

    def AXUIElementPerformAction(self, el, name):
        code = super().AXUIElementPerformAction(el, name)
        if el == self.box and name == "AXPress" and self.press_works:
            self.focus = self.box
        if el == self.box and name == "AXCancel":
            self.value, self.focus = None, None
        return code

    def CGEventCreateKeyboardEvent(self, src, code, down):
        ev = ("key", len(self.events), code, down)
        self.events[ev] = {}
        return ev

    def CGEventKeyboardSetUnicodeString(self, ev, n, buf):
        self.events[ev]["text"] = bytes(buf)[:2 * n].decode("utf-16-le")
        self.events[ev]["units"] = n

    def CGEventSetFlags(self, ev, flags):
        self.events[ev]["flags"] = flags

    def CGEventPostToPid(self, pid, ev):
        self.posted.append((pid, ev[2], ev[3], dict(self.events[ev])))
        if ev[3] and self.focus == self.box:
            self.value = (self.value or "") + self.events[ev]["text"]

    def CGEventPost(self, *a):
        raise AssertionError("a system-wide post")

    def patched_search(self):
        stack = self.patched()
        attr = self.attr

        def any_attr(el, name):
            if isinstance(el, tuple) and el and el[0] == "ref":
                return self.ref_attr(el, name)
            return attr(el, name)
        return stack, mock.patch.object(axnative, "attr", any_attr), \
            mock.patch.object(axnative, "to_py", self.to_py)


class NativeSearchTest(unittest.TestCase):
    """axnative.open_search / type_search / cancel_search on an in-memory WhatsApp tree: the
    live checks re-read the element at the path, keys go to WhatsApp's pid only."""

    def go(self, tree, fn):
        a, b, c = tree.patched_search()
        with a, b, c:
            return fn()

    def test_open_type_cancel_on_the_measured_box(self):
        t = SearchTree()
        self.assertEqual(self.go(t, lambda: axnative.open_search(77, [0, 0, 0])), "ok")
        self.assertEqual(self.go(t, lambda: axnative.type_search(77, [0, 0, 0], "Ni" + EMOJI)),
                         "ok")
        self.assertEqual(t.value, "Ni" + EMOJI)
        self.assertEqual({p[0] for p in t.posted}, {77})
        self.assertEqual([(p[1], p[2], p[3]["text"], p[3]["units"], p[3]["flags"])
                          for p in t.posted],
                         [(0, True, "N", 1, 0), (0, False, "N", 1, 0),
                          (0, True, "i", 1, 0), (0, False, "i", 1, 0),
                          (0, True, EMOJI, 2, 0), (0, False, EMOJI, 2, 0)])
        self.assertEqual(self.go(t, lambda: axnative.cancel_search(77, [0, 0, 0])), "ok")
        self.assertEqual((t.value, t.focus), (None, None))
        self.assertEqual([a[1:] for a in t.performed() if a[0] == "perform"],
                         [((0, 0, 0), "AXPress"), ((0, 0, 0), "AXCancel")])

    def test_a_box_of_another_role_or_subrole_or_a_gone_path_is_changed(self):
        for kw in ({"box_role": "AXTextField"}, {"box_subrole": None}):
            with self.subTest(kw=kw):
                t = SearchTree(**kw)
                self.assertEqual(self.go(t, lambda: axnative.open_search(77, [0, 0, 0])),
                                 "search_field_changed")
                self.assertEqual(t.performed(), [])
        t = SearchTree()
        self.assertEqual(self.go(t, lambda: axnative.open_search(77, [0, 0, 5])),
                         "search_field_changed")
        self.assertEqual(t.performed(), [])

    def test_cancel_on_a_box_that_reads_clear_still_sends_axcancel(self):
        t = SearchTree()
        self.assertEqual(self.go(t, lambda: axnative.cancel_search(77, [0, 0, 0])), "ok")
        self.assertEqual([a[1:] for a in t.performed() if a[0] == "perform"],
                         [((0, 0, 0), "AXCancel")])

    def test_a_press_ignored_types_nothing(self):
        t = SearchTree(press_works=False)
        self.assertEqual(self.go(t, lambda: axnative.open_search(77, [0, 0, 0])),
                         "search_press_ignored")
        self.assertEqual(self.go(t, lambda: axnative.type_search(77, [0, 0, 0], "Ni")),
                         "search_focus_lost")
        self.assertEqual(t.posted, [])

    def test_the_compose_box_focused_gets_no_key(self):
        t = SearchTree()
        t.focus = t.compose
        self.assertEqual(self.go(t, lambda: axnative.type_search(77, [0, 0, 0], "Ni")),
                         "search_focus_lost")
        self.assertEqual(t.posted, [])

    def test_no_grant_does_nothing(self):
        t = SearchTree(trusted=False)
        for fn in (lambda: axnative.open_search(77, [0, 0, 0]),
                   lambda: axnative.type_search(77, [0, 0, 0], "Ni"),
                   lambda: axnative.cancel_search(77, [0, 0, 0])):
            self.assertEqual(self.go(t, fn), "no_accessibility")
        self.assertEqual((t.performed(), t.posted), ([], []))


class AxSearchTest(unittest.TestCase):
    """ax.open_search / type_search / cancel_search: WhatsApp's pid, codes reduced."""

    class Native:
        def __init__(self, pid=7, code="ok"):
            self.pid, self.code, self.calls = pid, code, []

        def whatsapp_pid(self):
            return self.pid

        def open_search(self, pid, path):
            self.calls.append(("open", pid, path))
            return self.code

        def type_search(self, pid, path, text):
            self.calls.append(("type", pid, path, text))
            return self.code

        def cancel_search(self, pid, path):
            self.calls.append(("cancel", pid, path))
            return self.code

    def test_codes_pass_through_and_anything_else_is_search_failed(self):
        n = self.Native()
        self.assertEqual(ax.open_search(FIELD_PATH, native=n), "ok")
        self.assertEqual(ax.type_search(FIELD_PATH, "x", native=n), "ok")
        self.assertEqual(ax.cancel_search(FIELD_PATH, native=n), "ok")
        self.assertEqual(n.calls, [("open", 7, FIELD_PATH), ("type", 7, FIELD_PATH, "x"),
                                   ("cancel", 7, FIELD_PATH)])
        for code in ("no_accessibility", "path_gone", "weird"):
            n = self.Native(code=code)
            self.assertEqual(ax.open_search(FIELD_PATH, native=n), "search_failed")
            self.assertEqual(ax.type_search(FIELD_PATH, "x", native=n), "search_failed")
            self.assertEqual(ax.cancel_search(FIELD_PATH, native=n), "search_failed")
        n = self.Native(pid=None)
        self.assertEqual(ax.open_search(FIELD_PATH, native=n), "search_failed")
        self.assertEqual(n.calls, [])

    def test_realops_uses_the_new_route_only(self):
        ops = sender.RealOps()
        for gone in ("set_search", "wake_search", "value_settable"):
            self.assertFalse(hasattr(ops, gone), gone)
        self.assertFalse(hasattr(ax, "value_settable"))
        with mock.patch.object(ax, "open_search", lambda p: ("o", p)), \
                mock.patch.object(ax, "type_search", lambda p, t: ("t", p, t)), \
                mock.patch.object(ax, "cancel_search", lambda p: ("c", p)):
            self.assertEqual(ops.open_search(FIELD_PATH), ("o", FIELD_PATH))
            self.assertEqual(ops.type_search(FIELD_PATH, "x"), ("t", FIELD_PATH, "x"))
            self.assertEqual(ops.cancel_search(FIELD_PATH), ("c", FIELD_PATH))


RESULTS_PATH = [0, 0, 0, 2]


def search_mode(t, layout, holds):
    """The live file's search mode on t (WhatsApp 26.49, 2026-12-29): the results list replaces
    the chat list at a new path. layout "results": the results group is not described "List of
    chats"; "desc_goes": it is, but the box loses its description while it holds text; "both":
    the chat list stays and a second group described "List of chats" holds the results."""
    els = t["elements"]
    lst = next(e for e in els if e["path"] == LIST_PATH)
    if layout == "both":
        els.append(dict(lst, path=list(RESULTS_PATH)))
        return t
    for e in els:
        if e["path"][:len(LIST_PATH)] == LIST_PATH:
            e["path"] = RESULTS_PATH + e["path"][len(LIST_PATH):]
    if layout == "results":
        lst["desc"] = "Search results"
    if layout == "desc_goes" and holds:
        next(e for e in els if e["path"] == FIELD_PATH)["desc"] = None
    return t


class SearchWa(ph.FakeOps):
    """WhatsApp's main window with its chat-list search box, as the sender's ops see it.
    `search` is what the box holds (None: empty): empty, the list shows OTHERS; holding the
    header name, the list shows the one chat carrying it. `mode`: search mode is open (a press
    took; only a cancel that took leaves it). press_ignored: open answers search_press_ignored;
    focus_lost: type answers search_focus_lost after two keys landed; focus_early: type answers
    search_focus_lost with no key landed; mangle: the box ends up holding something else;
    cancel_holds: cancel answers search_not_cleared and the text stays; moved: once the box
    holds text, it is one index further on and a draft-holding text field sits at its old
    path; layout: how search mode is drawn (search_mode). The cancel's live check refuses a
    path where the box is not (search_field_changed)."""

    def __init__(self, press_ignored=False, focus_lost=False, focus_early=False, mangle=False,
                 cancel_holds=False, moved=False, front=False, layout=None, **kw):
        super().__init__(**kw)
        self.search, self.focused, self.mode = None, False, False
        self.press_ignored, self.focus_lost, self.mangle = press_ignored, focus_lost, mangle
        self.focus_early, self.layout = focus_early, layout
        self.cancel_holds, self.moved, self.front_now = cancel_holds, moved, front

    def box_path(self):
        return [0, 0, 0, 2] if self.moved and self.search else FIELD_PATH

    def ax_snapshot(self):
        self.calls.append("ax_snapshot")
        labels = (ph.HEADER,) if self.search == ph.HEADER else OTHERS
        t = main_tree(search=self.search, labels=labels)
        t["frontmost"] = self.front_now
        if self.moved and self.search:
            f = next(e for e in t["elements"] if e["path"] == FIELD_PATH)
            f["path"] = [0, 0, 0, 2]
            t["elements"].append(el("AXTextField", 12, 60, 416, 36, value=MESSAGE,
                                    path=list(FIELD_PATH)))
        if self.layout and self.mode:
            search_mode(t, self.layout, bool(self.search))
        return t

    def raw_actions(self, path):
        self.calls.append(("raw_actions", tuple(path)))
        return ["AXPress", "AXCancel", CUSTOM, "AXShowMenu"]

    def open_search(self, path):
        self.calls.append(("open_search", tuple(path)))
        if self.press_ignored:
            return "search_press_ignored"
        self.focused, self.mode = True, True
        return "ok"

    def type_search(self, path, text):
        self.calls.append(("type_search", tuple(path), text))
        if self.focus_early:
            self.focused = False
            return "search_focus_lost"
        if self.focus_lost or not self.focused:
            self.search = text[:2]
            return "search_focus_lost"
        self.search = text + "x" if self.mangle else text
        return "search_text_mismatch" if self.mangle else "ok"

    def cancel_search(self, path):
        self.calls.append(("cancel_search", tuple(path)))
        if list(path) != self.box_path():
            return "search_field_changed"
        if self.cancel_holds:
            return "search_not_cleared"
        self.search, self.focused, self.mode = None, False, False
        return "ok"


def probe_job(**over):
    return dict(ph.job(), dry=True, probe="search", test=frozenset(), **over)


ACTS = ("open_search", "type_search", "cancel_search", "set_text", "wake", "press_button",
        "row_act", "select_child", "click_row", "set_search", "wake_search")


def acted(ops):
    return [c for c in ops.calls if isinstance(c, tuple) and c[0] in ACTS]


class SearchProbeTest(unittest.TestCase):
    def run_probe(self, ops, job=None):
        return sender.run_send(job or probe_job(), ph.rcpt(), ops)

    def test_a_dry_probe_opens_types_the_header_name_counts_and_cancels(self):
        ops = SearchWa()
        r = self.run_probe(ops)
        self.assertEqual((r["state"], r["code"], r["pressed"]), ("dry", "probe_done", False))
        p = r["probe"]
        self.assertEqual(set(p), {"field", "frontmost", "chain", "actions", "rows_before",
                                  "rows_after", "header_rows", "open", "type", "typed",
                                  "value_matches", "cancel", "cleared"})
        self.assertEqual(p["field"], "ok")
        self.assertIs(p["frontmost"], True)
        self.assertEqual(p["chain"], ["AXStaticText", "AXGroup", "AXSplitGroup", "AXWindow"])
        self.assertEqual(p["actions"], ["AXPress", "AXCancel", "other", "AXShowMenu"])
        self.assertEqual((p["rows_before"], p["rows_after"], p["header_rows"]), (3, 1, 1))
        self.assertEqual((p["open"], p["type"], p["typed"], p["value_matches"]),
                         ("ok", "ok", True, True))
        self.assertEqual((p["cancel"], p["cleared"]), ("ok", True))
        self.assertEqual(acted(ops), [("open_search", tuple(FIELD_PATH)),
                                      ("type_search", tuple(FIELD_PATH), ph.HEADER),
                                      ("cancel_search", tuple(FIELD_PATH))])
        self.assertIsNone(ops.search)
        self.assertEqual(r["steps"][-1], {"step": "probe", "ok": True, "code": "ok"})

    def test_whatsapp_is_made_frontmost_before_anything_is_acted_on(self):
        ops = SearchWa()
        self.run_probe(ops)
        i = ops.calls.index("make_frontmost")
        self.assertLess(i, ops.calls.index(("open_search", tuple(FIELD_PATH))))
        self.assertEqual(ops.calls[i + 1], "ax_snapshot")  # a fresh look after the raise
        ops = SearchWa(front=True)
        r = self.run_probe(ops)
        self.assertNotIn("make_frontmost", ops.calls)
        self.assertIs(r["probe"]["frontmost"], True)

    def test_only_the_search_box_is_acted_on(self):
        ops = SearchWa()
        self.run_probe(ops)
        self.assertTrue(acted(ops))
        self.assertEqual({c[1] for c in acted(ops)}, {tuple(FIELD_PATH)})
        self.assertEqual({c[0] for c in acted(ops)},
                         {"open_search", "type_search", "cancel_search"})
        self.assertNotIn("open_url", ops.calls)

    def test_a_press_ignored_types_nothing_and_still_ends_clear(self):
        ops = SearchWa(press_ignored=True)
        r = self.run_probe(ops)
        p = r["probe"]
        self.assertEqual((r["code"], p["open"], p["type"], p["typed"], p["value_matches"]),
                         ("probe_done", "search_press_ignored", "skipped", False, False))
        self.assertFalse([c for c in ops.calls if isinstance(c, tuple)
                          and c[0] == "type_search"])
        self.assertEqual((p["rows_before"], p["rows_after"], p["header_rows"]), (3, 3, 0))
        self.assertIs(p["cleared"], True)

    def test_focus_lost_while_typing_is_recorded_and_cancelled(self):
        ops = SearchWa(focus_lost=True)
        r = self.run_probe(ops)
        p = r["probe"]
        self.assertEqual((p["type"], p["typed"], p["value_matches"]),
                         ("search_focus_lost", False, False))
        self.assertEqual((r["code"], p["cleared"]), ("probe_done", True))
        self.assertIn(("cancel_search", tuple(FIELD_PATH)), ops.calls)

    def test_a_box_that_does_not_hold_the_typed_text_is_cancelled(self):
        ops = SearchWa(mangle=True)
        r = self.run_probe(ops)
        p = r["probe"]
        self.assertEqual((p["type"], p["typed"], p["value_matches"]),
                         ("search_text_mismatch", True, False))
        self.assertEqual((r["code"], p["cleared"]), ("probe_done", True))
        self.assertIsNone(ops.search)

    def test_a_cancel_that_leaves_the_text_is_probe_left_open(self):
        ops = SearchWa(cancel_holds=True)
        r = self.run_probe(ops)
        self.assertEqual((r["state"], r["code"]), ("dry", "probe_left_open"))
        self.assertEqual((r["probe"]["cancel"], r["probe"]["cleared"]),
                         ("search_not_cleared", False))
        self.assertEqual(r["steps"][-1], {"step": "probe", "ok": False, "code": "probe_left_open"})
        cancels = [c for c in ops.calls if c == ("cancel_search", tuple(FIELD_PATH))]
        self.assertEqual(len(cancels), sender.SEARCH_CLEAR_TRIES)

    def test_a_cancel_that_says_ok_while_the_look_shows_text_is_not_cleared(self):
        ops = SearchWa()
        ops.cancel_search = lambda path: ops.calls.append(("cancel_search", tuple(path))) or "ok"
        r = self.run_probe(ops)
        self.assertEqual((r["code"], r["probe"]["cancel"], r["probe"]["cleared"]),
                         ("probe_left_open", "search_not_cleared", False))

    def test_a_box_that_moved_between_the_looks_is_cancelled_where_the_look_finds_it(self):
        ops = SearchWa(moved=True)
        r = self.run_probe(ops)
        self.assertEqual((r["state"], r["code"]), ("dry", "probe_done"))
        self.assertEqual((r["probe"]["cancel"], r["probe"]["cleared"]), ("ok", True))
        # never at the old path, where a draft-holding text field now sits
        self.assertEqual([c for c in ops.calls if isinstance(c, tuple)
                          and c[0] == "cancel_search"], [("cancel_search", (0, 0, 0, 2))])

    def test_search_mode_as_measured_is_still_cancelled_and_proven(self):
        # review Important 1: the results list replaces the chat list at a new path; the look
        # in search mode cannot place the box, the cancel still goes and is proven
        for layout in ("results", "desc_goes", "both"):
            with self.subTest(layout=layout):
                ops = SearchWa(layout=layout)
                ops.mode, ops.search = True, ph.HEADER  # the look the clear starts from
                self.assertEqual(ax.chat_search_field(ops.ax_snapshot(), ph.HEADER),
                                 (None, "search_field_not_found"))
                ops = SearchWa(layout=layout)
                r = self.run_probe(ops)
                self.assertEqual((r["state"], r["code"]), ("dry", "probe_done"))
                self.assertEqual((r["probe"]["cancel"], r["probe"]["cleared"]), ("ok", True))
                self.assertEqual([c for c in ops.calls if isinstance(c, tuple)
                                  and c[0] == "cancel_search"],
                                 [("cancel_search", tuple(FIELD_PATH))])
                self.assertEqual((ops.search, ops.mode), (None, False))

    def test_focus_lost_before_the_first_key_still_cancels_search_mode(self):
        # review Important 2: the box reads empty, but search mode is open
        ops = SearchWa(focus_early=True, layout="results")
        r = self.run_probe(ops)
        p = r["probe"]
        self.assertEqual((p["open"], p["type"], p["typed"]), ("ok", "search_focus_lost", False))
        self.assertIn(("cancel_search", tuple(FIELD_PATH)), ops.calls)
        self.assertEqual((r["code"], p["cleared"], ops.mode), ("probe_done", True, False))

    def test_a_look_that_cannot_place_the_box_after_the_cancel_leaves_its_own_proof(self):
        ops = SearchWa(layout="results")
        cancel = ops.cancel_search

        def cancel_keeps_mode(path):
            code = cancel(path)
            ops.mode = True  # the results list still drawn: the look places no box
            return code
        ops.cancel_search = cancel_keeps_mode
        r = self.run_probe(ops)
        self.assertEqual((r["code"], r["probe"]["cancel"], r["probe"]["cleared"]),
                         ("probe_done", "ok", True))

    def test_untypeable_text_never_records_typed(self):
        ops = SearchWa()
        ops.type_search = lambda path, text: "search_text_untypeable"
        p = self.run_probe(ops)["probe"]
        self.assertEqual((p["type"], p["typed"], p["value_matches"]),
                         ("search_text_untypeable", False, False))

    def test_a_box_no_longer_the_search_box_on_the_live_read_is_left_open(self):
        ops = SearchWa()
        ops.cancel_search = lambda path: ops.calls.append(("cancel_search", tuple(path))) \
            or "search_field_changed"
        r = self.run_probe(ops)
        self.assertEqual((r["code"], r["probe"]["cancel"]),
                         ("probe_left_open", "search_field_changed"))
        self.assertEqual(len([c for c in ops.calls if isinstance(c, tuple)
                              and c[0] == "cancel_search"]), 1)

    def test_no_box_acts_on_nothing_and_ends_probe_done(self):
        ops = SearchWa()
        ops.ax_snapshot = lambda: main_tree(field={"desc": None})
        r = self.run_probe(ops)
        self.assertEqual((r["state"], r["code"]), ("dry", "probe_done"))
        self.assertEqual(r["probe"]["field"], "search_field_not_found")
        self.assertIs(r["probe"]["cleared"], True)
        self.assertEqual(acted(ops), [])

    def test_the_result_holds_no_name_number_or_label(self):
        for kw in ({}, {"mangle": True}, {"cancel_holds": True}):
            r = self.run_probe(SearchWa(**kw))
            blob = json.dumps(r, ensure_ascii=False)
            for secret in (ph.HEADER, ph.DIGITS, PHONE_LABEL, GEORGIAN, MESSAGE, "Search",
                           "Planted", "999", "Target"):
                self.assertNotIn(secret, blob)

    def test_an_exception_after_the_open_still_cancels(self):
        ops = SearchWa()

        def boom(path, text):
            raise RuntimeError("type")
        ops.type_search = boom
        with self.assertRaises(RuntimeError):
            self.run_probe(ops)
        self.assertEqual(ops.calls[-2:], [("cancel_search", tuple(FIELD_PATH)), "ax_snapshot"])

    def test_a_cancel_that_raises_is_recorded_and_never_masks_the_first_error(self):
        def cancel(path):
            raise ValueError("cancel")

        def type_boom(path, text):
            raise RuntimeError("type")
        ops = SearchWa()
        ops.cancel_search, ops.type_search = cancel, type_boom
        with self.assertRaises(RuntimeError):  # the first error, not the cancel's
            self.run_probe(ops)
        ops = SearchWa()
        ops.cancel_search = cancel
        r = self.run_probe(ops)
        self.assertEqual(ops.search, ph.HEADER)  # never cancelled: left open, said so
        self.assertEqual((r["state"], r["code"]), ("dry", "probe_left_open"))
        self.assertEqual((r["probe"]["cancel"], r["probe"]["cleared"]), ("search_failed", False))
        self.assertEqual(r["steps"][-1], {"step": "probe", "ok": False, "code": "probe_left_open"})

    def test_the_step_is_recorded_when_the_probe_raises(self):
        ops = SearchWa()

        def boom(path, text):
            raise RuntimeError("type")
        ops.type_search = boom
        run = sender.Run("41")
        with self.assertRaises(RuntimeError):
            sender._search_probe(run, ops, ph.HEADER, ph.DIGITS)
        self.assertEqual(run.result["steps"][-1], {"step": "probe", "ok": True, "code": "ok"})
        self.assertIs(run.result["probe"]["cleared"], True)

    def test_unknown_codes_from_ops_are_search_failed(self):
        ops = SearchWa()
        ops.open_search = lambda path: ops.calls.append(("open_search", tuple(path))) or "huh"
        r = self.run_probe(ops)
        self.assertEqual((r["probe"]["open"], r["probe"]["type"]), ("search_failed", "skipped"))

    def test_only_a_dry_search_probe_job_runs_the_probe(self):
        ops = SearchWa()
        r = self.run_probe(ops, dict(ph.job(), probe="search", test=frozenset()))
        self.assertNotIn("probe", r)
        # no probe ran: the box never got the probe's text (the header name); a phone chat's
        # search rung (Task 4) types its number and clears it again
        self.assertNotIn(("type_search", tuple(FIELD_PATH), ph.HEADER), acted(ops))
        self.assertTrue(all(s["ok"] for s in r["steps"] if s["step"] == "search_cleared"))
        self.assertIsNone(ops.search)

    def test_search_empty_needs_no_value_or_exactly_empty(self):
        self.assertTrue(sender._search_empty(main_tree(search=None), FIELD_PATH))
        self.assertTrue(sender._search_empty(main_tree(search=""), FIELD_PATH))
        self.assertFalse(sender._search_empty(main_tree(search=" "), FIELD_PATH))
        self.assertFalse(sender._search_empty(main_tree(search="\u00a0"), FIELD_PATH))
        self.assertFalse(sender._search_empty(main_tree(search=ph.HEADER), FIELD_PATH))
        self.assertFalse(sender._search_empty({"ok": True, "blind": True, "elements": []},
                                              FIELD_PATH))

    def test_search_write_needs_the_latest_look_to_show_the_box_at_the_path(self):
        ops = SearchWa()
        t = main_tree()
        self.assertEqual(sender._search_write(ops, [0, 0, 0, 2], ph.HEADER, t),
                         ("search_field_moved", None))
        self.assertEqual(acted(ops), [])
        self.assertEqual(sender._search_write(ops, FIELD_PATH, ph.HEADER, t), ("ok", "ok"))
        ops = SearchWa(press_ignored=True)
        self.assertEqual(sender._search_write(ops, FIELD_PATH, ph.HEADER, t),
                         ("search_press_ignored", None))


if __name__ == "__main__":
    unittest.main()
