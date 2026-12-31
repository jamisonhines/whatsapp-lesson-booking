"""Accessibility (AX) access to WhatsApp, and the header check that gates every send.

Promoted from the probe's ax.py. The sender reads the AX tree in this process (axnative),
under the Lessons Sender app's own Accessibility grant. The tree is read into
memory and reduced to booleans and fixed codes; it is never written out, because it holds chat
names and message text.
"""
from __future__ import annotations

import math
import re
import time
import unicodedata

from . import axnative, group_walk

TEXT_ROLES = ("AXTextArea", "AXTextField")
# The compose row's Send button. WhatsApp's own strings hold both; labels are compared after
# _norm, since every WhatsApp string starts with U+200E (round 7).
SEND_LABELS = ("Send", "Send message")
# And its AXIdentifier, compared exactly: the live send of 2026-10-23 17:01 pressed the button
# carrying it. A Send-labelled button without it is not pressed (send_button_not_found).
SEND_ID = "ChatBar_SendButton"
MAX_ELEMENTS = 4000

RECOVER_WAIT = (3, 5)
RECOVERY_CODES = ("open_main", "open_main_failed", "reopen", "reopen_failed", "retry",
                  "reopen_front", "reopen_front_failed")


def snapshot(limit: int = MAX_ELEMENTS, native=None, sleep=time.sleep, recover=True) -> dict:
    """Reads every WhatsApp window in this session, in this process (see axnative).

    Recovery without anyone at the Mac's screen: when WhatsApp gives no window, does not
    answer (cannot_complete: busy or napping in a switched-out session), or gives a blind tree
    (is_blind: no AXWindow at all, or the element cap reached), ask it to reopen its window in
    the background and read again, then once more after a longer wait. A WhatsApp that read but
    showed no window (or a blind tree) is first asked through its own menu item WhatsApp >
    "Open main window" (axnative.open_main_window, 2026-12-23: minimized and hidden on the Air,
    the background reopen left it with no window at all, and that press brought it back), only
    when the read holds no AXWindow (a window cut off by the element cap is never asked to open
    another); the background reopen runs when the press was not made or could not be. Before that last read,
    a WhatsApp that read but still showed no window (or a blind tree) is asked to reopen and
    come forward (reopen_front): its window may be on another desktop, behind a full-screen app,
    where AX does not list it and the background reopen does not reach (2026-12-20). A busy app
    is only read again. A tree still blind after that is marked `blind` and is never read by the
    sender (ax_blind). A missing Accessibility grant is not retried: only a person can grant it.
    Only a send or dry run reads the screen, and it puts the app that was in front back.
    recover False (a spare Mac's relaunch wait, and a dry run with the test switch
    hard_recovery): one read, none of the reopens above; a blind tree is still marked blind.
    """
    native = native or axnative
    recovery = []
    try:
        pid = native.whatsapp_pid()
        if pid is None:
            return {"ok": False, "error": "no_process", "recovery": recovery}
        snap = native.snapshot_once(pid, limit)
        for wait in (RECOVER_WAIT if recover else ()):
            stuck = (not snap.get("ok") and snap.get("error") in native.RETRYABLE) or \
                    (snap.get("ok") and not snap.get("windows")) or is_blind(snap, limit)
            if not stuck:
                break
            if not recovery:
                if snap.get("ok") and not any(isinstance(e, dict) and e.get("role") == "AXWindow"
                                              for e in snap.get("elements") or []):
                    if native.open_main_window(pid):
                        recovery.append("open_main")
                    else:
                        recovery.append("open_main_failed")
                        recovery.append("reopen" if native.reopen() else "reopen_failed")
                else:
                    recovery.append("reopen" if native.reopen() else "reopen_failed")
            elif snap.get("ok"):
                recovery.append("reopen_front" if native.reopen_front() else "reopen_front_failed")
            else:
                recovery.append("retry")
            sleep(wait)
            snap = native.snapshot_once(pid, limit)
    except Exception as e:  # noqa: BLE001  ctypes or pgrep failure: a fixed code, never a send
        return {"ok": False, "error": "ax_exception", "exc": type(e).__name__,
                "recovery": recovery}
    snap["recovery"] = recovery
    if is_blind(snap, limit):
        snap["blind"] = True  # still blind after the recovery: the sender stops on it (ax_blind)
    return snap


def is_blind(snap, limit: int = MAX_ELEMENTS) -> bool:
    """A snapshot that read, yet measured nothing (D-2026-10-26-16, D-2026-10-26-18): it holds
    no element whose role is AXWindow (an empty window list, or a list of menu-type elements),
    or it stopped at the element cap. Only a snapshot that read (`ok`) can be blind; a failed one
    keeps its own error code. Never raises."""
    if not isinstance(snap, dict) or not snap.get("ok"):
        return False
    els = snap.get("elements")
    els = els if isinstance(els, list) else []
    if snap.get("truncated") is True or len(els) >= limit:
        return True
    return not any(isinstance(e, dict) and e.get("role") == "AXWindow" for e in els)


def press_button(path, label: str, native=None) -> str:
    native = native or axnative

    def is_label(desc, title, identifier):
        return identifier == SEND_ID and any(isinstance(s, str) and _norm(s) == label
                                             for s in (desc, title))
    try:
        pid = native.whatsapp_pid()
        if pid is None:
            return "no_process"
        err = native.press_path(pid, path, is_label)
    except Exception:  # noqa: BLE001
        return "press_failed"
    return err if err in ("ok", "no_process", "not_button", "label_changed", "press_failed",
                          "no_accessibility") else "press_failed"


# WhatsApp left inside a community (2026-12-23, the Air, 27.1.19): the chat list is replaced by
# the community's own list, and the left pane's header holds WhatsApp's own "Chats" back button
# at its far left (measured [0, 53] 34x38 in a window at [0, 25]); the chat list's header has an
# AXHeading "Chats" there instead. Pressing that button (AXPress) went back to the chat list.
CHATS_BACK = "Chats"
BACK_MAX_DX = 12      # its left edge, from the window's left edge
BACK_MAX_DY = 80      # its top, below the window's top
BACK_MAX_SIDE = 60    # its width and height


def chats_back(snap):
    """The path of WhatsApp's "Chats" back button when the window shows a community instead of
    the chat list, else None. Exactly one AXButton whose whole label (title or description,
    _norm) is "Chats", no bigger than BACK_MAX_SIDE either way, its left edge within
    BACK_MAX_DX of its window's left edge and its top within BACK_MAX_DY below the window's
    top; and no AXHeading reading "Chats" (the chat list is already showing). A blind or
    unreadable snapshot, or anything else, is None: nothing is pressed."""
    if not isinstance(snap, dict) or not snap.get("ok") or snap.get("blind") is True:
        return None
    els = snap.get("elements")
    if not isinstance(els, list):
        return None
    els = [e for e in els if isinstance(e, dict)]

    def says(e):
        return any(isinstance(e.get(f), str) and _norm(e[f]) == CHATS_BACK
                   for f in ("title", "desc"))
    if any(e.get("role") == "AXHeading" and says(e) for e in els):
        return None
    hits = [e for e in els if e.get("role") == "AXButton" and says(e)]
    if len(hits) != 1:
        return None
    b, p = _box(hits[0]), _index_path(hits[0].get("path"))
    if b is None or p is None or len(p) < 2:
        return None
    wins = [e for e in els if e.get("role") == "AXWindow" and _index_path(e.get("path")) == p[:1]]
    w = _box(wins[0]) if len(wins) == 1 else None
    if w is None:
        return None
    x, y, bw, bh = b
    return list(p) if (0 <= x - w[0] <= BACK_MAX_DX and 0 <= y - w[1] <= BACK_MAX_DY
                       and 0 < bw <= BACK_MAX_SIDE and 0 < bh <= BACK_MAX_SIDE) else None


def press_back(path, native=None) -> str:
    """AXPress on the "Chats" back button chats_back found, after re-reading it: still an
    AXButton whose whole label is "Chats" (axnative.press_path). Codes as press_button."""
    native = native or axnative

    def is_label(desc, title, identifier):
        return any(isinstance(s, str) and _norm(s) == CHATS_BACK for s in (desc, title))
    try:
        pid = native.whatsapp_pid()
        if pid is None:
            return "no_process"
        err = native.press_path(pid, path, is_label)
    except Exception:  # noqa: BLE001
        return "press_failed"
    return err if err in ("ok", "no_process", "not_button", "label_changed", "press_failed",
                          "no_accessibility", "path_gone") else "press_failed"


# WhatsApp's chat list left scrolled down (2026-12-28, the Air, 27.1.19): the left pane's
# AXGroup described "List of chats" [0, 25] 414x875 held only older chats, so the recipient's
# row was not rendered (row_not_found). It offers AXScrollUpByPage; that action, twice, brought
# the list back to the top and the row was found. It offers AXScrollDownByPage too, which
# renders the older chats below.
CHATS_LIST = "List of chats"
SCROLL_UP = "AXScrollUpByPage"
SCROLL_DOWN = "AXScrollDownByPage"


def chats_list(snap):
    """The path of WhatsApp's chat list (exactly one AXGroup whose whole description, _norm,
    is "List of chats"), else None. A blind or unreadable snapshot, two of them, or anything
    else is None: nothing is scrolled."""
    if not isinstance(snap, dict) or not snap.get("ok") or snap.get("blind") is True:
        return None
    els = snap.get("elements")
    if not isinstance(els, list):
        return None
    hits = [e for e in els if isinstance(e, dict) and e.get("role") == "AXGroup"
            and isinstance(e.get("desc"), str) and _norm(e["desc"]) == CHATS_LIST]
    if len(hits) != 1:
        return None
    p = _index_path(hits[0].get("path"))
    return list(p) if p is not None and len(p) >= 2 else None


SEARCH_RESULTS = "Search results"


def search_results(snap):
    """The path of the group WhatsApp draws while its chat list is searched (exactly one AXGroup
    whose whole description, _norm, is "Search results"; measured on 26.49, 2026-12-29: it takes
    the chat list's old path and frame, and "List of chats" stays in the tree, hidden, at a new
    path), else None. A blind or unreadable snapshot, two of them, or anything else is None."""
    if not isinstance(snap, dict) or not snap.get("ok") or snap.get("blind") is True:
        return None
    els = snap.get("elements")
    if not isinstance(els, list):
        return None
    hits = [e for e in els if isinstance(e, dict) and e.get("role") == "AXGroup"
            and isinstance(e.get("desc"), str) and _norm(e["desc"]) == SEARCH_RESULTS]
    if len(hits) != 1:
        return None
    p = _index_path(hits[0].get("path"))
    return list(p) if p is not None and len(p) >= 2 else None


def _usable_els(snap):
    """The element dicts of a snapshot that read and is not blind, else None."""
    if not isinstance(snap, dict) or not snap.get("ok") or snap.get("blind") is True:
        return None
    els = snap.get("elements")
    return [e for e in els if isinstance(e, dict)] if isinstance(els, list) else None


