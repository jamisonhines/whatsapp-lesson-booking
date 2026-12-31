"""Accessibility calls made from this process (ctypes), replacing System Events and osascript.

Promoted whole from the probe's axnative.py, less the Return key (post_return) and
AXFrontmost (set_frontmost): the link-prefill and Enter paths are thrown away.

Why in process: the sender runs inside "Lessons Sender.app", the one identity granted Accessibility.
Calling AX directly keeps every check on that identity, needs no Automation consent (no Apple
events at all), and returns the real AX error number instead of a catch-all. The old JXA walker
turned every thrown error, including "not allowed assistive access", into `no_windows`.

Output keeps the shape the pure checks in ax.py read: {ok, frontmost, truncated, windows,
elements: [{path, role, title, value, desc, name, help, pos, size}]} or {ok: False, error}.
Nothing here writes labels anywhere; the caller reduces them to booleans.
"""
from __future__ import annotations

import ctypes
import ctypes.util
import math
import os
import signal
import subprocess
import time
import unicodedata
from ctypes import POINTER, byref, c_bool, c_double, c_int32, c_long, c_uint16, c_uint32, c_void_p

from . import common

BUNDLE_ID = "net.whatsapp.WhatsApp"
MAX_DEPTH = 40
KEY_SPACE = 49
KEY_DELETE = 51
KEY_CHARS = {KEY_SPACE: " "}
UTF8 = 0x08000100

# AXError values (HIServices AXError.h).
AX_OK = 0
AX_ERRORS = {
    -25211: "no_accessibility",      # kAXErrorAPIDisabled: this process is not trusted
    -25204: "ax_cannot_complete",    # kAXErrorCannotComplete: app busy, napping or no reply
    -25202: "no_process",            # kAXErrorInvalidUIElement
    -25205: "ax_unsupported",        # kAXErrorAttributeUnsupported
    -25212: "ax_no_value",           # kAXErrorNoValue
}
RETRYABLE = ("ax_cannot_complete",)

_lib = {}
_cg_lib = {}


class CGPoint(ctypes.Structure):
    _fields_ = [("x", c_double), ("y", c_double)]


def _libs():
    """Load CoreFoundation and ApplicationServices once and declare the calls used."""
    if _lib:
        return _lib["cf"], _lib["ax"]
    cf = ctypes.CDLL(ctypes.util.find_library("CoreFoundation"))
    ax = ctypes.CDLL(ctypes.util.find_library("ApplicationServices"))
    cf.CFStringCreateWithCString.restype = c_void_p
    cf.CFStringCreateWithCString.argtypes = [c_void_p, ctypes.c_char_p, c_uint32]
    cf.CFStringGetLength.restype = c_long
    cf.CFStringGetLength.argtypes = [c_void_p]
    cf.CFStringGetMaximumSizeForEncoding.restype = c_long
    cf.CFStringGetMaximumSizeForEncoding.argtypes = [c_long, c_uint32]
    cf.CFStringGetCString.restype = c_bool
    cf.CFStringGetCString.argtypes = [c_void_p, ctypes.c_char_p, c_long, c_uint32]
    for f in ("CFStringGetTypeID", "CFArrayGetTypeID", "CFBooleanGetTypeID",
              "CFNumberGetTypeID", "CFAttributedStringGetTypeID"):
        getattr(cf, f).restype = c_long
        getattr(cf, f).argtypes = []
    cf.CFGetTypeID.restype = c_long
    cf.CFGetTypeID.argtypes = [c_void_p]
    cf.CFArrayGetCount.restype = c_long
    cf.CFArrayGetCount.argtypes = [c_void_p]
    cf.CFArrayGetValueAtIndex.restype = c_void_p
    cf.CFArrayGetValueAtIndex.argtypes = [c_void_p, c_long]
    cf.CFNumberGetValue.restype = c_bool
    cf.CFNumberGetValue.argtypes = [c_void_p, c_long, c_void_p]
    cf.CFAttributedStringGetString.restype = c_void_p  # not owned: no release
    cf.CFAttributedStringGetString.argtypes = [c_void_p]
    cf.CFBooleanGetValue.restype = c_bool
    cf.CFBooleanGetValue.argtypes = [c_void_p]
    cf.CFRelease.restype = None
    cf.CFRelease.argtypes = [c_void_p]
    cf.CFArrayCreate.restype = c_void_p
    cf.CFArrayCreate.argtypes = [c_void_p, POINTER(c_void_p), c_long, c_void_p]
    cf.CFDictionaryCreate.restype = c_void_p
    cf.CFDictionaryCreate.argtypes = [c_void_p, POINTER(c_void_p), POINTER(c_void_p), c_long,
                                      c_void_p, c_void_p]
    ax.AXIsProcessTrusted.restype = c_bool
    ax.AXIsProcessTrusted.argtypes = []
    ax.AXIsProcessTrustedWithOptions.restype = c_bool
    ax.AXIsProcessTrustedWithOptions.argtypes = [c_void_p]
    ax.AXUIElementCreateApplication.restype = c_void_p
    ax.AXUIElementCreateApplication.argtypes = [c_int32]
    ax.AXUIElementCreateSystemWide.restype = c_void_p
    ax.AXUIElementCreateSystemWide.argtypes = []
    ax.AXUIElementGetPid.restype = c_int32
    ax.AXUIElementGetPid.argtypes = [c_void_p, POINTER(c_int32)]
    ax.AXUIElementCopyAttributeValue.restype = c_int32
    ax.AXUIElementCopyAttributeValue.argtypes = [c_void_p, c_void_p, POINTER(c_void_p)]
    ax.AXUIElementSetAttributeValue.restype = c_int32
    ax.AXUIElementSetAttributeValue.argtypes = [c_void_p, c_void_p, c_void_p]
    ax.AXUIElementCopyActionNames.restype = c_int32
    ax.AXUIElementCopyActionNames.argtypes = [c_void_p, POINTER(c_void_p)]
    ax.AXUIElementIsAttributeSettable.restype = c_int32
    ax.AXUIElementIsAttributeSettable.argtypes = [c_void_p, c_void_p, POINTER(c_bool)]
    ax.AXUIElementPerformAction.restype = c_int32
    ax.AXUIElementPerformAction.argtypes = [c_void_p, c_void_p]
    ax.AXUIElementSetMessagingTimeout.restype = c_int32
    ax.AXUIElementSetMessagingTimeout.argtypes = [c_void_p, ctypes.c_float]
    ax.AXUIElementGetTypeID.restype = c_long
    ax.AXUIElementGetTypeID.argtypes = []
    ax.AXValueGetTypeID.restype = c_long
    ax.AXValueGetTypeID.argtypes = []
    ax.AXValueGetValue.restype = c_bool
    ax.AXValueGetValue.argtypes = [c_void_p, c_uint32, c_void_p]
    ax.CGEventCreateKeyboardEvent.restype = c_void_p
    ax.CGEventCreateKeyboardEvent.argtypes = [c_void_p, c_uint16, c_bool]
    ax.CGEventPostToPid.restype = None
    ax.CGEventPostToPid.argtypes = [c_int32, c_void_p]
    ax.CGEventCreateMouseEvent.restype = c_void_p
    ax.CGEventCreateMouseEvent.argtypes = [c_void_p, c_uint32, CGPoint, c_uint32]
    ax.CGEventSetIntegerValueField.restype = None
    ax.CGEventSetIntegerValueField.argtypes = [c_void_p, c_uint32, ctypes.c_int64]
    ax.CGEventKeyboardSetUnicodeString.restype = None
    ax.CGEventKeyboardSetUnicodeString.argtypes = [c_void_p, c_long, POINTER(c_uint16)]
    ax.CGEventSetFlags.restype = None
    ax.CGEventSetFlags.argtypes = [c_void_p, ctypes.c_uint64]
    _lib.update(cf=cf, ax=ax, str_cache={})
    return cf, ax


