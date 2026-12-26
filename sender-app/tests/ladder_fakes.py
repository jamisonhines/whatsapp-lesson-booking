"""An in-memory AX tree standing in for WhatsApp, for the open-chat ladder's native calls
(sender/axnative.py). Element refs are path tuples, "app" is the application element, a
children array is ("kids", path). Every CF and AX call the ladder makes is answered here and
recorded in `acted`; nothing reaches a real application, AX or the event system."""
from __future__ import annotations

import contextlib
from unittest import mock

from sender import axnative

AX_OK = 0
NO_VALUE = -25212
UNSUPPORTED = -25205


def node(role, frame=(0, 0, 0, 0), actions=(), settable=(), lists=(), **labels):
    """One element: role, frame (x, y, w, h) or None, AX action names, settable attribute
    names, list attributes present (AXSelectedChildren, AXSelectedRows, AXRows), labels
    (title, value, desc, help)."""
    return {"role": role, "frame": frame, "actions": list(actions), "settable": set(settable),
            "lists": set(lists), "labels": labels}


class Tree:
    def __init__(self, nodes, app_settable=("AXFrontmost",), frontmost=False, hidden=False,
                 main_window=(0,), focused_window=(0,), errors=None, trusted=True):
        self.nodes = {tuple(k): v for k, v in nodes.items()}
        self.app = {"settable": set(app_settable), "frontmost": frontmost, "hidden": hidden,
                    "AXMainWindow": main_window, "AXFocusedWindow": focused_window}
        self.errors = dict(errors or {})  # (ref, name) -> AX error number
        self.acted, self.trusted = [], trusted
        self.front_on_set = True  # setting AXFrontmost makes the app read back frontmost

    def kids(self, p):
        n = len(p) + 1
        return sorted(k[-1] for k in self.nodes if len(k) == n and k[:-1] == p)

    # -- the CF side --
    def CFGetTypeID(self, ref):
        return 7

    def CFArrayGetTypeID(self):
        return 7

    def CFArrayGetCount(self, ref):
        return len(self.kids(ref[1]))

    def CFArrayGetValueAtIndex(self, ref, i):
        if not 0 <= i < self.CFArrayGetCount(ref):
            raise AssertionError("indexed past the end (aborts the real process)")
        return ref[1] + (self.kids(ref[1])[i],)

    def CFRelease(self, ref):
        pass

    # -- the AX side --
    def AXIsProcessTrusted(self):
        return self.trusted

    def AXUIElementCreateApplication(self, pid):
        return "app"

    def AXUIElementSetMessagingTimeout(self, el, t):
        return 0

    def AXUIElementIsAttributeSettable(self, el, name, out):
        settable = self.app["settable"] if el == "app" else self.nodes[el]["settable"]
        out._obj.value = name in settable
        return 0

    def AXUIElementPerformAction(self, el, name):
        self.acted.append(("perform", el, name))
        return self.errors.get((el, name), AX_OK)

    def AXUIElementSetAttributeValue(self, el, name, val):
        self.acted.append(("set", el, name, val))
        err = self.errors.get((el, name), AX_OK)
        if el == "app" and name == "AXFrontmost" and err == AX_OK and self.front_on_set:
            self.app["frontmost"] = True
        return err

    def CGEventCreateMouseEvent(self, src, kind, point, button):
        if self.errors.get(("event", kind)):
            return None
        return ("ev", kind, point.x, point.y, button)

    def CGEventSetIntegerValueField(self, ev, field, value):
        self.acted.append(("field", ev[1], field, value))

    def CGEventPostToPid(self, pid, ev):
        self.acted.append(("post", pid, ev))

    # -- the Python helpers axnative uses on top --
    def copy_attr(self, el, name):
        if el == "app":
            if name == "AXWindows":
                return AX_OK, ("kids", ())
            if name in ("AXMainWindow", "AXFocusedWindow"):
                w = self.app[name]
                return (AX_OK, tuple(w)) if w is not None and tuple(w) in self.nodes else (NO_VALUE, None)
            return UNSUPPORTED, None
        n = self.nodes.get(el)
        if n is None:
            return -25202, None
        if name == "AXChildren":
            return (AX_OK, ("kids", el)) if self.kids(el) else (NO_VALUE, None)
        if name in n["lists"]:
            return AX_OK, ("list", el, name)
        return UNSUPPORTED, None

    def attr(self, el, name):
        if el == "app":
            return {"AXFrontmost": self.app["frontmost"], "AXHidden": self.app["hidden"]}.get(name)
        n = self.nodes.get(el)
        if n is None:
            return None
        f = n["frame"]
        if name == "AXRole":
            return n["role"]
        if name == "AXPosition":
            return None if f is None else [f[0], f[1]]
        if name == "AXSize":
            return None if f is None else [f[2], f[3]]
        return {"AXTitle": n["labels"].get("title"), "AXValue": n["labels"].get("value"),
                "AXDescription": n["labels"].get("desc"), "AXHelp": n["labels"].get("help"),
                "AXIdentifier": n["labels"].get("identifier")}.get(name)

    def element(self, el, path):
        n = self.nodes[el]
        f = n["frame"]
        return {"path": list(path), "role": n["role"], "title": n["labels"].get("title"),
                "value": n["labels"].get("value"), "desc": n["labels"].get("desc"), "name": None,
                "help": n["labels"].get("help"), "pos": None if f is None else [f[0], f[1]],
                "size": None if f is None else [f[2], f[3]]}

    def action_names(self, el):
        return list(self.nodes[el]["actions"]) if el in self.nodes else []

    @contextlib.contextmanager
    def patched(self):
        with mock.patch.object(axnative, "_libs", lambda: (self, self)), \
                mock.patch.object(axnative, "cfstr", lambda s: s), \
                mock.patch.object(axnative, "copy_attr", self.copy_attr), \
                mock.patch.object(axnative, "attr", self.attr), \
                mock.patch.object(axnative, "_element", self.element), \
                mock.patch.object(axnative, "action_names", self.action_names), \
                mock.patch.object(axnative, "_cf_array", lambda v: ("array", tuple(v))), \
                mock.patch.object(axnative.c_void_p, "in_dll", lambda *a: "true"), \
                mock.patch.object(axnative.time, "sleep", lambda s: None):
            yield self

    def performed(self):
        return [a for a in self.acted if a[0] in ("perform", "set", "post")]