def stray_sheet(snap):
    """The path of a sheet left open over WhatsApp's window (the New chat sheet, Task 6): the
    one sheet or dialog on screen (group_walk.sheets), and it is an AXSheet inside an AXWindow.
    None when there is none, more than one, a dialog, one outside a window, or a blind or
    unreadable snapshot. How it closes (AXCancel, or sheet_close) the sender decides."""
    els = _usable_els(snap)
    if els is None:
        return None
    sh = group_walk.sheets(els)
    if len(sh) != 1 or sh[0].get("role") != "AXSheet":
        return None
    p = _index_path(sh[0].get("path"))
    if p is None or len(p) < 2:
        return None
    win = [e for e in els if e.get("role") == "AXWindow" and _index_path(e.get("path")) == p[:1]]
    return list(p) if len(win) == 1 else None


def sheet_close(snap, sheet):
    """(path, "ok") of the one close button in the header of the sheet at `sheet`
    (group_walk.header: the AXButtons sharing the sheet's search field's parent and wholly
    above it; group_walk's sheet_close words), else (None, code): header_unknown when the
    header cannot be told, control_not_found or control_ambiguous."""
    els = _usable_els(snap)
    sh = [e for e in els or () if _index_path(e.get("path")) == tuple(sheet or ())]
    if len(sh) != 1:
        return None, "header_unknown"
    field, head = group_walk.header(els, sh[0])
    if field is None:
        return None, "header_unknown"
    e, code = group_walk.find(head, "sheet_close")
    p = _index_path(e.get("path")) if e is not None else None
    return (list(p), "ok") if p is not None else (None, code)


# WhatsApp 26.49's Tab Bar (2026-12-29, the Air, R10): an AXGroup labelled "Tab Bar" at the
# bottom of the window holding five AXRadioButtons (Updates, Calls, Communities, Chats,
# Settings). After a relaunch it opened on Updates with no "List of chats"; AXPress on the
# Chats one brought the chat list back.
TAB_BAR = "Tab Bar"
CHATS_TAB = "Chats"


def _says(e, word) -> bool:
    return any(isinstance(e.get(f), str) and _norm(e[f]) == word for f in ("title", "desc"))


def _tab_bars(els) -> list:
    return [e for e in els if e.get("role") == "AXGroup" and _says(e, TAB_BAR)]


def tab_bar(snap) -> bool:
    """True when the snapshot holds any AXGroup labelled "Tab Bar" (whole title or
    description, _norm)."""
    els = _usable_els(snap)
    return bool(els and _tab_bars(els))


def chats_tab(snap):
    """The path of the Tab Bar's Chats button: exactly one AXGroup labelled "Tab Bar" holding
    exactly one AXRadioButton labelled "Chats" (whole title or description, _norm), else None.
    A blind or unreadable snapshot is None: nothing is pressed."""
    els = _usable_els(snap)
    bars = _tab_bars(els) if els else []
    bp = _index_path(bars[0].get("path")) if len(bars) == 1 else None
    if bp is None:
        return None
    hits = [e for e in els if e.get("role") == "AXRadioButton" and _says(e, CHATS_TAB)
            and (_index_path(e.get("path")) or ())[:len(bp)] == bp]
    p = _index_path(hits[0].get("path")) if len(hits) == 1 else None
    return list(p) if p is not None else None


def desc_label(snap, path):
    """The description of the element at path, _norm'd, for ops.perform's live re-check of
    the same element (as a reply's bubble), or None when it has none: the role check alone."""
    els = _usable_els(snap) or []
    hit = [e for e in els if _index_path(e.get("path")) == tuple(path or ())]
    d = hit[0].get("desc") if len(hit) == 1 else None
    return _norm(d) if isinstance(d, str) and _norm(d) else None


def list_view(snap, path) -> tuple:
    """What the chat list at path shows: (path, role, frame, labels) of every element under it
    in the snapshot, in order. Held in memory only, to tell whether a page scroll moved the
    list (an unchanged view is its top or bottom); never recorded."""
    if not isinstance(snap, dict) or not isinstance(snap.get("elements"), list):
        return ()
    p = tuple(path)
    out = []
    for e in snap["elements"]:
        if not isinstance(e, dict):
            continue
        q = _index_path(e.get("path"))
        if q is None or len(q) <= len(p) or q[:len(p)] != p:
            continue
        out.append((q, e.get("role"), _box(e), tuple(_labels(e))))
    return tuple(out)


# The main window's chat-list search box (reach any chat, Tasks 3 and 3b). On WhatsApp 26.49.75
# (both Macs, measured 2026-12-29) it is an AXStaticText described "Search" (with WhatsApp's
# direction mark; its subrole AXSearchField is read live, the snapshot does not carry it), in the
# sidebar's nav bar, outside the "List of chats" group's subtree but inside its frame (the group
# spans the whole sidebar). A text field (group_walk.TEXT_FIELDS) is still taken too: named by its
# own labels (group_walk.SEARCH_LABEL), or, while empty, by its whole description in
# SEARCH_DESCS_MAIN, or, once the sender typed into it, by holding exactly that text. An
# AXStaticText is named only by its whole description (_norm, casefolded) in SEARCH_DESCS_MAIN.
SEARCH_DESCS_MAIN = ("search", "search or start a new chat", "search or start new chat")
SEARCH_EDGE_TOL = 2  # px the box may pass the list's left or right edge
SEARCH_TOP_BAND = 160  # px under the list's top the box's top must be above, when no row shows
SEARCH_TEXT_ROLE = "AXStaticText"


def _search_desc(e) -> bool:
    d = e.get("desc")
    return isinstance(d, str) and _norm(d).casefold() in SEARCH_DESCS_MAIN


def _search_named(e, typed=None) -> bool:
    if e.get("role") == SEARCH_TEXT_ROLE:
        return _search_desc(e)
    if typed and e.get("value") == typed:
        return True
    if any(re.search(group_walk.SEARCH_LABEL, t) for t in group_walk.own_labels(e)):
        return True
    return e.get("value") == "" and _search_desc(e)


def _search_like(e) -> bool:
    """Shaped as a search box whatever it holds: a text field (group_walk.TEXT_FIELDS), or an
    AXStaticText described search (_search_desc). list_rows never counts one."""
    return e.get("role") in group_walk.TEXT_FIELDS or (
        e.get("role") == SEARCH_TEXT_ROLE and _search_desc(e))


def _rows_top(by_path, lp):
    """The top of the highest row-shaped element (_row_shaped) under the list at lp, or None."""
    tops = [_box(e)[1] for q, e in by_path.items() if len(q) > len(lp) and q[:len(lp)] == lp
            and not _search_like(e) and _row_shaped(e, by_path)]
    return min(tops) if tops else None


def chat_search_field(snap, typed=None):
    """(path, "ok") for exactly one search box: a text field (group_walk.TEXT_FIELDS) or an
    AXStaticText, named search (_search_named; with `typed`, the text the sender typed, also a
    text field holding exactly it), in no sheet or dialog (group_walk.sheets), in the same window
    as the one chat list (chats_list) but not inside the list's subtree, horizontally within the
    list's frame (SEARCH_EDGE_TOL), its top above the top of the list's first row-shaped element
    (_rows_top), or, when no row shows, above the list's top plus SEARCH_TOP_BAND. Else (None,
    "search_field_not_found" | "search_field_ambiguous"). Decided by structure, geometry and
    WhatsApp's own words; never by a chat's name, so the compose box (on the conversation side,
    beside the list) is never it."""
    lst = chats_list(snap)
    if lst is None:
        return None, "search_field_not_found"
    els = [e for e in snap["elements"] if isinstance(e, dict)]
    lp = tuple(lst)
    by_path = {}
    for e in els:
        q = _index_path(e.get("path"))
        if q is not None:
            by_path.setdefault(q, e)
    lb = next((_box(e) for e in els if e.get("role") == "AXGroup"
               and _index_path(e.get("path")) == lp), None)
    if lb is None:
        return None, "search_field_not_found"
    # The text-field arm is kept for a WhatsApp that draws the box as a text field; on 26.49 it
    # cannot reach an action: every action re-reads the element and refuses anything but an
    # AXStaticText with subrole AXSearchField (axnative.search_box_live: search_field_changed).
    top = _rows_top(by_path, lp)
    line = top if top is not None else lb[1] + SEARCH_TOP_BAND
    sheets = [s for s in (_index_path(x.get("path")) for x in group_walk.sheets(els)) if s]
    hits = []
    for e in els:
        p, b = _index_path(e.get("path")), _box(e)
        if e.get("role") not in group_walk.TEXT_FIELDS + (SEARCH_TEXT_ROLE,) or p is None \
                or b is None or p[0] != lp[0] or p[:len(lp)] == lp:
            continue
        if any(len(p) > len(s) and p[:len(s)] == s for s in sheets):
            continue
        x, y, w, h = b
        if not (lb[0] - SEARCH_EDGE_TOL <= x and x + w <= lb[0] + lb[2] + SEARCH_EDGE_TOL
                and y < line):
            continue
        if _search_named(e, typed):
            hits.append(list(p))
    if len(hits) == 1:
        return hits[0], "ok"
    return None, "search_field_ambiguous" if hits else "search_field_not_found"


def list_rows(snap, path, header_name: str, digits: str | None = None) -> tuple:
    """(rows, header_rows) of the chat list at path, counts only: rows, the row-shaped
    elements under it (_row_shaped, the measured row); header_rows, those of them that carry
    the header rule themselves or in an element under them. A search box (_search_like) is
    never a row nor a carrier, even while it holds the header name. (0, 0) when unreadable."""
    if not isinstance(snap, dict) or not snap.get("ok") or not isinstance(snap.get("elements"),
                                                                          list):
        return 0, 0
    els = [e for e in snap["elements"] if isinstance(e, dict)]
    by_path = {}
    for e in els:
        q = _index_path(e.get("path"))
        if q is not None:
            by_path.setdefault(q, e)
    p = tuple(path)
    under = [(q, e) for q, e in by_path.items() if len(q) > len(p) and q[:len(p)] == p
             and not _search_like(e)]
    carriers = [q for q, e in under
                if any(is_header_label(lab, header_name, digits) for lab in _labels(e))]
    found = [q for q, e in under if _row_shaped(e, by_path)]
    hit = [q for q in found if any(c[:len(q)] == q for c in carriers)]
    return len(found), len(hit)


# A chat-list row whose labels say it holds unread messages (Task 5, ruling R8): opening that
# chat marks them read, and the instructor could miss a client's message.
UNREAD = re.compile(r"\bunread\b", re.IGNORECASE)
# other_row's guards (final review I2): a row whose own label is exactly this (_norm,
# casefolded) is WhatsApp's Archived entry, which changes the sidebar when pressed; a chat row
# as measured on 26.49 carries three labels on and under it, so fewer than OTHER_MIN_LABELS
# is not a chat row.
ARCHIVED = "archived"
OTHER_MIN_LABELS = 2