def _coregraphics():
    """Load CoreGraphics once, on first use, and declare the one call front_pid makes. None when
    it cannot be found or loaded or lacks the call (remembered, so it is tried once)."""
    if "cg" in _cg_lib:
        return _cg_lib["cg"]
    cg = None
    path = ctypes.util.find_library("CoreGraphics")
    if path:  # CDLL(None) would load this very program
        try:
            cg = ctypes.CDLL(path)
            cg.CGWindowListCopyWindowInfo.restype = c_void_p
            cg.CGWindowListCopyWindowInfo.argtypes = [c_uint32, c_uint32]
        except (AttributeError, OSError):
            cg = None
    _cg_lib["cg"] = cg
    return cg


def cfstr(s: str):
    """A CFString kept for the life of the process (attribute names are a small fixed set)."""
    cf, _ = _libs()
    cache = _lib["str_cache"]
    if s not in cache:
        cache[s] = cf.CFStringCreateWithCString(None, s.encode("utf-8"), UTF8)
    return cache[s]


def to_py(ref):
    """CFString, CFBoolean, CFArray (as a list of raw refs), AXValue point/size, else None."""
    if not ref:
        return None
    cf, ax = _libs()
    t = cf.CFGetTypeID(ref)
    if t == cf.CFStringGetTypeID():
        n = cf.CFStringGetMaximumSizeForEncoding(cf.CFStringGetLength(ref), UTF8) + 1
        buf = ctypes.create_string_buffer(n)
        return buf.value.decode("utf-8", "replace") if cf.CFStringGetCString(ref, buf, n, UTF8) else None
    if t == cf.CFBooleanGetTypeID():
        return bool(cf.CFBooleanGetValue(ref))
    if t == ax.AXValueGetTypeID():
        pair = (c_double * 2)()
        for kind in (1, 2):  # kAXValueCGPointType, kAXValueCGSizeType
            if ax.AXValueGetValue(ref, kind, ctypes.cast(pair, c_void_p)):
                return [pair[0], pair[1]]
        return None
    return None


def copy_attr(el, name: str):
    """(err, ref). The caller owns ref and must release it."""
    _, ax = _libs()
    out = c_void_p()
    err = ax.AXUIElementCopyAttributeValue(el, cfstr(name), byref(out))
    return err, (out.value if err == AX_OK else None)


def attr(el, name: str):
    cf, _ = _libs()
    err, ref = copy_attr(el, name)
    if err != AX_OK or not ref:
        return None
    try:
        return to_py(ref)
    finally:
        cf.CFRelease(ref)


def error_code(err: int) -> str:
    return AX_ERRORS.get(err, "ax_error")


def trusted() -> bool:
    _, ax = _libs()
    return bool(ax.AXIsProcessTrusted())


def ask_trust() -> bool:
    """Shows macOS's own "Lessons Sender would like to control this computer" prompt (only seen when
    the Mac's session is on screen). Returns the current trust state."""
    cf, ax = _libs()
    key = c_void_p.in_dll(ax, "kAXTrustedCheckOptionPrompt")
    true = c_void_p.in_dll(cf, "kCFBooleanTrue")
    keys, vals = (c_void_p * 1)(key.value), (c_void_p * 1)(true.value)
    kcb = ctypes.addressof(ctypes.c_char.in_dll(cf, "kCFTypeDictionaryKeyCallBacks"))
    vcb = ctypes.addressof(ctypes.c_char.in_dll(cf, "kCFTypeDictionaryValueCallBacks"))
    d = cf.CFDictionaryCreate(None, keys, vals, 1, kcb, vcb)
    try:
        return bool(ax.AXIsProcessTrustedWithOptions(d))
    finally:
        cf.CFRelease(d)


def whatsapp_pid(uid: int | None = None):
    """WhatsApp's pid in THIS user only (another user's copy runs under another uid)."""
    uid = os.getuid() if uid is None else uid
    r = subprocess.run(["/usr/bin/pgrep", "-x", "-U", str(uid), common.APP_NAME],
                       capture_output=True, text=True)
    pids = [int(x) for x in r.stdout.split() if x.isdigit()]
    return pids[0] if r.returncode == 0 and len(pids) == 1 else None


def whatsapp_version(uid: int | None = None):
    """The version of the WhatsApp running in THIS user (vguard.bundle_version), or None."""
    from . import vguard
    return vguard.bundle_version(whatsapp_pid(uid))


def whatsapp_process(uid: int | None = None):
    """{"pid", "start"} of the WhatsApp running in THIS user (vguard.process), or None."""
    from . import vguard
    return vguard.process(whatsapp_pid(uid))


class App:
    """AX handle on this user's WhatsApp. Use as a context manager."""

    def __init__(self, pid, timeout: float = 10.0):
        cf, ax = _libs()
        self.pid = pid
        self.el = ax.AXUIElementCreateApplication(pid)
        ax.AXUIElementSetMessagingTimeout(self.el, timeout)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        cf, _ = _libs()
        if self.el:
            cf.CFRelease(self.el)
            self.el = None

    def windows(self):
        """(err, ref of the CFArray). err AX_OK with an empty array means no window."""
        return copy_attr(self.el, "AXWindows")

    def frontmost(self):
        return attr(self.el, "AXFrontmost") is True


TEXT_ROLES = ("AXTextArea", "AXTextField")


def _element(el, path):
    role = attr(el, "AXRole")
    out = {"path": path, "role": role, "title": attr(el, "AXTitle"),
           "value": _str_or_none(attr(el, "AXValue")), "desc": attr(el, "AXDescription"),
           "name": None, "help": attr(el, "AXHelp"),
           "pos": attr(el, "AXPosition"), "size": attr(el, "AXSize")}
    if role in TEXT_ROLES:
        out["focused"] = attr(el, "AXFocused") is True
        out.update(read_text_box(el))
    elif role == "AXButton":
        out["identifier"] = attr(el, "AXIdentifier")
        out["subrole"] = attr(el, "AXSubrole")
    return out


def _cf_int(ref):
    """A CFNumber as a Python int, else None."""
    cf, _ = _libs()
    if cf.CFGetTypeID(ref) != cf.CFNumberGetTypeID():
        return None
    v = ctypes.c_int64()
    return v.value if cf.CFNumberGetValue(ref, 4, byref(v)) else None  # kCFNumberSInt64Type


def read_text_box(el) -> dict:
    """What a text box holds, as far as AX tells. WhatsApp is a Catalyst app: an empty
    UITextView answers AXValue with kAXErrorNoValue (-25212) and AXNumberOfCharacters 0, so
    there is no string at all (checked on a Catalyst stand-in). value: the text (an attributed
    string is read as its plain text) or None; value_kind: str, attributed, none (AXValue gave
    an error, value_err holds it) or other; nchars: AXNumberOfCharacters or None; placeholder:
    AXPlaceholderValue or None. Values stay in memory; results carry flags only."""
    cf, _ = _libs()
    out = {"value": None, "value_kind": "none", "value_err": None, "nchars": None,
           "placeholder": None}
    err, ref = copy_attr(el, "AXValue")
    if err != AX_OK or not ref:
        out["value_err"] = err if err != AX_OK else None
    else:
        try:
            t = cf.CFGetTypeID(ref)
            if t == cf.CFStringGetTypeID():
                out.update(value=to_py(ref), value_kind="str")
            elif t == cf.CFAttributedStringGetTypeID():
                out.update(value=to_py(cf.CFAttributedStringGetString(ref)),
                           value_kind="attributed")
            else:
                out["value_kind"] = "other"
        finally:
            cf.CFRelease(ref)
    err, ref = copy_attr(el, "AXNumberOfCharacters")
    if err == AX_OK and ref:
        try:
            out["nchars"] = _cf_int(ref)
        finally:
            cf.CFRelease(ref)
    err, ref = copy_attr(el, "AXPlaceholderValue")
    if err == AX_OK and ref:
        try:
            out["placeholder"] = to_py(ref) if cf.CFGetTypeID(ref) == cf.CFStringGetTypeID() \
                else None
        finally:
            cf.CFRelease(ref)
    return out