HEADER = "Nika Client"


def is_target(d):
    """The header rule as the ladder hands it down: a label equal to HEADER."""
    return any(d.get(f) == HEADER for f in ("title", "value", "desc", "help"))


def chat_list(row_role="AXCell", cell_actions=("AXPress",), cell_settable=("AXSelected",),
              label_frame=(20, 100, 260, 17), cell_frame=(0, 90, 300, 64), win=(0, 0, 1200, 800),
              list_settable=("AXSelectedChildren",), list_lists=("AXSelectedChildren",),
              other_label="Other Chat"):
    """A window, a split group, a chat list (AXTable) of two cells, the recipient's name label
    inside the first cell. Row path (0, 0, 0, 0, 0): window 0 > group 0 > list 0 > cell 0 >
    label 0."""
    return {
        (0,): node("AXWindow", win, actions=("AXRaise",), title="WhatsApp"),
        (0, 0): node("AXSplitGroup", (0, 0, 1200, 800)),
        (0, 0, 0): node("AXTable", (0, 60, 300, 740), settable=list_settable,
                        lists=list_lists + ("AXRows",)),
        (0, 0, 0, 0): node(row_role, cell_frame, actions=cell_actions, settable=cell_settable),
        (0, 0, 0, 0, 0): node("AXStaticText", label_frame, value=HEADER),
        (0, 0, 0, 1): node("AXCell", (0, 154, 300, 64), actions=("AXPress",),
                           settable=("AXSelected",)),
        (0, 0, 0, 1, 0): node("AXStaticText", (20, 164, 260, 17), value=other_label),
    }


ROW = [0, 0, 0, 0, 0]