def other_row(snap, header_name: str, digits: str | None = None) -> tuple:
    """(path, label) of the chat to open before the recipient's chat is opened again (_reopen,
    Task 5): the topmost row-shaped element (_row_shaped) of the one "List of chats"
    (chats_list) that has no row-shaped ancestor under the list, shows on screen (its frame
    inside the list's), carries nothing of the header rule and shows no unread mark (UNREAD),
    itself or in any element under it, has a label of its own that is not WhatsApp's Archived
    entry (ARCHIVED) and carries at least OTHER_MIN_LABELS non-empty labels on and under it.
    label: its first non-empty label (_labels), what the row press's live re-check holds the
    row to. Never the search box.
    (None, None) when no row qualifies or the snapshot cannot be read."""
    lst = chats_list(snap)
    if lst is None:
        return None, None
    by_path = {}
    for e in snap["elements"]:
        q = _index_path(e.get("path")) if isinstance(e, dict) else None
        if q is not None:
            by_path.setdefault(q, e)
    lp = tuple(lst)
    lb = _box(by_path.get(lp, {}))
    if lb is None:
        return None, None
    rows = [q for q, e in by_path.items() if len(q) > len(lp) and q[:len(lp)] == lp
            and not _search_like(e) and _row_shaped(e, by_path)]
    picks = []
    for q in rows:
        if any(len(r) < len(q) and q[:len(r)] == r for r in rows):
            continue  # inside another row: that row is the one judged
        e, (_, y, _, h) = by_path[q], _box(by_path[q])
        if y < lb[1] or y + h > lb[1] + lb[3]:
            continue
        labels = [lab for p, u in by_path.items() if p[:len(q)] == q for lab in _labels(u)]
        if any(is_header_label(lab, header_name, digits) or UNREAD.search(lab)
               for lab in labels):
            continue
        own = [lab for lab in _labels(e) if lab]
        if not own or any(lab.casefold() == ARCHIVED for lab in own):
            continue
        if sum(1 for lab in labels if lab) < OTHER_MIN_LABELS:
            continue
        picks.append((y, q, own[0]))
    if not picks:
        return None, None
    _, q, label = min(picks)
    return list(q), label


SEARCH_FAIL = "search_failed"  # no WhatsApp, no grant, an exception or a code outside the set
SEARCH_CODES = tuple(dict.fromkeys(axnative.SEARCH_OPEN_CODES + axnative.SEARCH_TYPE_CODES
                                   + axnative.SEARCH_CANCEL_CODES + (SEARCH_FAIL,)))


def open_search(path, native=None) -> str:
    """Open the chat-list search box at path (axnative.open_search): press, then the box
    proven focused. axnative.SEARCH_OPEN_CODES, else search_failed."""
    native = native or axnative
    return _native_call(native, lambda pid: native.open_search(pid, list(path)),
                        axnative.SEARCH_OPEN_CODES, SEARCH_FAIL)


def type_search(path, text: str, native=None) -> str:
    """Type text into the focused search box at path (axnative.type_search: one key per
    character, focus re-proven before each, then the box holds exactly text).
    axnative.SEARCH_TYPE_CODES, else search_failed."""
    native = native or axnative
    return _native_call(native, lambda pid: native.type_search(pid, list(path), text),
                        axnative.SEARCH_TYPE_CODES, SEARCH_FAIL)


def cancel_search(path, native=None) -> str:
    """Clear the search box at path (axnative.cancel_search: AXCancel, then the box proven
    empty and unfocused). axnative.SEARCH_CANCEL_CODES, else search_failed."""
    native = native or axnative
    return _native_call(native, lambda pid: native.cancel_search(pid, list(path)),
                        axnative.SEARCH_CANCEL_CODES, SEARCH_FAIL)


SET_CODES = ("ok", "no_accessibility", "path_gone", "not_text_box", "box_changed", "set_failed",
             "bad_how")


def set_text(path, text: str, before, how: str, native=None) -> str:
    """Fill (or clear) the compose box at path by AX. before(current value) must hold at the
    moment of writing, re-read from the live tree."""
    native = native or axnative
    try:
        pid = native.whatsapp_pid()
        if pid is None:
            return "no_process"
        out = native.set_text(pid, path, text, before, how)
    except Exception:  # noqa: BLE001
        return "set_failed"
    return out if out in SET_CODES else "set_failed"


WAKE_CODES = ("ok", "no_accessibility", "path_gone", "not_text_box", "box_changed",
              "focus_failed", "box_not_focused", "keys_failed")


def wake(path, text: str, native=None):
    """(code, how): make WhatsApp's own draft match the box after an AX write (see
    axnative.wake_element). When re-read, the box must hold exactly `text`, or, for text "",
    be empty by box_state (a cleared UIKit box has no string at all). Exact: no difference is
    proven to be one WhatsApp makes in the box (I2)."""
    native = native or axnative

    def check(b):
        if text == "":
            return box_state(b) == "empty"
        return isinstance(b.get("value"), str) and b["value"] == text
    try:
        pid = native.whatsapp_pid()
        if pid is None:
            return "no_process", None
        code, how = native.wake_box(pid, path, check)
    except Exception:  # noqa: BLE001
        return "keys_failed", None
    return (code if code in WAKE_CODES else "keys_failed",
            how if how in ("focused", "pressed_box") else None)


# no_switch: the row action's AX call returned ok and the conversation did not change (what
# the S6 run s3 could not say). The sender sets it, never the native side.
ROW_CODES = ("ok", "no_accessibility", "path_gone", "row_changed", "row_not_pressable",
             "press_failed", "select_failed", "no_level", "not_row_role", "no_action",
             "not_settable", "bad_how", "no_switch")


FRONT_CODES = ("ok", "no_accessibility", "no_process", "raise_failed", "no_window")


def make_frontmost(native=None):
    """(code, used, front_after) of the ladder's `frontmost` rung (axnative.make_frontmost);
    anything the native side gives that is not a known value becomes front_failed."""
    native = native or axnative
    try:
        pid = native.whatsapp_pid()
        if pid is None:
            return "no_process", None, False
        code, used, front = native.make_frontmost(pid)
    except Exception:  # noqa: BLE001
        return "front_failed", None, False
    if code not in FRONT_CODES or used not in ("frontmost", "raise", None):
        return "front_failed", None, False
    return code, used, front is True


def front_app(native=None):
    """The pid of the app in front (axnative.front_pid), or None when it cannot be read; a read
    that raises is None too."""
    native = native or axnative
    try:
        pid = native.front_pid()
    except Exception:  # noqa: BLE001
        return None
    return pid if isinstance(pid, int) and not isinstance(pid, bool) and pid > 0 else None


def app_runs(pid, native=None) -> bool:
    """Whether the app with this pid still runs; True when that cannot be told (the restore
    then fails by its own call)."""
    native = native or axnative
    try:
        return native.pid_runs(pid) is not False
    except Exception:  # noqa: BLE001
        return True


def restore_front(pid, native=None) -> bool:
    """AXFrontmost = true on that app (axnative.bring_front): True only when AX answers OK."""
    native = native or axnative
    try:
        return native.bring_front(pid) is True
    except Exception:  # noqa: BLE001
        return False


def _row_target(header_name, digits):
    return lambda el: any(is_header_label(l, header_name, digits) for l in _labels(el))


def row_act(path, header_name: str, digits, how: str, level: int, native=None) -> str:
    """One level of the ladder's `press` or `select` rung (axnative.row_act), held to the
    header rule; a code outside ROW_CODES becomes press_failed."""
    native = native or axnative
    try:
        pid = native.whatsapp_pid()
        if pid is None:
            return "no_process"
        code = native.row_act(pid, path, _row_target(header_name, digits), how, level)
    except Exception:  # noqa: BLE001
        return "press_failed"
    return code if code in ROW_CODES and code != "no_switch" else "press_failed"


SELECT_CODES = ("ok", "no_accessibility", "no_process", "path_gone", "row_changed",
                "no_container", "set_failed")


def select_child(path, header_name: str, digits, native=None):
    """(code, attribute, level) of the ladder's `selected_children` rung
    (axnative.select_child); unknown values become select_failed."""
    native = native or axnative
    try:
        pid = native.whatsapp_pid()
        if pid is None:
            return "no_process", None, None
        code, name, level = native.select_child(pid, path, _row_target(header_name, digits))
    except Exception:  # noqa: BLE001
        return "select_failed", None, None
    if code not in SELECT_CODES or name not in axnative.SELECT_ATTRS + (None,) \
            or not (level is None or (isinstance(level, int) and not isinstance(level, bool))):
        return "select_failed", None, None
    return code, name, level


CLICK_CODES = ("ok", "no_accessibility", "no_process", "path_gone", "no_path", "row_changed",
               "no_window_frame", "no_frame", "too_small", "outside_window", "row_moved",
               "event_failed")


def click_row(path, header_name: str, digits, native=None):
    """(code, level) of the ladder's `click` rung (axnative.click_row); unknown values
    become click_failed."""
    native = native or axnative
    try:
        pid = native.whatsapp_pid()
        if pid is None:
            return "no_process", None
        code, level = native.click_row(pid, path, _row_target(header_name, digits))
    except Exception:  # noqa: BLE001
        return "click_failed", None
    if code not in CLICK_CODES or not (level is None or (isinstance(level, int)
                                                         and not isinstance(level, bool))):
        return "click_failed", None
    return code, level


SHAPE_LIST_KEYS = {"AXSelectedChildren": "selected_children", "AXSelectedRows": "selected_rows",
                   "AXRows": "rows"}
SHAPE_BOXES = 8
# Search-field round, turn 1: each window's frame, and per text box its ancestor role chain up
# to the window, so a search field can be told from a compose box by where it sits. The chain
# cap is the walker's own depth limit, so a chain read from a snapshot is never cut short.
SHAPE_WINDOWS = 4
SHAPE_CHAIN = axnative.MAX_DEPTH
# A box's `window` is its window's path index, relayed only up to this bound (the board's
# DIAG_WINDOW_MAX); past it the index is null, never a missing key.
SHAPE_WINDOW_INDEX_MAX = 15
# The AX roles and subroles a shape may name: Apple's role and subrole constants
# (HIServices AXRoleConstants.h) plus AXLink and AXWebArea. A fixed set, not a pattern: a
# pattern cannot tell AXGroup from an all-letter word that happens to start with AX. Anything
# else reads "other". The board's diag fence holds the same sets (DIAG_ROLES, DIAG_SUBROLES).
AX_ROLES = (
    "AXApplication", "AXSystemWide", "AXWindow", "AXSheet", "AXDrawer", "AXGrowArea", "AXImage",
    "AXUnknown", "AXButton", "AXRadioButton", "AXCheckBox", "AXPopUpButton", "AXMenuButton",
    "AXTabGroup", "AXTable", "AXColumn", "AXRow", "AXOutline", "AXBrowser", "AXScrollArea",
    "AXScrollBar", "AXRadioGroup", "AXList", "AXGroup", "AXValueIndicator", "AXComboBox",
    "AXSlider", "AXIncrementor", "AXBusyIndicator", "AXProgressIndicator",
    "AXRelevanceIndicator", "AXToolbar", "AXDisclosureTriangle", "AXTextField", "AXTextArea",
    "AXStaticText", "AXHeading", "AXMenuBar", "AXMenuBarItem", "AXMenu", "AXMenuItem",
    "AXSplitGroup", "AXSplitter", "AXColorWell", "AXTimeField", "AXDateField", "AXHelpTag",
    "AXMatte", "AXDockItem", "AXRuler", "AXRulerMarker", "AXGrid", "AXLevelIndicator", "AXCell",
    "AXLayoutArea", "AXLayoutItem", "AXHandle", "AXPopover", "AXLink", "AXWebArea")