def _str_or_none(v):
    return v if isinstance(v, str) else None


def _walk(el, depth, path, out, limit):
    cf, _ = _libs()
    if len(out["elements"]) >= limit:
        out["truncated"] = True
        return
    out["elements"].append(_element(el, path))
    if depth >= MAX_DEPTH:
        return
    err, kids = copy_attr(el, "AXChildren")
    if err != AX_OK or not kids:
        return
    try:
        if cf.CFGetTypeID(kids) != cf.CFArrayGetTypeID():
            return
        for i in range(cf.CFArrayGetCount(kids)):
            _walk(cf.CFArrayGetValueAtIndex(kids, i), depth + 1, path + [i], out, limit)
    finally:
        cf.CFRelease(kids)


def snapshot_once(pid, limit: int) -> dict:
    cf, _ = _libs()
    if not trusted():
        return {"ok": False, "error": "no_accessibility", "ax_err": -25211}
    with App(pid) as app:
        err, wins = app.windows()
        if err == -25212:  # no value: the app has no window list right now
            return {"ok": True, "frontmost": app.frontmost(), "truncated": False, "windows": 0,
                    "elements": []}
        if err != AX_OK:
            return {"ok": False, "error": error_code(err), "ax_err": err}
        out = {"ok": True, "frontmost": app.frontmost(), "truncated": False, "windows": 0,
               "elements": []}
        try:
            n = cf.CFArrayGetCount(wins) if wins else 0
            out["windows"] = n
            for w in range(n):
                _walk(cf.CFArrayGetValueAtIndex(wins, w), 0, [w], out, limit)
        finally:
            if wins:
                cf.CFRelease(wins)
        return out


def reopen() -> bool:
    """Ask WhatsApp, without bringing it forward (-g), to show its main window again. Goes
    through LaunchServices, so it needs no Automation consent and touches no chat."""
    try:
        return subprocess.run(["/usr/bin/open", "-g", "-b", BUNDLE_ID], stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, timeout=20).returncode == 0
    except subprocess.TimeoutExpired:
        return False


def reopen_front() -> bool:
    """Ask WhatsApp to show its main window and come forward, as a click on its Dock icon does.
    Only when reopen() did not help: a window on another desktop (behind a full-screen app) is
    not in AX's window list, and only bringing WhatsApp forward switches to that desktop
    (2026-12-20, the Pro). The run puts the app that was in front back at its end."""
    try:
        return subprocess.run(["/usr/bin/open", "-b", BUNDLE_ID], stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, timeout=20).returncode == 0
    except subprocess.TimeoutExpired:
        return False


APP_MENU = "WhatsApp"
MAIN_ITEM = "Open main window"


def _bare(s):
    """A menu title without WhatsApp's U+200E marks, or None for anything not a string."""
    return s.replace("\u200e", "") if isinstance(s, str) else None


def pick_main_item(tops):
    """The reference of WhatsApp's own "Open main window" item, or None (2026-12-23, the Air:
    WhatsApp minimized and hidden had no window left after the background reopen; this item,
    pressed by AX, brought it back). `tops`: the menu bar read by _menu_tops,
    [{title, items: [{ref, role, title, enabled}]}]. Exactly one top menu titled "WhatsApp"
    (the app menu), and in it exactly one AXMenuItem whose whole title is "Open main window"
    and which is enabled. Anything else is None: nothing is pressed."""
    if not isinstance(tops, list):
        return None
    apps = [t for t in tops if isinstance(t, dict) and _bare(t.get("title")) == APP_MENU]
    if len(apps) != 1 or not isinstance(apps[0].get("items"), list):
        return None
    hits = [i for i in apps[0]["items"] if isinstance(i, dict) and i.get("role") == "AXMenuItem"
            and _bare(i.get("title")) == MAIN_ITEM and i.get("enabled") is True]
    return hits[0]["ref"] if len(hits) == 1 else None


def _menu_tops(app, held):
    """WhatsApp's menu bar as pick_main_item reads it: every top menu's title and the items of
    its one menu. Reads only. Every reference copied is put in `held` for the caller to release
    after the press. _kids is the helper defined further down this module."""
    err, bar = copy_attr(app.el, "AXMenuBar")
    if err != AX_OK or not bar:
        return []
    held.append(bar)
    tops = []
    for top in _kids(bar, held):
        items = []
        for m in _kids(top, held)[:1]:
            for it in _kids(m, held):
                items.append({"ref": it, "role": attr(it, "AXRole"), "title": attr(it, "AXTitle"),
                              "enabled": attr(it, "AXEnabled")})
        tops.append({"title": attr(top, "AXTitle"), "items": items})
    return tops


def _release(held):
    cf, _ = _libs()
    for h in held:
        cf.CFRelease(h)


def open_main_window(pid) -> bool:
    """Press WhatsApp's own menu item WhatsApp > "Open main window" by AX (pick_main_item says
    which). Needs only the Accessibility grant, posts no event and does not bring WhatsApp
    forward. True only when the item was found and AX answered OK to the press."""
    if not trusted():
        return False
    _, ax = _libs()
    held = []
    with App(pid, 5.0) as app:
        try:
            ref = pick_main_item(_menu_tops(app, held))
            if ref is None:
                return False
            return ax.AXUIElementPerformAction(ref, cfstr("AXPress")) == AX_OK
        finally:
            _release(held)


def _resolve(app, path):
    """(element, held refs) for a path from snapshot_once, or (None, held). Every index is
    bounds-checked: indexing past the end of a CFArray aborts the whole process."""
    cf, _ = _libs()
    held = []
    err, wins = app.windows()
    if err != AX_OK or not wins:
        return None, held
    held.append(wins)
    if not path or not 0 <= path[0] < cf.CFArrayGetCount(wins):
        return None, held
    el = cf.CFArrayGetValueAtIndex(wins, path[0])
    for i in path[1:]:
        err, kids = copy_attr(el, "AXChildren")
        if err != AX_OK or not kids:
            return None, held
        held.append(kids)
        if cf.CFGetTypeID(kids) != cf.CFArrayGetTypeID() or not 0 <= i < cf.CFArrayGetCount(kids):
            return None, held
        el = cf.CFArrayGetValueAtIndex(kids, i)
    return el, held


def at_path(pid, path, fn, timeout: float = 10.0) -> str:
    """Resolve path in WhatsApp's tree now and return fn(element). Nothing acts on a path
    that no longer resolves. `timeout`: the AX messaging timeout for every call made here."""
    cf, _ = _libs()
    if not trusted():
        return "no_accessibility"
    with App(pid, timeout) as app:
        el, held = _resolve(app, path)
        try:
            return "path_gone" if el is None else fn(el)
        finally:
            for h in held:
                cf.CFRelease(h)


def action_names(el) -> list:
    """AX action names of an element, only names shaped like AXSomething."""
    cf, ax = _libs()
    out = c_void_p()
    if ax.AXUIElementCopyActionNames(el, byref(out)) != AX_OK or not out.value:
        return []
    try:
        if cf.CFGetTypeID(out.value) != cf.CFArrayGetTypeID():
            return []
        names = (to_py(cf.CFArrayGetValueAtIndex(out.value, i))
                 for i in range(cf.CFArrayGetCount(out.value)))
        return [n for n in names if isinstance(n, str) and n.startswith("AX") and n[2:].isalpha()
                and len(n) <= 40]
    finally:
        cf.CFRelease(out.value)