AX_SUBROLES = (
    "AXCloseButton", "AXMinimizeButton", "AXZoomButton", "AXToolbarButton",
    "AXFullScreenButton", "AXSecureTextField", "AXTableRow", "AXOutlineRow", "AXUnknown",
    "AXStandardWindow", "AXDialog", "AXSystemDialog", "AXFloatingWindow",
    "AXSystemFloatingWindow", "AXDecorative", "AXIncrementArrow", "AXDecrementArrow",
    "AXIncrementPage", "AXDecrementPage", "AXSortButton", "AXSearchField", "AXTimeline",
    "AXRatingIndicator", "AXContentList", "AXDefinitionList", "AXDescriptionList", "AXToggle",
    "AXSwitch", "AXApplicationDockItem", "AXDocumentDockItem", "AXFolderDockItem",
    "AXMinimizedWindowDockItem", "AXURLDockItem", "AXDockExtraDockItem", "AXTrashDockItem",
    "AXSeparatorDockItem", "AXProcessSwitcherList", "AXTabButton")


def _ax_name(s):
    """An action name, recorded only when it is shaped like one (^AX[A-Za-z]{1,40}$). Roles
    and subroles never use this: they are a fixed set (_ax_role, _ax_subrole)."""
    return s if isinstance(s, str) and _ROLE.fullmatch(s) else None


def _int_frame(f):
    """Four rounded ints, or None for anything that is not four finite numbers."""
    try:
        vals = [float(v) for v in f]
    except (TypeError, ValueError):
        return None
    if len(vals) != 4 or not all(math.isfinite(v) for v in vals):
        return None
    return [int(round(v)) for v in vals]


def _flag(v):
    return v is True


def _shape_level(raw):
    if not isinstance(raw, dict) or not isinstance(raw.get("level"), int) \
            or isinstance(raw.get("level"), bool):
        return None
    if raw.get("gone") is True:
        return {"level": raw["level"], "gone": True}
    lists = raw.get("lists") if isinstance(raw.get("lists"), dict) else {}
    out = {"level": raw["level"], "role": _ax_role(raw.get("role")),
           "actions": [a for a in (raw.get("actions") or []) if _ax_name(a)][:12]
           if isinstance(raw.get("actions"), list) else [],
           "selected_settable": _flag(raw.get("selected_settable")),
           "frame": _int_frame(raw.get("frame"))}
    for name, key in SHAPE_LIST_KEYS.items():
        v = lists.get(name) if isinstance(lists.get(name), dict) else {}
        out[key] = {"present": _flag(v.get("present")), "settable": _flag(v.get("settable"))}
    return out


def snap_shape(snap: dict) -> dict:
    """The snapshot's part of the shape block: element and window counts, whether the app
    reads back frontmost, and a census of the text boxes (role, rounded frame, focused, and
    whether the value is a non-empty string; never the value)."""
    els = snap.get("elements", []) if snap.get("ok") else []
    boxes = [e for e in els if e.get("role") in TEXT_ROLES]
    windows = snap.get("windows") if snap.get("ok") else 0
    return {"elements": len(els),
            "windows": windows if isinstance(windows, int) and not isinstance(windows, bool) else 0,
            "frontmost": _flag(snap.get("frontmost")),
            "text_boxes": {"count": len(boxes), "boxes": [
                {"role": _ax_role(b.get("role")),
                 "frame": _int_frame(list(b.get("pos") or []) + list(b.get("size") or [])),
                 "focused": _flag(b.get("focused")),
                 "has_value": isinstance(b.get("value"), str) and b["value"] != ""}
                for b in boxes[:SHAPE_BOXES]]}}


def _ax_role(s):
    """A role from AX_ROLES, whole, else "other": the one rule for every role the sender
    writes (shape levels, text boxes, box ancestry). An unrecognised role arrives as "other",
    present, so it never reads like no role at all; the board's fence relays "other" and
    drops anything else (handoff.DIAG_ROLES)."""
    return s if isinstance(s, str) and s in AX_ROLES else "other"


def _ax_subrole(s):
    """A subrole from AX_SUBROLES, whole, else "other" (handoff.DIAG_SUBROLES)."""
    return s if isinstance(s, str) and s in AX_SUBROLES else "other"


def _index_path(p):
    """A snapshot path as a tuple of non-negative ints (never a bool), else None."""
    if not isinstance(p, list) or not p:
        return None
    if not all(isinstance(i, int) and not isinstance(i, bool) and i >= 0 for i in p):
        return None
    return tuple(p)


def ancestry_shape(snap: dict) -> dict:
    """The search-field part of the shape block, label-free and read from the snapshot alone
    (the walker records every element's index path, parents before children): `window_frames`,
    the rounded frame of each window by its path index (null where none), and `box_ancestry`,
    one record per box of text_boxes.boxes in the same order: `window` (its window's path
    index, null past SHAPE_WINDOW_INDEX_MAX), `depth` (how many ancestors it has, the window
    included), `chain`, their roles nearest first, ending at the window, and `window_frame`,
    its own window's frame (null when the snapshot holds no usable one). A role not in AX_ROLES, or an ancestor missing from the snapshot, reads
    "other"; a box without a usable path gets no chain. Never a title, value, description,
    identifier or help. Never raises."""
    els = snap.get("elements", []) if isinstance(snap, dict) and snap.get("ok") else []
    els = [e for e in els if isinstance(e, dict)] if isinstance(els, list) else []
    by_path = {}
    for e in els:
        p = _index_path(e.get("path"))
        if p is not None:
            by_path.setdefault(p, e)

    def frame(e):
        try:
            return _int_frame(list(e.get("pos") or []) + list(e.get("size") or []))
        except TypeError:
            return None

    def window_frame(i):
        w = by_path.get((i,))
        return frame(w) if w is not None else None

    # indexed by window path index, up to the highest window present (at most SHAPE_WINDOWS),
    # null for an index with no window or no usable frame: window_frames[box["window"]] is
    # that box's frame whenever the index is listed, and each box carries its own anyway
    tops = [p[0] for p in by_path if len(p) == 1]
    window_frames = [window_frame(i) for i in range(min(SHAPE_WINDOWS, max(tops) + 1))] \
        if tops else []
    out = []
    for b in [e for e in els if e.get("role") in TEXT_ROLES][:SHAPE_BOXES]:
        p = _index_path(b.get("path"))
        if p is None:
            out.append({"window": None, "depth": 0, "chain": [], "window_frame": None})
            continue
        chain = [_ax_role((by_path.get(p[:n]) or {}).get("role"))
                 for n in range(len(p) - 1, 0, -1)]
        out.append({"window": p[0] if p[0] <= SHAPE_WINDOW_INDEX_MAX else None,
                    "depth": len(p) - 1, "chain": chain[:SHAPE_CHAIN],
                    "window_frame": window_frame(p[0])})
    return {"window_frames": window_frames, "box_ancestry": out}


def role_census(snap) -> dict:
    """{recognised role: count} over every element of the snapshot, each role through _ax_role
    (an unrecognised role, or an element that is not a record, counts as "other", so the counts
    add up to the element count). Read from the snapshot alone, no AX call. Never a title,
    value, description, identifier or help. {} for a failed snapshot. Never raises."""
    els = snap.get("elements") if isinstance(snap, dict) and snap.get("ok") else None
    if not isinstance(els, list):
        return {}
    out = {}
    for e in els:
        r = _ax_role(e.get("role")) if isinstance(e, dict) else "other"
        out[r] = out.get(r, 0) + 1
    return out


def shape(snap: dict, path, native=None) -> dict:
    """The open_chat step's `shape` block (REQ 6, label-free): levels 0 to 6 of the row path's
    ancestor chain (axnative.chain_shape, every value validated again here), whether the app is
    hidden, snap_shape, ancestry_shape and `roles` (role_census). Never fails: no path, or any failure on the native side, gives no
    levels and hidden None, so the block survives a failing ladder."""
    native = native or axnative
    levels, hidden = [], None
    if path:
        try:
            pid = native.whatsapp_pid()
            raw = native.chain_shape(pid, list(path)) if pid is not None else {}
            levels = [lv for lv in (_shape_level(r) for r in raw.get("levels", [])[:7]) if lv]
            hidden = raw.get("hidden") if isinstance(raw.get("hidden"), bool) else None
        except Exception:  # noqa: BLE001
            levels, hidden = [], None
    out = {"levels": levels, "hidden": hidden}
    out.update(snap_shape(snap))
    out.update(ancestry_shape(snap))
    out["roles"] = role_census(snap)
    return out


# ---- the reply probe (round 2f part 2): AX actions only, never a posted event ----

PERFORM_CODES = ("ok", "gone", "role_changed", "label_changed", "timeout", "failed")
MENU_ITEM_CODES = ("ok", "no_menu", "no_item", "failed")
MENU_BAR_CODES = ("ok", "no_menu", "no_item", "disabled", "failed")


def _native_call(native, fn, codes, fail):
    """fn(pid) on WhatsApp's pid; a code outside `codes`, no WhatsApp or an exception is
    `fail` (a list answer passes through only when `codes` is None)."""
    try:
        pid = native.whatsapp_pid()
        if pid is None:
            return fail
        out = fn(pid)
    except Exception:  # noqa: BLE001
        return fail
    if codes is None:
        return out if isinstance(out, list) else fail
    return out if out in codes else fail


def raw_actions(path, native=None) -> list:
    """The element at path's AX action names, custom ones included (axnative.raw_actions),
    held in memory only; [] when it cannot be read."""
    native = native or axnative
    out = _native_call(native, lambda pid: native.raw_actions(pid, list(path)), None, [])
    return [n for n in out if isinstance(n, str)]


def perform(path, action: str, role: str, native=None, label=None) -> str:
    """One AX action on the element at path, refused (role_changed) when its role is no longer
    `role` (axnative.perform). `label` (a reply's AXShowMenu on its bubble): the snapshot's
    description of the element, normalised; the live element's description, normalised the
    same way, must equal it, else label_changed and nothing is done (a message that arrived or
    a scroll moved another bubble to this index path; as press_button's re-check). PERFORM_CODES;
    anything else is failed."""
    native = native or axnative
    if label is None:
        return _native_call(native, lambda pid: native.perform(pid, list(path), action, role),
                            PERFORM_CODES, "failed")

    def same(desc):
        return isinstance(desc, str) and _norm(desc) == label
    return _native_call(native, lambda pid: native.perform(pid, list(path), action, role, same),
                        PERFORM_CODES, "failed")