def press_path(pid, path, is_label) -> str:
    """AXPress on the element at path, after re-reading it: must still be the labelled button.
    is_label(description, title, identifier) decides (the caller normalises WhatsApp's U+200E
    marks and requires the Send identifier)."""
    _, ax = _libs()

    def press(el):
        if attr(el, "AXRole") != "AXButton":
            return "not_button"
        if not is_label(attr(el, "AXDescription"), attr(el, "AXTitle"), attr(el, "AXIdentifier")):
            return "label_changed"
        return "ok" if ax.AXUIElementPerformAction(el, cfstr("AXPress")) == AX_OK else "press_failed"
    return at_path(pid, path, press)


def set_text(pid, path, text: str, before, how: str) -> str:
    """Put text into the text box at path, without a key event (keys do not reach a session
    that is switched out). Re-reads the element first: it must still be a text box and
    before(live box, as read_text_box gives it) must hold. how is "value" (set AXValue) or "selected" (focus the box,
    then replace its selection, which in an empty box inserts)."""
    cf, ax = _libs()

    def put(el):
        role = attr(el, "AXRole")
        if role not in TEXT_ROLES:
            return "not_text_box"
        live = read_text_box(el)
        live["role"] = role
        if not before(live):
            return "box_changed"
        s = cf.CFStringCreateWithCString(None, text.encode("utf-8"), UTF8)
        try:
            if how == "selected":
                true = c_void_p.in_dll(cf, "kCFBooleanTrue")
                ax.AXUIElementSetAttributeValue(el, cfstr("AXFocused"), true)
                err = ax.AXUIElementSetAttributeValue(el, cfstr("AXSelectedText"), s)
            elif how == "value":
                err = ax.AXUIElementSetAttributeValue(el, cfstr("AXValue"), s)
            else:
                return "bad_how"
        finally:
            cf.CFRelease(s)
        return "ok" if err == AX_OK else "set_failed"
    return at_path(pid, path, put)


ROW_ROLES = ("AXCell", "AXRow", "AXButton", "AXStaticText", "AXGroup")


def _true():
    cf, _ = _libs()
    return c_void_p.in_dll(cf, "kCFBooleanTrue")


def _array_callbacks():
    """kCFTypeArrayCallBacks: a CFArray made with it retains its elements."""
    cf, _ = _libs()
    return ctypes.addressof(ctypes.c_char.in_dll(cf, "kCFTypeArrayCallBacks"))


def _cf_array(values):
    """A CFArray of the given refs (retained by it); the caller releases it."""
    cf, _ = _libs()
    return cf.CFArrayCreate(None, (c_void_p * len(values))(*values), len(values),
                            _array_callbacks())


def _settable(el, name) -> bool:
    _, ax = _libs()
    out = c_bool()
    return ax.AXUIElementIsAttributeSettable(el, cfstr(name), byref(out)) == AX_OK and bool(out.value)


ROW_UP = 3  # the press and select rungs walk levels 0 to ROW_UP up from the row element
SUBTREE_DEPTH = 6
SUBTREE_LIMIT = 200


def _subtree_has(el, is_target, depth=SUBTREE_DEPTH, limit=SUBTREE_LIMIT) -> bool:
    """el or one of its descendants (at most `depth` levels down, `limit` elements in all,
    depth first) satisfies is_target(element dict). Past the bounds the answer is False: an
    element whose subtree cannot be shown to hold the recipient is never acted on."""
    cf, _ = _libs()
    seen = [0]

    def walk(e, d):
        if seen[0] >= limit:
            return False
        seen[0] += 1
        if is_target(_element(e, [])):
            return True
        if d >= depth:
            return False
        err, kids = copy_attr(e, "AXChildren")
        if err != AX_OK or not kids:
            return False
        try:
            if cf.CFGetTypeID(kids) != cf.CFArrayGetTypeID():
                return False
            return any(walk(cf.CFArrayGetValueAtIndex(kids, i), d + 1)
                       for i in range(cf.CFArrayGetCount(kids)))
        finally:
            cf.CFRelease(kids)
    return walk(el, 0)


def row_act(pid, path, is_target, how, level) -> str:
    """Ladder rungs `press` and `select`, one level each: AXPress (how "press") or
    AXSelected = true (how "select") on the element `level` steps up from the chat-list row at
    path (level 0 is the row element itself, at most ROW_UP, never the window). Before acting,
    both re-read now: the row at path must still satisfy is_target, and the element acted on
    must have a row-like role (ROW_ROLES) and a subtree that still carries is_target. The code
    says what the AX call returned, never whether the chat switched: the caller verifies that."""
    cf, ax = _libs()
    if how not in ("press", "select"):
        return "bad_how"
    if not isinstance(level, int) or not 0 <= level <= ROW_UP or len(path) - level < 2:
        return "no_level"
    code = at_path(pid, path, lambda el: "ok" if is_target(_element(el, list(path)))
                   else "row_changed")
    if code != "ok":
        return code

    def act(el):
        if attr(el, "AXRole") not in ROW_ROLES:
            return "not_row_role"
        if not _subtree_has(el, is_target):
            return "row_changed"
        if how == "press":
            if "AXPress" not in action_names(el):
                return "no_action"
            return "ok" if ax.AXUIElementPerformAction(el, cfstr("AXPress")) == AX_OK \
                else "press_failed"
        if not _settable(el, "AXSelected"):
            return "not_settable"
        return "ok" if ax.AXUIElementSetAttributeValue(el, cfstr("AXSelected"), _true()) == AX_OK \
            else "select_failed"
    return at_path(pid, list(path[:len(path) - level]), act)


SELECT_UP = 6
SELECT_ATTRS = ("AXSelectedChildren", "AXSelectedRows")


def select_child(pid, path, is_target) -> tuple:
    """Ladder rung `selected_children`: the nearest ancestor of the row at path, 1 to
    SELECT_UP levels up and never the window, with a settable AXSelectedChildren (else
    AXSelectedRows) gets that attribute set to a one-element array: its own child on the row
    path, the row element as that container sees it. The row must still satisfy is_target when
    re-read. Returns (code, attribute used, level of the ancestor)."""
    cf, ax = _libs()
    code = at_path(pid, path, lambda el: "ok" if is_target(_element(el, list(path)))
                   else "row_changed")
    if code != "ok":
        return code, None, None
    for level in range(1, SELECT_UP + 1):
        if len(path) - level < 2:
            break
        out = []

        def look(el, level=level):
            name = next((n for n in SELECT_ATTRS if _settable(el, n)), None)
            if name is None:
                return "none"
            err, kids = copy_attr(el, "AXChildren")
            if err != AX_OK or not kids:
                return "path_gone"
            try:
                i = path[len(path) - level]
                if cf.CFGetTypeID(kids) != cf.CFArrayGetTypeID() \
                        or not 0 <= i < cf.CFArrayGetCount(kids):
                    return "path_gone"
                arr = _cf_array([cf.CFArrayGetValueAtIndex(kids, i)])
                if not arr:
                    return "set_failed"
                try:
                    err = ax.AXUIElementSetAttributeValue(el, cfstr(name), arr)
                finally:
                    cf.CFRelease(arr)
            finally:
                cf.CFRelease(kids)
            out[:] = [name]
            return "ok" if err == AX_OK else "set_failed"
        code = at_path(pid, list(path[:len(path) - level]), look)
        if code != "none":
            return code, (out[0] if out else None), level
    return "no_container", None, None


MOUSE_DOWN, MOUSE_UP, MOUSE_LEFT = 1, 2, 0  # kCGEventLeftMouseDown, ...Up, kCGMouseButtonLeft
CLICK_STATE = 1  # kCGMouseEventClickState: 1 is a single click, never a double
CLICK_UP = 3
CLICK_MIN_W, CLICK_MIN_H = 40, 20
CLICK_MAX_H = 200  # an ancestor taller than this is a list, not the row