def press_menu_item(title: str, native=None) -> str:
    """AXPress on the open context menu's item titled exactly `title` (axnative)."""
    native = native or axnative
    return _native_call(native, lambda pid: native.press_menu_item(pid, title),
                        MENU_ITEM_CODES, "failed")


def menu_titles(native=None):
    """The open context menu's item titles (in memory only), or None when no menu is open or
    it cannot be read."""
    native = native or axnative
    out = _native_call(native, native.menu_titles, None, None)
    return None if out is None else [t for t in out if isinstance(t, str)]


def cancel_menu(native=None) -> str:
    """AXCancel on the open context menu: "ok", "no_menu", "failed"."""
    native = native or axnative
    return _native_call(native, native.cancel_menu, ("ok", "no_menu", "failed"), "failed")


def menu_bar_items(menu: str, native=None):
    """The titles of the menu bar menu `menu` (direction marks removed, in memory only), or
    None when there is no such menu or it cannot be read."""
    native = native or axnative
    out = _native_call(native, lambda pid: native.menu_bar_items(pid, menu), None, None)
    return None if out is None else [t for t in out if isinstance(t, str)]


def press_menu_bar(menu: str, item: str, native=None) -> str:
    """AXPress on the menu bar menu `menu`'s item `item` (axnative.press_menu_bar)."""
    native = native or axnative
    return _native_call(native, lambda pid: native.press_menu_bar(pid, menu, item),
                        MENU_BAR_CODES, "failed")


CLOSE_WINDOW_CODES = ("ok", "no_window", "no_button", "failed", "no_accessibility")


def close_window(native=None) -> str:
    """AXPress on WhatsApp's main window's close button (axnative.close_window; the test
    switch close_window): one of CLOSE_WINDOW_CODES."""
    native = native or axnative
    return _native_call(native, native.close_window, CLOSE_WINDOW_CODES, "failed")


# ---- pure checks, tested on fixture trees ----

def _box(el):
    pos, size = el.get("pos"), el.get("size")
    try:
        x, y = float(pos[0]), float(pos[1])
        w, h = float(size[0]), float(size[1])
    except (TypeError, ValueError, IndexError):
        return None
    return x, y, w, h


LABEL_FIELDS = ("title", "value", "desc", "name", "help")
_ROLE = re.compile(r"^AX[A-Za-z]{1,40}$")


def _norm(s: str) -> str:
    """WhatsApp wraps phone numbers in invisible direction marks (Unicode format characters)
    and may use no-break spaces. Drop the first, turn every space kind into a plain space."""
    s = unicodedata.normalize("NFKC", s)
    s = "".join(" " if unicodedata.category(c) == "Zs" else c for c in s
                if unicodedata.category(c) != "Cf")
    return " ".join(s.split())


def _digits(s: str) -> str:
    return "".join(c for c in s if c.isdigit() and c.isascii())


def _labels(el):
    return [_norm(el[f]) for f in LABEL_FIELDS if isinstance(el.get(f), str)]


_YOU = re.compile(r"\s*\(You\)$")
# What may stand between the digits of a written phone number: the plus, brackets, dashes,
# dots, slashes, underscores and the middle dot. Not letters, not symbols such as emoji.
_NUMBER_PUNCT = ("Pd", "Ps", "Pe", "Po", "Pc")


def phone_digits(label) -> str | None:
    """The ASCII digits of `label` when it is a phone number and nothing else (digits, spaces,
    and number punctuation in any form: "+", brackets, dashes of every kind, dots, slashes,
    underscores, the middle dot; a trailing "(You)"), 8 to 15 digits as in a JID. None for a
    name (any letter, any symbol such as an emoji), or for too few or too many digits. Two
    labels that read as the same number to a person have the same phone_digits (I1-new, m-c)."""
    if not isinstance(label, str):
        return None
    n = _YOU.sub("", _norm(label))
    out = []
    for c in n:
        if c == " " or c == "+":
            continue
        if unicodedata.category(c) == "Nd":
            out.append(str(unicodedata.decimal(c)))
        elif unicodedata.category(c) not in _NUMBER_PUNCT:
            return None
    return "".join(out) if 8 <= len(out) <= 15 else None


def is_header_label(label: str, header_name: str, digits: str | None) -> bool:
    """Exact (normalized) name match, or, when the configured name is the recipient's phone
    number, a label carrying exactly the recipient's digits ("+1 (555) ..." with or without
    "(You)"). Digits are a stronger proof of the right chat than a display name."""
    want = _norm(header_name)
    if label == want:
        return True
    if digits and len(digits) >= 8 and phone_digits(want) == digits:
        # The observed label must itself be a phone number: "Nika +99955500077" is a name (m-c).
        return phone_digits(label) == digits
    return False


def find_compose(snap: dict, text: str) -> list:
    """Text boxes whose value is exactly the job text, character for character: no line break,
    space, compatibility form or joiner may differ (I2; _norm is for labels only). A box that
    already held other text (an old draft) does not match, so that case fails safe."""
    return [e for e in snap.get("elements", [])
            if e.get("role") in TEXT_ROLES and isinstance(e.get("value"), str)
            and e["value"] == text and _box(e)]


def _in_pane_above(e, box) -> bool:
    b = _box(e)
    if not b:
        return False
    bx, by, bw, _ = _box(box)
    x, y, w, h = b
    return x < bx + bw and x + w > bx and y + h <= by


def _window_tops(elements) -> dict:
    """Window index -> the top y of its frame: the elements at a one-step path whose role is
    AXWindow and whose frame _box can read (the first such element for an index)."""
    tops = {}
    for e in elements:
        p = _index_path(e.get("path"))
        b = _box(e)
        if p is not None and len(p) == 1 and e.get("role") == "AXWindow" and b:
            tops.setdefault(p[0], b[1])
    return tops


def _scrolled_off(e, tops) -> bool:
    """e's top is above the top of its own window (the one at the head of its path): scrolled
    off the window's top edge. Anything without a usable path, window or frame is not."""
    p = _index_path(e.get("path"))
    b = _box(e)
    return p is not None and b is not None and p[0] in tops and b[1] < tops[p[0]]


def _labelled(e) -> bool:
    return any(_visible(e[f]) for f in LABEL_FIELDS if isinstance(e.get(f), str))


def _pane_left(box, elements):
    """The left edge of the box's pane: the frame of the one element at the box's path less its
    last step (as scroll_button reads it), else None. A left edge that is not a finite number
    (the pane's or the box's own) is unreadable too: min(nan, x) is nan and would block nothing
    (round A3)."""
    bp = _index_path(box.get("path"))
    if bp is None or len(bp) < 2:
        return None
    holder = [e for e in elements if _index_path(e.get("path")) == bp[:-1]]
    pane = _box(holder[0]) if len(holder) == 1 else None
    own = _box(box)
    if not pane or not own or not math.isfinite(pane[0]) or not math.isfinite(own[0]):
        return None
    return pane[0]


def _pane_header(h, box, elements) -> bool:
    """h is the conversation's header itself: inside the box's pane above it (any overlap with
    the box's x-range, as the 26.7.2 header is a 37 px button), and no other labelled element
    of that pane sits wholly above h. A sender label in a group, a quoted reply or a contact
    card with the recipient's name lies below the pane's real header, so it never counts (C1).
    The blockers are judged across the pane's width (from its left edge to the box's right
    edge; the box's x-range when the pane cannot be read), so a header too narrow to reach the
    box's x-range still blocks. Unlabelled shapes (groups, images without a label) are ignored,
    and so is an element scrolled off its window's top: it is neither the header nor above
    one."""
    hb = _box(h)
    if hb and not all(math.isfinite(v) for v in hb):
        return False   # a candidate frame that fails or passes every comparison is no header
    tops = _window_tops(elements)
    if _scrolled_off(h, tops) or not _in_pane_above(h, box):
        return False
    top = _box(h)[1]
    bx, by, bw, _ = _box(box)
    left = _pane_left(box, elements)
    lo = bx if left is None else min(left, bx)
    for e in elements:
        if e is h or e is box or not _labelled(e):
            continue
        b = _box(e)
        if b and not all(math.isfinite(v) for v in b):
            return False   # a frame that fails every comparison must not read as "not above"
        if not b or _scrolled_off(e, tops):
            continue
        x, y, w, eh = b
        if x < bx + bw and x + w > lo and y + eh <= by and y + eh <= top:
            return False
    return True


# WhatsApp's quote bar while a reply is started (build/2026-12-21-reply-probe.md, Answers for
# Task 3, item 4, the same on both Macs): a text area directly above the compose box, its
# description the quoted text with its writer, and to its right, level with it, an AXButton
# whose description is exactly QUOTE_CLOSE (WhatsApp's own string). Measured: Air quote
# [427, 806, 974, 34], close [1403, 796, 29, 38], box [464, 865, 923, 21]; Pro quote
# [618, 888, 865, 34], close [1484, 878, 20, 33], box [670, 946, 780, 21].
QUOTE_CLOSE = "Remove quoted message"
QUOTE_GAP_MAX = 40  # px from the bar's right edge to the button's left edge (measured 1 and 2)


def _quote_close(e) -> bool:
    return e.get("role") == "AXButton" and any(
        isinstance(e.get(f), str) and _norm(e[f]) == QUOTE_CLOSE for f in ("desc", "title"))


def _beside(q, b) -> bool:
    """b sits to the right of q, level with it: b's centre right of q's right edge, b's left
    edge at most QUOTE_GAP_MAX past it, and their vertical ranges overlapping."""
    qx, qy, qw, qh = q
    bx, by, bw, bh = b
    return bx + bw / 2 > qx + qw and bx - (qx + qw) <= QUOTE_GAP_MAX and by < qy + qh \
        and qy < by + bh


def _over(q, c) -> bool:
    """Frame q lies wholly above frame c and overlaps its x-range."""
    return q[1] + q[3] <= c[1] and q[0] < c[0] + c[2] and c[0] < q[0] + q[2]


# WhatsApp 27.1.19's quote bar (live on the Air, 2026-12-22): an AXGenericElement directly
# above the compose box, its description "<writer>, <text>", with an AXButton described exactly
# QUOTE_CLOSE_27 inside its frame, in its right half. Measured: bar [422, 788.5, 1011, 60],
# close [1405, 792.5, 24, 24], box [464, 865, 923, 21].
QUOTE_CLOSE_27 = "Close"
QUOTE_BAR_ROLE_27 = "AXGenericElement"