def _frame(el):
    """(x, y, w, h) of el from AXPosition and AXSize, or None unless all four are finite and
    the size is positive."""
    pos, size = attr(el, "AXPosition"), attr(el, "AXSize")
    try:
        f = (float(pos[0]), float(pos[1]), float(size[0]), float(size[1]))
    except (TypeError, ValueError, IndexError):
        return None
    if not all(math.isfinite(v) for v in f) or f[2] <= 0 or f[3] <= 0:
        return None
    return f


def _centre(f):
    return f[0] + f[2] / 2, f[1] + f[3] / 2


def _inside(point, f):
    return f[0] < point[0] < f[0] + f[2] and f[1] < point[1] < f[1] + f[3]


def post_click(pid, x, y) -> bool:
    """One left mouse-down and mouse-up pair at (x, y), click state 1, straight to pid
    (CGEventPostToPid: no other app gets them). Both events are made before either is posted,
    so a failure never leaves a lone mouse-down behind."""
    cf, ax = _libs()
    evs = [ax.CGEventCreateMouseEvent(None, kind, CGPoint(x, y), MOUSE_LEFT)
           for kind in (MOUSE_DOWN, MOUSE_UP)]
    if not all(evs):
        for ev in evs:
            if ev:
                cf.CFRelease(ev)
        return False
    for ev in evs:
        ax.CGEventSetIntegerValueField(ev, CLICK_STATE, 1)
    for i, ev in enumerate(evs):
        if i:
            time.sleep(0.05)
        ax.CGEventPostToPid(pid, ev)
    for ev in evs:
        cf.CFRelease(ev)
    return True


def click_row(pid, path, is_target, post=None) -> tuple:
    """Ladder rung `click`, the last one: one click on the chat-list row, posted to WhatsApp's
    pid only (the channel the round 7 wake proved reaches a switched-out session). Every guard
    holds before anything is posted, re-read from the live tree: there is a path; the row at
    path still satisfies is_target; the frame clicked is real and at least CLICK_MIN_W by
    CLICK_MIN_H (the row element itself, else its nearest row-like ancestor up to CLICK_UP
    whose subtree still carries is_target, no taller than CLICK_MAX_H and holding the row's
    centre); that frame's centre lies inside the row's own window; then exactly one
    mouse-down and mouse-up pair at that centre. Returns (code, level clicked)."""
    post = post or post_click
    if not path or len(path) < 2:
        return "no_path", None
    path = list(path)
    win = []
    code = at_path(pid, path[:1], lambda el: win.append(_frame(el)) or "ok")
    if code != "ok":
        return code, None
    if win[0] is None:
        return "no_window_frame", None
    row = []

    def read_row(el):
        if not is_target(_element(el, path)):
            return "row_changed"
        row.append(_frame(el))
        return "ok"
    code = at_path(pid, path, read_row)
    if code != "ok":
        return code, None
    if row[0] is None:
        return "no_frame", None
    row_c = _centre(row[0])

    def fits(el, level):
        """The frame to click at this level, or None."""
        if level and (attr(el, "AXRole") not in ROW_ROLES or not _subtree_has(el, is_target)):
            return None
        f = row[0] if not level else _frame(el)
        if f is None or f[2] < CLICK_MIN_W or f[3] < CLICK_MIN_H:
            return None
        if level and (f[3] > CLICK_MAX_H or not _inside(row_c, f)):
            return None
        return f
    chosen = None
    for level in range(0, CLICK_UP + 1):
        if len(path) - level < 2:
            break
        got = []
        at_path(pid, path[:len(path) - level], lambda el, level=level: got.append(fits(el, level)) or "ok")
        if got and got[0] is not None:
            chosen = level, got[0]
            break
    if chosen is None:
        return "too_small", None
    level, f = chosen
    point = _centre(f)
    if not _inside(point, win[0]):
        return "outside_window", level

    def click(el):
        # The last re-read, right before the post: the same element still qualifies, at the
        # same place, and the row below it is still the recipient's.
        if level == 0 and not is_target(_element(el, path)):
            return "row_changed"
        now = fits(el, level)
        if now is None or _centre(now) != point:
            return "row_moved"
        return "ok" if post(pid, point[0], point[1]) else "event_failed"
    return at_path(pid, path[:len(path) - level], click), level


SHAPE_UP = 6
SHAPE_LISTS = ("AXSelectedChildren", "AXSelectedRows", "AXRows")


def chain_shape(pid, path) -> dict:
    """The AX shape of the row path's ancestor chain, levels 0 to SHAPE_UP (0 is the row
    element), for the open_chat step's `shape` block: per level its role, action names,
    whether AXSelected is settable, whether each SHAPE_LISTS attribute is present and settable,
    and its frame; plus whether the app reads back hidden. Reads only, and reads no label: no
    title, value, description, identifier or help. ax.shape validates every value again."""
    levels = []
    for level in range(0, SHAPE_UP + 1):
        if len(path) - level < 1:
            break
        rec = {"level": level}

        def look(el, rec=rec):
            lists = {}
            for name in SHAPE_LISTS:
                err, ref = copy_attr(el, name)
                if err == AX_OK and ref:
                    _libs()[0].CFRelease(ref)
                lists[name] = {"present": err == AX_OK and bool(ref), "settable": _settable(el, name)}
            rec.update(role=attr(el, "AXRole"), actions=action_names(el),
                       selected_settable=_settable(el, "AXSelected"), lists=lists,
                       frame=list(_frame(el) or ()) or None)
            return "ok"
        if at_path(pid, list(path[:len(path) - level]), look) != "ok":
            rec = {"level": level, "gone": True}
        levels.append(rec)
    with App(pid) as app:
        hidden = attr(app.el, "AXHidden")
    return {"levels": levels, "hidden": hidden if isinstance(hidden, bool) else None}


def make_frontmost(pid) -> tuple:
    """Ladder rung `frontmost`: make WhatsApp the frontmost app inside its own session, the
    hypothesis being that a Catalyst app that is not frontmost there ignores AXPress on a
    chat-list row. AXFrontmost = true on the application element when settable; when that is
    not settable or fails, AXRaise on its main window, else its focused window. Touches no chat.
    Returns (code, used, front_after): used is "frontmost", "raise" or None (nothing was done),
    front_after whether the app reads back frontmost afterwards."""
    cf, ax = _libs()
    if not trusted():
        return "no_accessibility", None, False
    with App(pid) as app:
        if _settable(app.el, "AXFrontmost") and ax.AXUIElementSetAttributeValue(
                app.el, cfstr("AXFrontmost"), _true()) == AX_OK:
            return "ok", "frontmost", app.frontmost()
        for name in ("AXMainWindow", "AXFocusedWindow"):
            err, win = copy_attr(app.el, name)
            if err != AX_OK or not win:
                continue
            try:
                if "AXRaise" not in action_names(win):
                    continue
                ok = ax.AXUIElementPerformAction(win, cfstr("AXRaise")) == AX_OK
            finally:
                cf.CFRelease(win)
            return ("ok" if ok else "raise_failed"), "raise", app.frontmost()
        return "no_window", None, app.frontmost()


def front_pid(sleep=None):
    """The pid of the app in front (round 3): AXFocusedApplication of the system-wide element.
    None when it cannot be read. Reads only; no name, title or bundle id is read. A "cannot
    complete" reply (a fresh process's first call) is tried again on a fresh element, 5 tries in
    all, 0.1 s apart; any other failure is None at once. `sleep` defaults to time.sleep.
    On macOS 26.7.2 a fresh process's first read fails until one window-list call has been made,
    so every call makes one first (on-screen windows only, no desktop) and releases the result
    unread; if that call cannot be made, the read goes on as if it had not been tried."""
    tries, pause = 5, 0.1
    cf, ax = _libs()
    if not trusted():
        return None
    cg = _coregraphics()
    if cg is not None:
        try:
            window_list = cg.CGWindowListCopyWindowInfo(1 | 16, 0)
        except (AttributeError, OSError):
            window_list = None
        if window_list:
            cf.CFRelease(window_list)
    for attempt in range(tries):
        system = ax.AXUIElementCreateSystemWide()
        if not system:
            return None
        try:
            err, ref = copy_attr(system, "AXFocusedApplication")
            if err == AX_OK and ref:
                try:
                    pid = c_int32()
                    if ax.AXUIElementGetPid(ref, byref(pid)) != AX_OK or pid.value <= 0:
                        return None
                    return pid.value
                finally:
                    cf.CFRelease(ref)
            if err == AX_OK or AX_ERRORS.get(err) not in RETRYABLE or attempt == tries - 1:
                return None
        finally:
            cf.CFRelease(system)
        (sleep or time.sleep)(pause)


def pid_runs(pid, kill=os.kill) -> bool:
    """Whether a process with this pid exists (signal 0 sends nothing). A pid we may not signal
    still exists."""
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 1:
        return False
    try:
        kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def bring_front(pid) -> bool:
    """Round 3's restore: AXFrontmost = true on the app's element, the set make_frontmost
    makes. True only when the call returns OK."""
    _, ax = _libs()
    if not trusted():
        return False
    with App(pid) as app:
        return ax.AXUIElementSetAttributeValue(app.el, cfstr("AXFrontmost"), _true()) == AX_OK


def wake_element(el, check, role, read, focused, press, post, sleep) -> tuple:
    """Make a UIKit app see text that an AX value write put into its box (round 7: the write
    lands but the app's change handler does not run, so WhatsApp keeps the mic, not Send).
    Order is the safety property, nothing is posted before all of it holds: the element is a
    text box, check(read(el)) holds (exactly the job's text), and the box is focused, so the
    keys reach this box. A box that is not focused gets AXPress (UIKit focuses a text view on it,
    seen on the Catalyst stand-in) and must then report focused. Then one space and one delete,
    which leave the text as it was. Returns (code, how); how is "focused" or "pressed_box"."""
    if role(el) not in TEXT_ROLES:
        return "not_text_box", None
    if not check(read(el)):
        return "box_changed", None
    how = "focused"
    if not focused(el):
        if not press(el):
            return "focus_failed", None
        sleep(0.3)
        if not focused(el):
            return "box_not_focused", None
        if not check(read(el)):
            return "box_changed", None
        how = "pressed_box"
    if not post([KEY_SPACE, KEY_DELETE]):
        return "keys_failed", None
    return "ok", how