def _inside_right(c, q) -> bool:
    """Frame c lies wholly inside frame q, its centre in q's right half."""
    return q[0] <= c[0] and c[0] + c[2] <= q[0] + q[2] and q[1] <= c[1] \
        and c[1] + c[3] <= q[1] + q[3] and c[0] + c[2] / 2 > q[0] + q[2] / 2


def _quote_parts_27(els, texts) -> tuple:
    """(bar, close) for exactly one 27.1.19-shaped pair, else (None, None)."""
    closes = [e for e in els if e.get("role") == "AXButton" and _box(e) and any(
        isinstance(e.get(f), str) and _norm(e[f]) == QUOTE_CLOSE_27 for f in ("desc", "title"))]
    bars = [e for e in els if e.get("role") == QUOTE_BAR_ROLE_27 and _box(e) and _labels(e)
            and any(_over(_box(e), _box(t)) for t in texts)]
    pairs = [(q, c) for q in bars for c in closes if _inside_right(_box(c), _box(q))]
    return pairs[0] if len(pairs) == 1 else (None, None)


def quote_parts(snap: dict) -> tuple:
    """(quote bar, its close button) in the snapshot, or (None, None). The one place the quote
    bar is recognised (chat_view and header_check with quote=True, sender.reply): exactly one
    AXButton labelled QUOTE_CLOSE, exactly one text-role element it sits beside (_beside), and
    a text-role element below that one, overlapping its x-range (the compose box). Anything
    else (no such button, two, a bar with no box under it) is no quote bar, so a second text
    area stays box_ambiguous, as it always was. With no QUOTE_CLOSE button at all, WhatsApp
    27.1.19's shape (_quote_parts_27): exactly one AXGenericElement over a text box holding a
    button described QUOTE_CLOSE_27 in its right half."""
    els = [e for e in snap.get("elements", []) if isinstance(e, dict)]
    texts = [e for e in els if e.get("role") in TEXT_ROLES and _box(e)]
    closes = [e for e in els if _quote_close(e) and _box(e)]
    if not closes:
        return _quote_parts_27(els, texts)
    if len(closes) != 1:
        return None, None
    cb = _box(closes[0])
    bars = [e for e in texts if _beside(_box(e), cb)]
    if len(bars) != 1:
        return None, None
    q = bars[0]
    if not any(e is not q and _over(_box(q), _box(e)) for e in texts):
        return None, None
    return q, closes[0]


# The quote_open guard's own, looser test (post-review, 2026-12-23). quote_parts answers "is
# MY quote open?" and wants exactly one clear bar; the guard asks "might ANY quote be open?",
# so a shape it cannot pin (two candidate bars, a bar with no words, two close buttons) must
# refuse, not pass. Measured gaps from the bar's bottom to the box's top: 16.5 (27.1.19 Air),
# 25 (26.x Air), 24 (26.x Pro).
QUOTE_NEAR = 40
QUOTE_CLOSE_WORDS = (QUOTE_CLOSE, QUOTE_CLOSE_27)


def _near_above(q, b) -> bool:
    """Frame q ends at most QUOTE_NEAR px above frame b's top and overlaps its x-range."""
    gap = b[1] - (q[1] + q[3])
    return -0.5 <= gap <= QUOTE_NEAR and q[0] < b[0] + b[2] and b[0] < q[0] + q[2]


def _within(c, q) -> bool:
    return q[0] <= c[0] and c[0] + c[2] <= q[0] + q[2] and q[1] <= c[1] and c[1] + c[3] <= q[1] + q[3]


def quote_near(snap: dict, box) -> bool:
    """True when a quote bar MAY be open over the compose box `box`: any AXButton described or
    titled a quote close word (QUOTE_CLOSE_WORDS) inside, or beside (_beside), any
    AXGenericElement or text-role element other than the box that ends just above the box
    (_near_above). Labels on the bar are not needed and more than one match still counts.
    A box with no frame gives False (nothing to measure from)."""
    bb = _box(box) if isinstance(box, dict) else None
    if not bb:
        return False
    els = [e for e in snap.get("elements", []) if isinstance(e, dict)]
    closes = [_box(e) for e in els if e.get("role") == "AXButton" and _box(e) and any(
        isinstance(e.get(f), str) and _norm(e[f]) in QUOTE_CLOSE_WORDS for f in ("desc", "title"))]
    if not closes:
        return False
    bars = [_box(e) for e in els if e is not box and _box(e)
            and e.get("role") in (QUOTE_BAR_ROLE_27,) + TEXT_ROLES and _box(e) != bb
            and _near_above(_box(e), bb)]
    return any(_within(c, q) or _beside(q, c) for q in bars for c in closes)


def header_check(snap: dict, header_name: str, text: str, digits: str | None = None,
                 quote: bool = False):
    """(ok, code, compose element). ok only when exactly one compose box holds the job text
    and the conversation pane's own header (_pane_header) carries the header rule. The pane
    test keeps a same-named row in the chat list (to the left) from counting, the top rule a
    same-named label lower in the pane. quote (a reply run, once its quote opened): the quote
    bar (quote_parts) is never a compose box; without one this is exactly the rule above."""
    if not snap.get("ok"):
        return False, snap.get("error") or "ax_error", None
    boxes = find_compose(snap, text)
    if quote:
        q, _ = quote_parts(snap)
        boxes = [b for b in boxes if b is not q]
    if not boxes:
        return False, "box_mismatch", None
    if len(boxes) > 1:
        return False, "box_ambiguous", None
    box = boxes[0]
    for e in snap.get("elements", []):
        if e is box or not any(is_header_label(l, header_name, digits) for l in _labels(e)):
            continue
        if _pane_header(e, box, snap.get("elements", [])):
            return True, "ok", box
    return False, "header_not_found", box


def ax_diag(snap: dict, header_name: str, digits: str) -> dict:
    """Shape of the tree without its contents: role counts, and for elements whose labels hold
    the recipient's digits, booleans only. Never a label, value or name."""
    roles = {}
    hits = []
    elements = snap.get("elements", []) if snap.get("ok") else []
    boxes = [e for e in elements if e.get("role") in TEXT_ROLES and _box(e)]
    want = _norm(header_name)
    for e in elements:
        r = _ax_role(e.get("role"))
        roles[r] = roles.get(r, 0) + 1
        raw = [e[f] for f in LABEL_FIELDS if isinstance(e.get(f), str)]
        fields = [f for f in LABEL_FIELDS if isinstance(e.get(f), str) and digits in _digits(e[f])]
        if fields and len(hits) < 12:
            hits.append({"role": r, "fields": fields,
                         "equals_header": any(_norm(x) == want for x in raw),
                         "digits_exact": any(_digits(x) == digits for x in raw),
                         "had_format_chars": any(unicodedata.category(c) == "Cf"
                                                 for x in raw for c in x),
                         "has_you": any("(You)" in _norm(x) for x in raw),
                         "in_pane_above_a_text_box": any(_in_pane_above(e, b) for b in boxes),
                         "has_geometry": _box(e) is not None})
    return {"roles": roles, "digit_label_elements": hits,
            "header_exact_seen": any(want in _labels(e) for e in elements),
            "text_boxes_empty": sum(1 for b in boxes if not (b.get("value") or "").strip())}


def compose_diag(snap: dict, text: str, header_name: str, digits: str | None = None,
                 chosen: dict | None = None) -> dict:
    """Why a compose box did or did not match, as flags and counts only (never a value).
    chosen: the box the step acted on; its index among the text boxes is reported."""
    elements = snap.get("elements", []) if snap.get("ok") else []
    want = _norm(text)
    boxes = [e for e in elements if e.get("role") in TEXT_ROLES]
    out_boxes = []
    for b in boxes[:4]:
        v = b.get("value") if isinstance(b.get("value"), str) else None
        n = _norm(v) if v is not None else ""
        ph = b.get("placeholder") if isinstance(b.get("placeholder"), str) else None
        err = b.get("value_err")
        out_boxes.append({
            "role": b.get("role") if b.get("role") in TEXT_ROLES else "other",
            "state": box_state(b),
            "value_is_text": v is not None,
            "value_kind": b.get("value_kind") if b.get("value_kind") in VALUE_KINDS else (
                "str" if v is not None else "unknown"),
            "value_err": err if isinstance(err, int) and not isinstance(err, bool) else None,
            "nchars": _count(b), "length": len(n), "visible": v is not None and _visible(v),
            "placeholder_seen": bool(ph), "value_is_placeholder": bool(ph) and v is not None
            and _norm(v) == _norm(ph),
            "empty": not n, "equals": n == want,
            "contains": bool(want) and want in n,
            "len_delta": len(n) - len(want),
            "had_format_chars": v is not None and any(unicodedata.category(c) == "Cf" for c in v),
            "multiline": v is not None and ("\n" in v or "\r" in v),
            "focused": b.get("focused") is True, "has_geometry": _box(b) is not None})
    others = [e for e in elements if e.get("role") not in TEXT_ROLES]
    header_els = [e for e in elements
                  if any(is_header_label(l, header_name, digits) for l in _labels(e))]
    return {"windows": snap.get("windows", 0), "elements": len(elements),
            "truncated": bool(snap.get("truncated")), "text_boxes": len(boxes), "boxes": out_boxes,
            "chosen": next((i for i, b in enumerate(boxes) if b is chosen), None),
            "header_seen": bool(header_els),
            "header_above_a_box": any(_in_pane_above(h, b) for h in header_els for b in boxes
                                      if _box(b)),
            "header_at_pane_top": any(_pane_header(h, b, elements) for h in header_els
                                      for b in boxes if _box(b)),
            "text_outside_box": any(want in l for e in others for l in _labels(e))}


def find_send_button(snap: dict, box: dict):
    """The Send button next to the compose box: same row, not left of the box, a Send label
    and the SEND_ID identifier."""
    bx, by, _, bh = _box(box)
    hits = []
    for e in snap.get("elements", []):
        if e.get("role") != "AXButton" or e.get("identifier") != SEND_ID:
            continue
        label = _button_label(e, SEND_LABELS)
        b = _box(e)
        if not label or not b:
            continue
        x, y, w, h = b
        cy = y + h / 2
        if x >= bx and by - 60 <= cy <= by + bh + 60:
            hits.append((e, label))
    return hits[0] if len(hits) == 1 else (None, None)


def send_showing(snap: dict) -> bool:
    """Whether any Send is still on screen: True when ANY AXButton in the whole snapshot carries
    a Send label (SEND_LABELS, through _button_label), whatever its identifier, position or
    count; False only when no button anywhere does. find_send_button answers "none" whenever it
    is unsure (it decides whether to PRESS); the clear's read-back (review I-1) needs the other
    direction, where unsure must read as showing."""
    return any(isinstance(e, dict) and e.get("role") == "AXButton"
               and _button_label(e, SEND_LABELS) is not None
               for e in snap.get("elements", []))