def post_keys(pid, keys) -> bool:
    """Each key down and up, straight to pid (CGEventPostToPid: no other app gets them)."""
    cf, ax = _libs()
    for code in keys:
        for down in (True, False):
            ev = ax.CGEventCreateKeyboardEvent(None, code, down)
            if not ev:
                return False
            ch = KEY_CHARS.get(code)
            if ch is not None:
                u = ch.encode("utf-16-le")
                ax.CGEventKeyboardSetUnicodeString(
                    ev, len(u) // 2, (c_uint16 * (len(u) // 2)).from_buffer_copy(u))
            ax.CGEventPostToPid(pid, ev)
            cf.CFRelease(ev)
            time.sleep(0.03)
        time.sleep(0.15)
    return True


def wake_box(pid, path, check) -> tuple:
    """wake_element on the live box at path, keys to WhatsApp's pid only."""
    _, ax = _libs()
    out = []

    def go(el):
        out[:] = wake_element(
            el, check, role=lambda e: attr(e, "AXRole"), read=read_text_box,
            focused=lambda e: attr(e, "AXFocused") is True,
            press=lambda e: ax.AXUIElementPerformAction(e, cfstr("AXPress")) == AX_OK,
            post=lambda keys: post_keys(pid, keys), sleep=time.sleep)
        return out[0]
    code = at_path(pid, path, go)
    return (code, out[1]) if out else (code, None)


# ---- the chat-list search box (reach any chat, Task 3b, ruling R4) ----
# Measured on WhatsApp 26.49.75 (both Macs, 2026-12-29): the box is an AXStaticText with subrole
# AXSearchField (identifier TokenizedSearchBar_TextView) whose AXValue is never settable. AXPress
# opens search mode and focuses it; typed keys posted to WhatsApp's pid land in it while it is
# focused; AXCancel empties it, unfocuses it and leaves search mode in one action. Typed keys are
# the one extension of the wake's key rule: the same gate (the box proven focused by a fresh read
# right before every single key), WhatsApp's pid only, never a system-wide post, never a mouse.

SEARCH_ROLE, SEARCH_SUBROLE = "AXStaticText", "AXSearchField"
SEARCH_BOX_ACTIONS = ("AXPress", "AXCancel")
SEARCH_SETTLE = 0.3  # seconds after a press, a cancel or the last key, before the fresh read
KEY_UNICODE = 0  # the typed keys' keycode; the character rides in the event's unicode string
SEARCH_OPEN_CODES = ("ok", "search_field_changed", "search_press_ignored")
SEARCH_TYPE_CODES = ("ok", "search_field_changed", "search_focus_lost", "search_text_mismatch",
                     "search_text_untypeable", "search_keys_failed")
SEARCH_CANCEL_CODES = ("ok", "search_field_changed", "search_not_cleared")
UNREAD = object()  # a value read that failed or is not a string: never proof of anything


def search_box_live(el) -> bool:
    """The live element is the measured box: role AXStaticText and subrole AXSearchField."""
    return attr(el, "AXRole") == SEARCH_ROLE and attr(el, "AXSubrole") == SEARCH_SUBROLE


def _box_value(el):
    """The box's AXValue: a str; None when it holds nothing (no value, as WhatsApp answers the
    empty box, or a null one); UNREAD for any other error or a value that is not a string."""
    cf, _ = _libs()
    err, ref = copy_attr(el, "AXValue")
    if error_code(err) == "ax_no_value" or (err == AX_OK and not ref):
        return None
    if err != AX_OK:
        return UNREAD
    try:
        v = to_py(ref)
    finally:
        cf.CFRelease(ref)
    return v if isinstance(v, str) else UNREAD


def _app_focus_is_search(app) -> bool:
    """WhatsApp's focused element (AXFocusedUIElement) has subrole AXSearchField."""
    cf, _ = _libs()
    err, foc = copy_attr(app.el, "AXFocusedUIElement")
    if err != AX_OK or not foc:
        return False
    try:
        return attr(foc, "AXSubrole") == SEARCH_SUBROLE
    finally:
        cf.CFRelease(foc)


def post_char(pid, ch: str) -> bool:
    """One typed character: a key down and up (KEY_UNICODE, no modifier flag) whose unicode
    string is ch, both UTF-16 units of a character outside the BMP in the one event, straight
    to pid (CGEventPostToPid: no other app gets them). post_keys' timing."""
    cf, ax = _libs()
    u = ch.encode("utf-16-le")
    n = len(u) // 2
    for down in (True, False):
        ev = ax.CGEventCreateKeyboardEvent(None, KEY_UNICODE, down)
        if not ev:
            return False
        ax.CGEventSetFlags(ev, 0)
        ax.CGEventKeyboardSetUnicodeString(ev, n, (c_uint16 * n).from_buffer_copy(u))
        ax.CGEventPostToPid(pid, ev)
        cf.CFRelease(ev)
        time.sleep(0.03)
    time.sleep(0.15)
    return True


class SearchBox:
    """The chat-list search box at path in WhatsApp (pid). Every call resolves the path anew
    and first re-reads the element there: it must still be the measured box (search_box_live),
    else nothing is read or done. look() is None then; act() answers search_field_changed."""

    def __init__(self, pid, path):
        self.pid, self.path = pid, list(path)

    def _at(self, fn):
        cf, _ = _libs()
        with App(self.pid) as app:
            el, held = _resolve(app, self.path)
            try:
                if el is None or not search_box_live(el):
                    return None
                return fn(app, el)
            finally:
                for h in held:
                    cf.CFRelease(h)

    def look(self):
        """{box_focused: AXFocused on the box, app_search: WhatsApp's focused element has
        subrole AXSearchField, value: _box_value}, or None."""
        return self._at(lambda app, el: {"box_focused": attr(el, "AXFocused") is True,
                                         "app_search": _app_focus_is_search(app),
                                         "value": _box_value(el)})

    def act(self, name) -> str:
        """AXPress or AXCancel on the box: "ok", "failed", search_field_changed."""
        _, ax = _libs()
        if name not in SEARCH_BOX_ACTIONS:
            return "failed"
        out = self._at(lambda app, el: "ok" if ax.AXUIElementPerformAction(
            el, cfstr(name)) == AX_OK else "failed")
        return "search_field_changed" if out is None else out

    def key(self, ch) -> bool:
        return post_char(self.pid, ch)


def box_focused(st) -> bool:
    """The focus proof: AXFocused true on the box AND WhatsApp's focused element has subrole
    AXSearchField, from one fresh read."""
    return st["box_focused"] is True and st["app_search"] is True


def box_clear(st) -> bool:
    """The clear proof: the box's AXValue is none or exactly "" and AXFocused is false."""
    return (st["value"] is None or st["value"] == "") and st["box_focused"] is False


def typeable(text) -> bool:
    """Text the box may be typed: a non-empty string with no control character (a line break
    would act as Return in search) and no lone surrogate."""
    return isinstance(text, str) and bool(text) and not any(
        unicodedata.category(c) in ("Cc", "Cs") for c in text)


def open_box(box, sleep) -> str:
    """AXPress on the box (its live check first, inside act), then a fresh read decides:
    the box proven focused (box_focused) is "ok", else search_press_ignored (WhatsApp took the
    press and changed nothing, as the Air did; the press's own return code decides nothing).
    search_field_changed: the box was not the measured box, nothing done."""
    if box.act("AXPress") == "search_field_changed":
        return "search_field_changed"
    sleep(SEARCH_SETTLE)
    st = box.look()
    if st is None:
        return "search_field_changed"
    return "ok" if box_focused(st) else "search_press_ignored"


def type_box(box, text, sleep) -> str:
    """text into the box, one key per character (code point), each posted only right after a
    fresh read proves the box is still the measured box (else search_field_changed) and still
    focused (else search_focus_lost); either stops the keys at once. Then a fresh read: the
    box holds exactly text ("ok"), else search_text_mismatch. Text that is not typeable gets
    no key (search_text_untypeable)."""
    if not typeable(text):
        return "search_text_untypeable"
    for ch in text:
        st = box.look()
        if st is None:
            return "search_field_changed"
        if not box_focused(st):
            return "search_focus_lost"
        if not box.key(ch):
            return "search_keys_failed"
    sleep(SEARCH_SETTLE)
    st = box.look()
    if st is None:
        return "search_field_changed"
    return "ok" if isinstance(st["value"], str) and st["value"] == text \
        else "search_text_mismatch"


def cancel_box(box, sleep) -> str:
    """Clear the box: AXCancel (its live check first, inside act), always, even when the box
    already reads empty and unfocused: the press may have opened search mode and then lost
    focus, and AXCancel is the one action measured to leave search mode. Then a fresh read:
    clear (box_clear) is "ok", else search_not_cleared. search_field_changed: the box was not
    the measured box, nothing done."""
    if box.act("AXCancel") == "search_field_changed":
        return "search_field_changed"
    sleep(SEARCH_SETTLE)
    st = box.look()
    if st is None:
        return "search_field_changed"
    return "ok" if box_clear(st) else "search_not_cleared"


def open_search(pid, path) -> str:
    """open_box on the box at path (SEARCH_OPEN_CODES, or no_accessibility)."""
    if not trusted():
        return "no_accessibility"
    return open_box(SearchBox(pid, path), time.sleep)


def type_search(pid, path, text) -> str:
    """type_box into the box at path (SEARCH_TYPE_CODES, or no_accessibility)."""
    if not trusted():
        return "no_accessibility"
    return type_box(SearchBox(pid, path), text, time.sleep)


def cancel_search(pid, path) -> str:
    """cancel_box on the box at path (SEARCH_CANCEL_CODES, or no_accessibility)."""
    if not trusted():
        return "no_accessibility"
    return cancel_box(SearchBox(pid, path), time.sleep)


# ---- the reply probe (round 2f part 2): AX actions only, never a posted event ----

RAW_ACTIONS_MAX = 64  # action names read per element
RAW_ACTION_LEN = 400  # a longer name is dropped (a custom action carries a target and selector)
MENU_WALK_LIMIT = 2000  # elements walked looking for an open menu
SHOW_MENU_TIMEOUT = 1.0  # seconds: a context menu may run its tracking loop inside AXShowMenu
MARKS = ("\u200e", "\u200f")  # WhatsApp wraps its own strings in direction marks


def unmark(s):
    """s without U+200E and U+200F (WhatsApp's direction marks), else None for a non-string."""
    if not isinstance(s, str):
        return None
    for m in MARKS:
        s = s.replace(m, "")
    return s


def raw_action_names(el) -> list:
    """Every AX action name of an element, custom ones too ("Name:Reply\nTarget:...").
    Held in memory only: the caller reduces each to a fixed word (reply.action_word)."""
    cf, ax = _libs()
    out = c_void_p()
    if ax.AXUIElementCopyActionNames(el, byref(out)) != AX_OK or not out.value:
        return []
    try:
        if cf.CFGetTypeID(out.value) != cf.CFArrayGetTypeID():
            return []
        n = min(cf.CFArrayGetCount(out.value), RAW_ACTIONS_MAX)
        names = (to_py(cf.CFArrayGetValueAtIndex(out.value, i)) for i in range(n))
        return [x for x in names if isinstance(x, str) and 0 < len(x) <= RAW_ACTION_LEN]
    finally:
        cf.CFRelease(out.value)


def raw_actions(pid, path):
    """The element at path's action names (raw_action_names), or a code string."""
    return at_path(pid, path, raw_action_names)


def _perform_named(el, action) -> int:
    """AXUIElementPerformAction with a name made for this call (a custom action's name is not
    one of the cached attribute names), released after."""
    cf, ax = _libs()
    name = cf.CFStringCreateWithCString(None, action.encode("utf-8"), UTF8)
    if not name:
        return -1
    try:
        return ax.AXUIElementPerformAction(el, name)
    finally:
        cf.CFRelease(name)


def perform(pid, path, action, role, same=None) -> str:
    """One AX action on the element at path, after re-reading it now: its role must still be
    `role` (the snapshot's), else role_changed and nothing is done; with `same`, same(its live
    AXDescription) must hold too (the caller compares it with the snapshot's, normalised),
    else label_changed and nothing is done. "ok", "gone" (the path no longer resolves),
    "role_changed", "label_changed", "timeout" (AXShowMenu only: WhatsApp did not answer in
    SHOW_MENU_TIMEOUT, as when a context menu runs its tracking loop inside the call; the menu
    may be open), "failed"."""
    show = action == "AXShowMenu"

    def act(el):
        if attr(el, "AXRole") != role:
            return "role_changed"
        if same is not None and not same(attr(el, "AXDescription")):
            return "label_changed"
        err = _perform_named(el, action)
        if err == AX_OK:
            return "ok"
        return "timeout" if show and error_code(err) == "ax_cannot_complete" else "failed"
    code = at_path(pid, list(path), act, SHOW_MENU_TIMEOUT if show else 10.0)
    return "gone" if code == "path_gone" else code


def _kids(el, held):
    """el's AXChildren as a list of refs, the array kept in held (released by the caller)."""
    cf, _ = _libs()
    err, kids = copy_attr(el, "AXChildren")
    if err != AX_OK or not kids:
        return []
    held.append(kids)
    if cf.CFGetTypeID(kids) != cf.CFArrayGetTypeID():
        return []
    return [cf.CFArrayGetValueAtIndex(kids, i) for i in range(cf.CFArrayGetCount(kids))]


def _open_menu(app, held):
    """The open context menu: the first AXMenu met walking the app element breadth first,
    never inside the menu bar (MENU_WALK_LIMIT elements at most), or None."""
    queue, seen = [app.el], 0
    while queue and seen < MENU_WALK_LIMIT:
        el = queue.pop(0)
        seen += 1
        role = attr(el, "AXRole")
        if role == "AXMenuBar":
            continue
        if role == "AXMenu":
            return el
        queue.extend(_kids(el, held))
    return None


def _with_menu(pid, fn):
    """fn(menu element, held) on the open context menu, or "no_menu"."""
    cf, _ = _libs()
    if not trusted():
        return "no_accessibility"
    with App(pid) as app:
        held = []
        try:
            menu = _open_menu(app, held)
            return "no_menu" if menu is None else fn(menu, held)
        finally:
            for h in held:
                cf.CFRelease(h)


def menu_titles(pid):
    """The open context menu's item titles (raw, in memory only), or a code string."""
    def read(menu, held):
        return [t for t in (attr(k, "AXTitle") for k in _kids(menu, held)
                            if attr(k, "AXRole") == "AXMenuItem") if isinstance(t, str)]
    return _with_menu(pid, read)


def press_menu_item(pid, title) -> str:
    """AXPress on the open context menu's AXMenuItem whose title, without WhatsApp's direction
    marks, equals `title` exactly ("Reply" never matches "Reply privately"). "ok", "no_menu",
    "no_item", "failed"."""
    def press(menu, held):
        for k in _kids(menu, held):
            if attr(k, "AXRole") == "AXMenuItem" and unmark(attr(k, "AXTitle")) == title:
                return "ok" if _perform_named(k, "AXPress") == AX_OK else "failed"
        return "no_item"
    return _with_menu(pid, press)


def cancel_menu(pid) -> str:
    """AXCancel on the open context menu (closes it, nothing chosen): "ok", "no_menu",
    "failed"."""
    return _with_menu(pid, lambda menu, held: "ok" if _perform_named(menu, "AXCancel") == AX_OK
                      else "failed")


def _bar_menu(pid, menu, fn):
    """fn(items, held) on the AXMenuItems of the app's menu bar menu titled `menu` (direction
    marks removed), or "no_menu"."""
    cf, _ = _libs()
    if not trusted():
        return "no_accessibility"
    with App(pid) as app:
        held = []
        try:
            err, bar = copy_attr(app.el, "AXMenuBar")
            if err != AX_OK or not bar:
                return "no_menu"
            held.append(bar)
            top = [k for k in _kids(bar, held) if unmark(attr(k, "AXTitle")) == menu]
            if len(top) != 1:
                return "no_menu"
            menus = [k for k in _kids(top[0], held) if attr(k, "AXRole") == "AXMenu"]
            if len(menus) != 1:
                return "no_menu"
            items = [k for k in _kids(menus[0], held) if attr(k, "AXRole") == "AXMenuItem"]
            return fn(items, held)
        finally:
            for h in held:
                cf.CFRelease(h)


def menu_bar_items(pid, menu):
    """The titles of the menu bar menu `menu`'s items, direction marks removed (in memory
    only), or a code string."""
    return _bar_menu(pid, menu, lambda items, held: [
        t for t in (unmark(attr(k, "AXTitle")) for k in items) if isinstance(t, str)])


def press_menu_bar(pid, menu, item) -> str:
    """AXPress on the menu bar menu `menu`'s item `item` (both compared without direction
    marks, exactly). "ok", "no_menu", "no_item", "disabled" (AXEnabled false: nothing
    pressed), "failed"."""
    def press(items, held):
        hits = [k for k in items if unmark(attr(k, "AXTitle")) == item]
        if len(hits) != 1:
            return "no_item"
        if attr(hits[0], "AXEnabled") is False:
            return "disabled"
        return "ok" if _perform_named(hits[0], "AXPress") == AX_OK else "failed"
    return _bar_menu(pid, menu, press)


# The relaunch of a spare Mac's WhatsApp (sender.RealOps.relaunch, Task 7): its own menu item
# WhatsApp > Quit WhatsApp, pressed by AX (measured on the Air, 26.49; the English title too),
# then SIGTERM to its own pid only once the quit wait has passed. No AppleScript (it needs an
# Automation grant nobody is there to give), no posted event.
QUIT_TITLE = "Quit WhatsApp"
QUIT_POLL = 0.5  # seconds between two reads of whether the pid still runs


def pick_quit_title(titles):
    """The app menu's quit item as read live (menu_bar_items: direction marks removed), when
    the measured title is not there: exactly one title that, with its spaces normalised (a
    no-break space too), is "Quit" or starts with "Quit ". Anything else is None."""
    if not isinstance(titles, list):
        return None
    hits = [t for t in titles if isinstance(t, str)
            and (" ".join(t.split()) == "Quit" or " ".join(t.split()).startswith("Quit "))]
    return hits[0] if len(hits) == 1 else None


def _gone(pid, wait, kill, sleep, clock) -> bool:
    """Whether the pid ends within `wait` seconds (pid_runs, read every QUIT_POLL seconds)."""
    end = clock() + wait
    while pid_runs(pid, kill):
        if clock() >= end:
            return False
        sleep(QUIT_POLL)
    return True


def quit_whatsapp(pid, wait=15.0, press=None, items=None, kill=os.kill, pid_of=None,
                  sleep=time.sleep, clock=time.monotonic) -> str:
    """Quit this user's WhatsApp (pid): press WhatsApp > QUIT_TITLE by AX (press_menu_bar; when
    that item is not there, the one quit item the app menu reads, pick_quit_title), then wait
    up to `wait` seconds for the pid to end. Still running: SIGTERM, only while the pid is
    still WhatsApp's own in this user (pid_of, whatsapp_pid), then the same wait again.
    "ok" (ended after the menu item), "sigterm" (ended after the SIGTERM) or "quit_failed".
    The quit wait runs whatever the press answered: SIGTERM never comes before it. press,
    items, kill, pid_of, sleep and clock are seams for the tests."""
    press = press or press_menu_bar
    items = items or menu_bar_items
    pid_of = pid_of or whatsapp_pid
    try:
        if press(pid, APP_MENU, QUIT_TITLE) == "no_item":
            title = pick_quit_title(items(pid, APP_MENU))
            if title is not None:
                press(pid, APP_MENU, title)
    except Exception:  # noqa: BLE001  the wait, then SIGTERM, still run
        pass
    if _gone(pid, wait, kill, sleep, clock):
        return "ok"
    try:
        if pid_of() != pid:
            return "quit_failed"  # the pid is no longer WhatsApp's own: never signalled
        kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        return "ok"
    except Exception:  # noqa: BLE001
        return "quit_failed"
    return "sigterm" if _gone(pid, wait, kill, sleep, clock) else "quit_failed"


def close_window(pid) -> str:
    """The test switch close_window (a dry job's only): AXPress on WhatsApp's main window's
    AXCloseButton, so the next look finds no window. Reads and presses by AX only. "ok",
    "no_window", "no_button", "failed", "no_accessibility"."""
    cf, _ = _libs()
    if not trusted():
        return "no_accessibility"
    with App(pid) as app:
        err, win = copy_attr(app.el, "AXMainWindow")
        if err != AX_OK or not win:
            return "no_window"
        try:
            err, btn = copy_attr(win, "AXCloseButton")
            if err != AX_OK or not btn:
                return "no_button"
            try:
                return "ok" if _perform_named(btn, "AXPress") == AX_OK else "failed"
            finally:
                cf.CFRelease(btn)
        finally:
            cf.CFRelease(win)