# WhatsApp's scroll-to-newest button (the down arrow, D-2026-10-27-03 and -04), told apart only
# by the shape send 34 measured (2026-10-27-live-measure-sends-34-36.json, outline rows 72 and
# 73) and its relations to the compose box, never by an absolute position: an AXButton of about
# 32 by 32, the only child of an AXGroup whose parent is the box's parent (the conversation
# pane), its horizontal centre right of the box's right edge and inside the pane, its bottom
# above the box's top by at most SCROLL_GAP_MAX, a description of SCROLL_DESC_LEN characters
# after _norm (read in memory, never written out) and no help string. The compose bar's own
# buttons sit level with the box (the Send or voice button right below the arrow, 36 by 36,
# carries a help string); the button at the pane's top right (send 34, row 71) is no group's
# only child. Exactly one match is the button; none or more than one is no button.
SCROLL_SIDE, SCROLL_SIDE_TOL = 32, 2
SCROLL_DESC_LEN = 25
SCROLL_GAP_MAX = 60
SCROLL_FOUND = ("none", "one", "many")


def _scroll_shaped(e, by_path, kids, box_path, c, pane) -> bool:
    p, b = _index_path(e.get("path")), _box(e)
    if e.get("role") != "AXButton" or p is None or len(p) < 3 or not b:
        return False
    x, y, w, h = b
    if abs(w - SCROLL_SIDE) > SCROLL_SIDE_TOL or abs(h - SCROLL_SIDE) > SCROLL_SIDE_TOL:
        return False
    group = by_path.get(p[:-1], [])
    if len(group) != 1 or group[0].get("role") != "AXGroup" or kids.get(p[:-1]) != 1 \
            or p[:-2] != box_path[:-1]:
        return False
    bx, by, bw, _ = c
    if not bx + bw < x + w / 2 < pane[0] + pane[2] or not 0 <= by - (y + h) <= SCROLL_GAP_MAX:
        return False
    desc, hlp = e.get("desc"), e.get("help")
    return isinstance(desc, str) and len(_norm(desc)) == SCROLL_DESC_LEN \
        and not (isinstance(hlp, str) and _visible(hlp))


def scroll_button(snap: dict, box) -> tuple:
    """(found, button): found is "one" with the one element of the snapshot that has the scroll
    button's measured shape against `box` (see SCROLL_SIDE), else "none" or "many" with None.
    No box, no pane (the box's parent, with a frame, exactly once in the snapshot) or a
    truncated snapshot (an element past its cap could be a second match or the group's second
    child) is "none": nothing is pressed."""
    c = _box(box) if isinstance(box, dict) else None
    bp = _index_path(box.get("path")) if isinstance(box, dict) else None
    if not c or bp is None or len(bp) < 2 or snap.get("truncated"):
        return "none", None
    els = [e for e in snap.get("elements", []) if isinstance(e, dict)]
    by_path, kids = {}, {}
    for e in els:
        p = _index_path(e.get("path"))
        if p is not None:
            by_path.setdefault(p, []).append(e)
            kids[p[:-1]] = kids.get(p[:-1], 0) + 1
    holder = by_path.get(bp[:-1], [])
    pane = _box(holder[0]) if len(holder) == 1 else None
    if not pane:
        return "none", None
    hits = [e for e in els if _scroll_shaped(e, by_path, kids, bp, c, pane)]
    if len(hits) == 1:
        return "one", hits[0]
    return ("many" if hits else "none"), None


def press_scroll(button: dict, native=None) -> str:
    """AXPress on the button scroll_button found, by the press the open-chat ladder's row rung
    uses (axnative.row_act, how "press", level 0). Before acting, row_act re-reads the element
    at the button's path now: it must still be an AXButton with the very description the
    snapshot held (compared in memory), no help string and the snapshot's frame, else
    row_changed and nothing is pressed. A code outside ROW_CODES becomes press_failed."""
    native = native or axnative
    path, frame, desc = _index_path(button.get("path")), _box(button), button.get("desc")

    def same(el):
        h = el.get("help")
        return el.get("role") == "AXButton" and isinstance(desc, str) and el.get("desc") == desc \
            and not (isinstance(h, str) and _visible(h)) and frame is not None \
            and _box(el) == frame
    if path is None:
        return "path_gone"
    try:
        pid = native.whatsapp_pid()
        if pid is None:
            return "no_process"
        code = native.row_act(pid, list(path), same, "press", 0)
    except Exception:  # noqa: BLE001
        return "press_failed"
    return code if code in ROW_CODES and code != "no_switch" else "press_failed"


# ---- background send: open the chat and fill the box by AX, no prefill ----

# Button labels near the compose box that may be named in a result. Anything else is "other".
KNOWN_BUTTONS = ("Send", "Send message", "Voice message", "Record voice message",
                 "Send voice message", "Record video note", "Attach", "Attach media", "Emoji",
                 "Emoji picker", "Stickers", "Add", "Plus", "Microphone", "Camera")
AX_NO_VALUE = -25212  # kAXErrorNoValue: what an empty UITextView answers for AXValue
BOX_STATES = ("empty", "draft", "unreadable")
VALUE_KINDS = ("str", "attributed", "none", "other")


def _visible(s: str) -> bool:
    """Any character a person would see: not whitespace, not a format or control character."""
    return any(unicodedata.category(c) not in ("Cf", "Cc", "Zs", "Zl", "Zp")
               for c in unicodedata.normalize("NFKC", s))


def _count(e):
    n = e.get("nchars")
    return n if isinstance(n, int) and not isinstance(n, bool) else None


def box_state(e: dict) -> str:
    """What a person sees in the compose box, decided only from proof:
    empty: no visible character in its text, or no text at all with AX saying so exactly
      (AXValue kAXErrorNoValue and AXNumberOfCharacters 0, WhatsApp's empty box), or the
      placeholder reported as the value with a count of 0;
    draft: anything else that holds characters, including text AX counts but will not show;
    unreadable: no proof either way. Only empty may be filled. The probe's "probe" state
    (its own fixed test text, cleared before a fill) is gone: any text is a draft."""
    v, n = e.get("value"), _count(e)
    if isinstance(v, str):
        if not _visible(v):
            return "unreadable" if n is not None and n > len(v) else "empty"
        ph = e.get("placeholder")
        if isinstance(ph, str) and _visible(ph) and _norm(v) == _norm(ph) and n == 0:
            return "empty"
        return "draft"
    if n is not None and n > 0:
        return "draft"
    if e.get("value_err") == AX_NO_VALUE and n == 0:
        return "empty"
    return "unreadable"


def is_empty_box(e: dict) -> bool:
    return box_state(e) == "empty"


def _header_els(snap, header_name, digits):
    return [e for e in snap.get("elements", [])
            if any(is_header_label(l, header_name, digits) for l in _labels(e))]


def chat_view(snap: dict, header_name: str, digits: str | None = None, quote: bool = False):
    """(ok, code, box): the recipient's chat is the open conversation. ok only when exactly one
    text box has an element carrying the header rule above it inside its pane. Says nothing
    about the box's contents. quote (a reply run, once its quote opened, and the reply probe's
    looks): when the boxes are exactly the quote bar (quote_parts) and one box below it, that
    one is the box; any other second text area is box_ambiguous, as without quote."""
    if not snap.get("ok"):
        return False, snap.get("error") or "ax_error", None
    heads = _header_els(snap, header_name, digits)
    els = snap.get("elements", [])
    boxes = [e for e in els if e.get("role") in TEXT_ROLES and _box(e)
             and any(h is not e and _pane_header(h, e, els) for h in heads)]
    if quote and len(boxes) == 2:
        q, _ = quote_parts(snap)
        rest = [b for b in boxes if b is not q]
        if q is not None and len(rest) == 1 and _over(_box(q), _box(rest[0])):
            boxes = rest
    if not boxes:
        return False, "chat_not_open", None
    if len(boxes) > 1:
        return False, "box_ambiguous", None
    return True, "ok", boxes[0]


# A chat-list row sits inside a list container (an ancestor with one of these roles) or has the
# measured row's shape (below). Decided by structure and geometry, never by a label: WhatsApp's
# sidebar profile button carries the account's own digits, but it is in no list and is not
# row-shaped, so it is refused like any other such element.
# D-2026-10-26-13: the rule only ever REMOVES an action relative to base (c37d77f). Ambiguity is
# judged over every candidate, in a list or not, exactly as base judged it, and the list test
# is applied to base's one candidate afterwards: head acts on an element only when base would
# have acted on that same element. One sanctioned exception (D-2026-10-27-02): candidates that
# share one parent, one exact frame and identical labels are one row exposed twice, and the
# rule acts on its one pressable element (_one_row), where base refused them as ambiguous.
ROW_LIST_ROLES = ("AXTable", "AXOutline", "AXList", "AXGrid", "AXBrowser")
CHAT_ROW_CODES = ("ok", "row_not_found", "row_ambiguous", "row_not_in_list")
# row_refused saturates here (the board's DIAG_REFUSED_MAX): "this many or more".
ROW_REFUSED_MAX = 64
# The one chat-list row ever measured on this machine (a dry run to the test chat, send 23, c37d77f, the
# press rung opened the chat): an AXButton [108, 511, 605, 69] spanning the full width of its
# parent AXGroup [108, 91, 605, 800], with plain AXGroups up to the window and no list role on
# its path. Base's one candidate that sits in no list still counts as a row when it has that
# shape (_row_shaped): its own frame spans its parent's frame edge to edge (within
# ROW_EDGE_TOL px) and lies inside it vertically, it is at least ROW_MIN_WIDTH wide, and it is
# wide and short (width at least ROW_MIN_ASPECT times its height, height from ROW_MIN_HEIGHT to
# ROW_MAX_HEIGHT). The profile button has never been measured; a small square button fails
# the width and the aspect. Anything unreadable (no frame, no usable path, a parent the
# snapshot does not hold or whose frame is unusable) fails, so the rule fails toward refusal.
ROW_EDGE_TOL = 2
ROW_MIN_WIDTH = 200
ROW_MIN_HEIGHT = 32
ROW_MAX_HEIGHT = 140
ROW_MIN_ASPECT = 3


def _in_list(e, roles_by_path) -> bool:
    """e has an ancestor in the snapshot whose role is one of ROW_LIST_ROLES. An ancestor the
    snapshot does not hold is not assumed to be a list; a path that is not a list of
    non-negative ints is in no list."""
    p = _index_path(e.get("path"))
    return p is not None and any(roles_by_path.get(p[:n]) in ROW_LIST_ROLES
                                 for n in range(len(p) - 1, 0, -1))


def _row_shaped(e, by_path) -> bool:
    """e has the measured row's shape (ROW_EDGE_TOL and the rest above): it spans its parent,
    the element one path step up in the snapshot, edge to edge, sits inside it vertically, and
    is wide and short. False for anything that cannot be read (a NaN fails every comparison)."""
    p = _index_path(e.get("path"))
    parent = by_path.get(p[:-1]) if p is not None and len(p) > 1 else None
    b, pb = _box(e), _box(parent) if parent is not None else None
    if b is None or pb is None:
        return False
    x, y, w, h = b
    px, py, pw, ph = pb
    return (abs(x - px) <= ROW_EDGE_TOL and abs((x + w) - (px + pw)) <= ROW_EDGE_TOL
            and py - ROW_EDGE_TOL <= y and y + h <= py + ph + ROW_EDGE_TOL
            and w >= ROW_MIN_WIDTH and ROW_MIN_HEIGHT <= h <= ROW_MAX_HEIGHT
            and w >= ROW_MIN_ASPECT * h)


def _one_row(cands):
    """The one element of a chat-list row WhatsApp exposes more than once (D-2026-10-27-02,
    send 36: an AXButton and an element of a role the sender does not know, side by side): when
    every candidate has the same parent (its path less the last step), the same exact frame and
    identical label fields, they are one row, and this is the single one of them the press rung
    can press (a role axnative.row_act acts on, axnative.ROW_ROLES). None when they are not one
    row, or when none or more than one of them could be pressed. Two chats cannot occupy one
    frame, so this never picks between two chats."""
    paths = [_index_path(e.get("path")) for e in cands]
    if any(p is None or len(p) < 2 for p in paths) or len({p[:-1] for p in paths}) != 1:
        return None
    frames = [_box(e) for e in cands]
    if any(f is None for f in frames) or len(set(frames)) != 1:
        return None
    labels = [tuple(e.get(f) for f in LABEL_FIELDS) for e in cands]
    if any(not (v is None or isinstance(v, str)) for lab in labels for v in lab) \
            or len(set(labels)) != 1:
        return None
    press = [e for e in cands if e.get("role") in axnative.ROW_ROLES]
    return press[0] if len(press) == 1 else None


def _under(e, within) -> bool:
    """e sits strictly under the element at path `within` (None: anywhere)."""
    if within is None:
        return True
    p, w = _index_path(e.get("path")), tuple(within)
    return p is not None and len(p) > len(w) and p[:len(w)] == w


def _row_judgement(snap, header_name, digits, within=None):
    """(row, code, refused): base's candidates are the elements carrying the header rule that
    are not a text box, not the chat-list search box (_search_like: it holds the name the
    search typed) and not above a text box (the open conversation's header); with `within`
    (the search rung: the "Search results" group's path), only those under it. None:
    row_not_found. Two or more: row_ambiguous, all refused, unless they are one row exposed
    more than once (_one_row): then its one pressable element is the candidate. Exactly one:
    the row when it sits in a list or has the measured row's shape (_row_shaped), else
    row_not_in_list, that one refused."""
    els = [e for e in snap.get("elements", []) if isinstance(e, dict)]
    boxes = [e for e in els if e.get("role") in TEXT_ROLES and _box(e)]
    cands = [h for h in _header_els(snap, header_name, digits)
             if h.get("role") not in TEXT_ROLES and not _search_like(h) and _under(h, within)
             and not any(_in_pane_above(h, b) for b in boxes)]
    if not cands:
        return None, "row_not_found", []
    if len(cands) > 1:
        one = _one_row(cands)
        if one is None:
            return None, "row_ambiguous", cands
        cands = [one]
    by_path = {}
    for e in els:
        p = _index_path(e.get("path"))
        if p is not None:
            by_path.setdefault(p, e)
    roles = {p: e.get("role") for p, e in by_path.items()}
    if _in_list(cands[0], roles) or _row_shaped(cands[0], by_path):
        return cands[0], "ok", []
    return None, "row_not_in_list", cands


def chat_row(snap: dict, header_name: str, digits: str | None = None, within=None):
    """(element, code): the one element carrying the header rule, not above a text box (that
    one is the open conversation's header), never the chat-list search box, and only when it
    sits inside a chat list (ROW_LIST_ROLES) or has the measured row's shape (_row_shaped).
    Ambiguity is a refusal, judged over every candidate as base judged it (with `within`, every
    candidate under that path: the search rung reads the "Search results" group only, never the
    hidden "List of chats"); so is the one candidate outside any list (row_not_in_list):
    returning the wrong element is never right, refusing is. One row exposed twice (_one_row:
    one parent, one exact frame, identical labels) is one candidate, the element of it the
    press rung can press."""
    if not snap.get("ok"):
        return None, snap.get("error") or "ax_error"
    row, code, _ = _row_judgement(snap, header_name, digits, within)
    return row, code


def row_candidate_path(snap: dict, header_name: str, digits: str | None = None, within=None):
    """The path of the single element chat_row refused, so the shape can record its ancestry
    for the next measurement (read only; no rung is ever handed it). None unless exactly one
    element was refused and its path is a usable index path."""
    if not snap.get("ok"):
        return None
    _, _, refused = _row_judgement(snap, header_name, digits, within)
    p = _index_path(refused[0].get("path")) if len(refused) == 1 else None
    return list(p) if p is not None else None


def row_refused(snap: dict, header_name: str, digits: str | None = None, within=None) -> int:
    """How many elements carrying the header rule chat_row refused, up to ROW_REFUSED_MAX: 0
    when none carried it (or a row was found), 1 when the single candidate sat in no list, the
    candidate count when they were ambiguous. A count, never a label: it says why the shape's
    `levels` is empty."""
    if not isinstance(snap, dict) or not snap.get("ok"):
        return 0
    return min(len(_row_judgement(snap, header_name, digits, within)[2]), ROW_REFUSED_MAX)


# The row census (rowfind REQ 3): why a row was or was not found, label-free. One entry per
# element that has the measured row's shape (_row_shaped, window-wide, so the chat-list column
# is covered) or carries the header rule, in snapshot order, up to ROW_CENSUS_MAX:
# [role, frame, depth, code]. Role as the shape reads it (_ax_role), frame four ints or None,
# depth the path's length, code the first row rule step that dropped it, in _row_judgement's
# order: no_header (no label field carries the header rule), text_box, above_box (the open
# conversation's header), ambiguous, twin (one row exposed twice: the element _one_row did not
# pick), not_in_list; ok for the row. The chat-list search box holding the name counts as
# text_box. With `within` (the search rung), only elements under that path are listed and
# counted. Totals count every element, listed or not. Counts, codes and geometry only: no
# label, name, number or text is read out (D-2026-10-26-07).
ROW_CENSUS_MAX = 32
ROW_CENSUS_CODES = ("ok", "no_header", "text_box", "above_box", "ambiguous", "twin",
                    "not_in_list")


def row_census(snap: dict, header_name: str, digits: str | None = None, within=None) -> dict:
    """{"rows": [[role, frame, depth, code], ...], "totals": {"shaped", "carriers", each
    ROW_CENSUS_CODES code: count}, "cut": more entries than ROW_CENSUS_MAX}."""
    out = {"rows": [], "totals": dict.fromkeys(("shaped", "carriers") + ROW_CENSUS_CODES, 0),
           "cut": False}
    if not isinstance(snap, dict) or not snap.get("ok"):
        return out
    els = [e for e in snap.get("elements", []) if isinstance(e, dict)]
    boxes = [e for e in els if e.get("role") in TEXT_ROLES and _box(e)]
    by_path = {}
    for e in els:
        p = _index_path(e.get("path"))
        if p is not None:
            by_path.setdefault(p, e)
    heads = {id(h) for h in _header_els(snap, header_name, digits)}
    row, code, refused = _row_judgement(snap, header_name, digits, within)
    tot = out["totals"]
    for e in els:
        if not _under(e, within):
            continue
        shaped = _row_shaped(e, by_path)
        if not shaped and id(e) not in heads:
            continue
        tot["shaped"] += shaped
        tot["carriers"] += id(e) in heads
        if e is row:
            why = "ok"
        elif id(e) not in heads:
            why = "no_header"
        elif e.get("role") in TEXT_ROLES or _search_like(e):
            why = "text_box"
        elif any(_in_pane_above(e, b) for b in boxes):
            why = "above_box"
        elif any(e is r for r in refused):
            why = code[4:]
        else:
            why = "twin"
        tot[why] += 1
        p = _index_path(e.get("path"))
        if len(out["rows"]) < ROW_CENSUS_MAX:
            out["rows"].append([_ax_role(e.get("role")), _int_frame(_box(e) or ()),
                                len(p) if p is not None else 0, why])
        else:
            out["cut"] = True
    return out


def _button_label(e, allowed):
    """The first of description, title that is one of `allowed` once normalised, else None."""
    for s in (e.get("desc"), e.get("title")):
        if isinstance(s, str) and _norm(s) in allowed:
            return _norm(s)
    return None


_CODE_ID = re.compile(r"^[A-Za-z][A-Za-z0-9_.\-]{0,63}$")


def _withheld(s: str) -> dict:
    return {"withheld": True, "length": len(s), "has_digits": any(c.isdigit() for c in s)}


def _label_field(s):
    """A button's description, title or help: named only when it is a known label."""
    if not isinstance(s, str):
        return None
    return _norm(s) if _norm(s) in KNOWN_BUTTONS else _withheld(_norm(s))


def _identifier_field(s, seen):
    """An AXIdentifier is reported only when it looks like code, not like anything a person
    typed: no spaces, a separator or a camel hump, no run of 4 digits, and not equal to any
    label shown elsewhere in the window (a chat name, a header). Else flags only."""
    if not isinstance(s, str):
        return None
    n = _norm(s)
    code_like = bool(_CODE_ID.match(n)) and (bool(re.search(r"[._\-]", n))
                                              or bool(re.search(r"[a-z][A-Z]", n)))
    if code_like and not re.search(r"\d{4}", n) and n.casefold() not in seen:
        return n
    return _withheld(n)


def send_button_diag(snap: dict, box: dict) -> dict:
    """Buttons on the compose row, by fixed label kind only, and whether exactly one Send.
    row_buttons adds role, subrole and identifier per button (round 7), so a fixed identifier
    for Send can be matched; anything that could be user text is reduced to flags."""
    out, rows = [], []
    b = _box(box) if box else None
    if b:
        bx, by, _, bh = b
        seen = {_norm(x).casefold() for e in snap.get("elements", [])
                for x in (e.get(f) for f in LABEL_FIELDS) if isinstance(x, str)}
        for e in snap.get("elements", []):
            eb = _box(e)
            if e.get("role") != "AXButton" or not eb:
                continue
            if by - 60 <= eb[1] + eb[3] / 2 <= by + bh + 60:
                label = _button_label(e, KNOWN_BUTTONS)
                out.append({"label": label or "other", "right_of_box": eb[0] >= bx})
                sub = e.get("subrole")
                rows.append({"right_of_box": eb[0] >= bx, "role": "AXButton",
                             "subrole": None if sub is None else _ax_subrole(sub),
                             "desc": _label_field(e.get("desc")),
                             "title": _label_field(e.get("title")),
                             "help": _label_field(e.get("help")),
                             "identifier": _identifier_field(e.get("identifier"), seen),
                             "x_from_box_right": round(eb[0] - (bx + b[2]))})
    return {"buttons_on_row": out[:8], "row_buttons": rows[:8],
            "send_found": find_send_button(snap, box)[0] is not None if b else False}
