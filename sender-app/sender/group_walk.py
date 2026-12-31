"""The New group walk, ported from the board (whatsapp-board efb0885,
tools/measure/new_group_outline.py), less its capture and tick modes and its command line. It
walks WhatsApp's New group flow in THIS macOS user up to the participant picker, searches one
number there, reads the picker's rows, selects the one result row, presses Next, reads the name
step, and backs out. It never presses Create, never types a group name, never presses a row of
the New chat sheet or anything in an alert. group_create.py builds the Create walk on it.

Steps: 0 raise WhatsApp with the sender's own frontmost rung (ax.make_frontmost); stop unless
WhatsApp is frontmost after it; 1 outline the main window (no sheet), find the new chat
control; 2 press it, prove the New chat sheet (close in its header, New group, the search
field, no Next in its header); 3 press New group, prove the picker sheet (back button described
New chat and Next, both in its header); 4 set the search field to the number (AX value set),
wait, then the reads: the snapshot, a deep walk of the sheet with no depth cap,
AXVisibleChildren, AXRows, AXContents and AXChildrenInNavigationOrder on the sheet and each of
its groups, and hit tests on a grid in the band under the section heading. If the list under
the header did not change, the sender's wake (space then delete to WhatsApp's pid) goes into
the search field only when WhatsApp's focused element is proven to be that field, re-proven
before each key, then the reads again. 5 with exactly one result row, the row's own press,
then a re-read: the row reads selected and the header's count reads 1 (0 before); with 0 or
several rows nothing is pressed. 6 press Next in the picker's header, read the name step (the
subject field and the Create control), record it. 7 back out: the name step's back button, the
picker's back button, then the New chat sheet's close, until the main window shows no sheet.
Any other sheet or dialog, or a second window, is an alert: nothing in it is pressed and the
walk stops with backout_alert. The back out runs in a finally, after any stop or exception,
whenever the walk pressed anything.

Unsaved rule (live runs 8 and 9, 2026-11-01): the proof before Next is the count 0 to 1 AND
exactly one chip AND either the chip reads the row's name (a saved contact, run 8) or the
row's description and the chip's value each carry exactly the typed number's digits, at least
MIN_DIGITS of them (an unsaved number, run 9: no chip field equals any row field). Anything
else stops before Next and backs out.

Settle (live run 1, 2026-10-31): every step that classifies a screen re-reads the tree until the
screen it expects is positively identified (the same test the step classifies with), or a
bounded wait runs out (SETTLE_READS reads, SETTLE_WAIT seconds), and only then classifies. A
sheet whose labels are still loading reads as an alert and is never pressed; when the wait runs
out the step stops as before, pressing nothing on that sheet. The back out settles the same way
before each of its checks.

Header controls (review I-2): the picker's back and Next and the New chat sheet's close are
taken only from the sheet's header, the AXButtons sharing the search field's parent and sitting
wholly above it, as the live outline has them (D-2026-10-29-08, -10). Contact rows sit in
another group below the field, so a contact saved as Back or Next is never one of them. The
name step has no search field: its back button is the one AXButton in the sheet's top band, in
its left quarter, with a back word. When the header cannot be told, the sheet is an alert.

Safety, as data below: a press allowlist per step and a fixed deny rule that refuses any press
whose label, title, description or identifier holds a deny word or stem, in English, Georgian
or Russian, even when the step rule matches, and any press on a control whose label is empty or
glyph-only. The live element is re-checked against the step's rule and the deny rule before
the press. The group chats in WhatsApp's DB are counted read-only before and after; any new
group session is a loud failure. Output is label-free: roles, frames and counts; labels only
when one of WhatsApp's own UI words (KNOWN_LABELS)."""
from __future__ import annotations

import ctypes
import re
import sqlite3
import unicodedata
import urllib.parse
from pathlib import Path
from types import MappingProxyType

from . import axnative

# ---- the press allowlist and the deny rule (data) ----
# Each step may press only the control its rule names. Steps 1 and 4 press nothing. Step 5
# presses the one result row of the proven picker, step 6 the picker's Next. Step 7 is the back
# out: the name step's back, the picker's back button (described New chat), then the New chat
# sheet's close, each only on its own proven sheet (BACKOUT_PRESS). Create is never a rule.
# These tables are read-only (MappingProxyType over tuples and strings, repair fix round 3): no
# other module can change a rule in place.
STEP_PRESS = MappingProxyType({2: ("new_chat",), 3: ("new_group",), 5: ("picker_text",),
                               6: ("next",),
                               7: ("name_back", "picker_back", "picker_cancel", "discard",
                                   "sheet_close")})
BACKOUT_PRESS = MappingProxyType({"name": "name_back", "picker": "picker_back",
                                  "new_chat": "sheet_close"})
_CONTROLS = {
    "new_chat": {"roles": ("AXButton",),
                 "label": r"new chat|new message|ახალი ჩატი|ახალი შეტყობინება|новый чат"},
    "new_group": {"roles": ("AXButton", "AXCell", "AXRow"),
                  "label": r"new group|ახალი ჯგუფი|новая группа"},
    "next": {"roles": ("AXButton",), "label": r"next|continue|შემდეგი|далее|продолжить"},
    "picker_back": {"roles": ("AXButton",),
                    "label": r"new chat|back|ახალი ჩატი|უკან|новый чат|назад"},
    "sheet_close": {"roles": ("AXButton",),
                    "label": r"close|cancel|დახურვა|გაუქმება|закрыть|отмена"},
    # WhatsApp 27.1.19's picker exit (make-groups live run 4): Cancel at the header's left where
    # 26.x had the back described New chat. Taken only when the header has no such back, and
    # only in the header's left half (picker_exit).
    "picker_cancel": {"roles": ("AXButton",), "label": r"cancel|გაუქმება|отмена"},
    # WhatsApp 27.1.19's "Discard" alert (make-groups live run 8): picker_cancel with two or
    # more members ticked asks Cancel or Discard in a sheet inside the picker. Pressed only in
    # the back out, only right after the walk's own picker_cancel, once, and only in that exact
    # alert (discard_alert). Never after Create: the back out does not run then.
    "discard": {"roles": ("AXButton",), "label": r"discard"},
    # The name step's back (to the picker); found by position first (name_back()), then this
    # label rule, which takes only a back word. A back described Add members (the picker's
    # title) fails this label rule (backout_control_not_found) before the deny rule is reached;
    # the deny word add would refuse it too. Allowing it would need both rules changed.
    "name_back": {"roles": ("AXButton",), "label": r"back|უკან|назад"},
    # The picker's one result row: any label (a contact name or the number); it is tied to the
    # proven picker, the band under its header, the AXGroup role and the snapshot's own frame
    # and texts, re-checked live before the press.
    "picker_row": {"roles": ("AXGroup",), "label": r".+"},
    # The row's one child text, the only element in the row listing AXPress (live run 4: the
    # row lists none, its one AXStaticText child lists AXPress, help "double tap to select").
    # Pressed only as the single child of the live re-proven row (RealNative.press, row=).
    "picker_text": {"roles": ("AXStaticText",), "label": r".+"},
}
CONTROLS = MappingProxyType({rule: MappingProxyType(c) for rule, c in _CONTROLS.items()})
del _CONTROLS
# Sheet controls taken from the header only (siblings of the search field, above it).
HEADER_RULES = ("picker_back", "picker_cancel", "next", "sheet_close")
HEADER_BAND = 60  # the name step's top band, points under the sheet's top edge
# Located on the name step, recorded, never pressed (no rule names it; the deny rule refuses it
# anyway). Searched anywhere in a label (Create, Create group).
CREATE_LABEL = r"(?<!\w)(create|შექმ|созда)"
SEARCH_LABEL = r"search|ძებნა|поиск"
# The search box's description as measured (the board's WhatsApp, New chat, 2026-10-31), compared
# whole after norm(), description only. One rule for the New chat sheet and the member picker
# (both go through search_field). Never "contains", never by position.
SEARCH_DESCS = frozenset({"name, number, @username",
                          # WhatsApp 27.1.19's picker (make-groups live run 4)
                          "name, number, @username or group"})
DENY_WORDS = ("create", "done", "send", "ok", "confirm", "add", "save", "start", "checkmark",
              "tick", "შექმნა", "შექმენი", "შექმენით", "მზადაა", "გაგზავნა", "კარგი",
              "დადასტურება", "დამატება", "შენახვა", "დაწყება",
              "создать", "готово", "отправить", "ок", "подтвердить", "добавить", "сохранить",
              "начать")
# Stems refused at the start of any word, for inflected forms (Georgian and Russian verbs).
DENY_STEMS = ("შექმ", "გაგზავ", "გააგზავ", "დადასტ", "დაადასტ", "დამატ", "დაამატ", "შენახ", "შეინახ",
              "დაწყ", "დაიწყ", "созда", "отправ", "подтверд", "добав", "сохран", "начат",
              "начн", "готов")
# Places a deny word is looked for, by snapshot field: label (AXLabel's slot), title,
# description, identifier, plus help.
PLACES = MappingProxyType({"label": "name", "title": "title", "description": "desc",
                           "identifier": "identifier", "help": "help"})
# The window's own buttons are never pressed (closing WhatsApp's window is not backing out).
WINDOW_CONTROLS = ("AXCloseButton", "AXMinimizeButton", "AXZoomButton", "AXFullScreenButton")

LIST_ROLES = ("AXTable", "AXList", "AXOutline", "AXCollectionView", "AXBrowser")
ROW_ROLES = ("AXCell", "AXRow")
TEXT_FIELDS = ("AXTextField", "AXSearchField")
CONTROL_ROLES = ("AXButton", "AXTextField", "AXSearchField", "AXCheckBox", "AXPopUpButton",
                 "AXMenuButton", "AXRadioButton", "AXSheet", "AXWindow", "AXTabGroup")
KEPT_FIELDS = ("title", "desc", "identifier", "help")
SETTLE = 1.5
# The settle: up to SETTLE_READS reads, SETTLE_GAP seconds apart, until the expected screen is
# proven (about 3 seconds in all, review of live run 1).
SETTLE_READS = 7
SETTLE_GAP = 0.5
SETTLE_WAIT = SETTLE_GAP * (SETTLE_READS - 1)
MAX_BACK = 5
SNAP_LIMIT = 4000


def norm(s) -> str:
    if not isinstance(s, str):
        return ""
    s = unicodedata.normalize("NFKC", s)
    s = "".join(c for c in s if unicodedata.category(c) != "Cf")
    return " ".join(s.split()).casefold()


DENY = re.compile(r"(?<!\w)(" + "|".join(re.escape(w) for w in DENY_WORDS) + r")(?!\w)"
                  r"|(?<!\w)(" + "|".join(re.escape(w) for w in DENY_STEMS) + r")",
                  re.IGNORECASE)
# The only labels ever kept in the output: WhatsApp's own UI words for this flow, compared
# whole after norm(). Anything else (a contact's name on a header button, a window title, a
# chip) is reduced to its shape.
KNOWN_LABELS = frozenset(norm(w) for w in (
    "WhatsApp", "New chat", "New message", "New group", "Next", "Continue", "Back", "Cancel",
    "Close", "Search", "Create", "Create group", "Group subject", "Group name", "Chats",
    "Add participants", "Add members", "Discard", "Discard group", "Group subject",
    "Group subject (optional)", "Group name (optional)",
    "ახალი ჩატი", "ახალი შეტყობინება", "ახალი ჯგუფი", "შემდეგი", "უკან", "გაუქმება",
    "დახურვა", "ძებნა", "შექმნა", "ჯგუფის შექმნა", "ჯგუფის სახელი", "ჩატები",
    "Новый чат", "Новое сообщение", "Новая группа", "Далее", "Продолжить", "Назад", "Отмена",
    "Закрыть", "Поиск", "Создать", "Создать группу", "Название группы", "Чаты"))
# The words a text field's own description may show in the output (live run 1: the search
# field's 23 character description was never recorded). Any other word is reduced to its
# length; a field's value is never read here.
FIELD_WORDS = frozenset((
    "search", "name", "names", "number", "numbers", "phone", "or", "and", "a", "an", "the",
    "for", "by", "to", "of", "enter", "type", "find", "look", "up", "new", "chat", "chats",
    "group", "groups", "contact", "contacts", "people", "person", "member", "members",
    "participant", "participants", "username", "usernames", "email", "country", "code",
    "subject", "optional", "message", "add", "start",
    # WhatsApp's own words on headings and buttons (27.1.19 run 5: a section under the result
    # row could not be told from contacts)
    "more", "other", "others", "invite", "whatsapp", "not", "on", "in", "your", "frequently",
    "contacted", "recent", "recents", "cell", "button", "row", "view", "item", "list",
    "section", "header", "picker", "select", "selected", "checkbox", "checked", "unchecked",
    "maximum", "out", "community", "communities", "link", "via", "share", "qr", "new", "with",
    "ძებნა", "სახელი", "ნომერი", "ან", "поиск", "имя", "имени", "номер", "номеру", "или"))
# Out-of-list headings and buttons also keep their known words (desc, title, help, name, and the
# identifier split into words); any other word is its length.
WORD_ROLES = ("AXHeading", "AXButton")
FIELD_PUNCT = frozenset(",.;:-()?!/'\"…")
# An alert or sheet on screen during the back out: nothing in it is ever pressed.
ALERT_ROLES = ("AXSheet", "AXDialog")
ALERT_SUBROLES = ("AXDialog", "AXSystemDialog")
GROUP_SETTLE = 5


def split_words(s):
    """An identifier's words: doneButton, done_next, create-group read as separate words."""
    if not isinstance(s, str):
        return s
    return re.sub(r"[_.\-/]+", " ", re.sub(r"([a-z])([A-Z])", r"\1 \2", s))


def own_labels(e) -> list:
    return [norm(split_words(e.get(f))) for f in PLACES.values() if norm(e.get(f))]


def denied(e, els=()) -> bool:
    """True when this press must be refused: a deny word or stem in any place of the element,
    or of the text inside it for a row, a window control, or an empty or glyph-only label (no
    letter or digit anywhere, so an unlabelled checkmark or arrow is never pressable)."""
    if e.get("subrole") in WINDOW_CONTROLS:
        return True
    texts = own_labels(e) + (inner_texts(e, els) if e.get("role") in ROW_ROLES else [])
    if not any(ch.isalnum() for t in texts for ch in t):
        return True
    return any(DENY.search(t) for t in texts)


def inner_texts(e, els) -> list:
    p = tuple(e.get("path") or ())
    out = []
    for x in els:
        q = tuple(x.get("path") or ())
        if len(q) > len(p) and q[:len(p)] == p and len(q) - len(p) <= 3:
            out += own_labels(x) + ([norm(x.get("value"))] if norm(x.get("value")) else [])
    return out


def in_list(e, els) -> bool:
    p = tuple(e.get("path") or ())
    roles = {tuple(x.get("path") or ()): x.get("role") for x in els}
    return e.get("role") in ROW_ROLES or any(roles.get(p[:k]) in LIST_ROLES
                                             for k in range(1, len(p)))


def matches(e, els, pattern) -> bool:
    rx = re.compile(r"^(" + pattern + r")$")
    texts = own_labels(e) + (inner_texts(e, els) if e.get("role") in ROW_ROLES else [])
    return any(rx.match(t) for t in texts)


def top_lists(els) -> list:
    """List-like elements not inside another one."""
    lists = [e for e in els if e.get("role") in LIST_ROLES]
    paths = {tuple(e.get("path") or ()) for e in lists}
    return [e for e in lists if not any(tuple(e.get("path") or ())[:k] in paths
                                        for k in range(1, len(e.get("path") or ())))]


def find(els, rule):
    """(element, code): exactly one element the rule names, else control_not_found or
    control_ambiguous."""
    c = CONTROLS[rule]
    hits = [e for e in els if e.get("role") in c["roles"] and matches(e, els, c["label"])]
    if len(hits) == 1:
        return hits[0], "ok"
    return None, "control_not_found" if not hits else "control_ambiguous"


def search_field(els, typed=None):
    """The one text field named search, or described exactly as measured (SEARCH_DESCS; live:
    Name, number, @username), or, once the walk has typed into it, holding exactly the typed
    text (live run 2: the description is gone while the field holds the number). An unnamed
    field is never taken as the search field (review REQ 2: no fallback)."""
    fields = [e for e in els if e.get("role") in TEXT_FIELDS and not in_list(e, els)]
    pick = [e for e in fields if any(re.search(SEARCH_LABEL, t) for t in own_labels(e))
            or norm(e.get("desc")) in SEARCH_DESCS
            or (typed is not None and norm(typed) and norm(e.get("value")) == norm(typed))]
    return (pick[0], "ok") if len(pick) == 1 else (None, "control_not_found" if not pick
                                                    else "control_ambiguous")


def header(els, sheet, typed=None):
    """(field, elements) of a sheet's header, as the live outline has it (D-2026-10-29-08,
    -10): the one search field inside the sheet, and the elements sharing its parent that sit
    wholly above it (back or close, the heading, Next). Contact rows sit in another group under
    the field (in the New chat sheet they are AXButtons carrying the contact's name), so a
    contact saved under a back or next word is never in the header (review I-2). (None, [])
    when the field is not exactly one or has no frame: the header cannot be told."""
    sub = inside(els, sheet)
    field, _ = search_field(sub, typed)
    ff = box(frame(field)) if field else None
    if ff is None:
        return None, []
    up = tuple(field["path"][:-1])
    out = []
    for e in sub:
        f = box(frame(e))
        if e is not field and tuple(e.get("path") or ())[:-1] == up and f and f[1] + f[3] <= ff[1]:
            out.append(e)
    return field, out


def top_left(els, sheet) -> list:
    """The AXButtons in the sheet's top band (bottom within HEADER_BAND points of its top) and
    its left quarter."""
    sf = box(frame(sheet))
    out = []
    for e in inside(els, sheet) if sf else []:
        f = box(frame(e))
        if e.get("role") == "AXButton" and f and f[1] >= sf[1] and \
                f[1] + f[3] <= sf[1] + HEADER_BAND and f[0] + f[2] / 2 <= sf[0] + sf[2] / 4:
            out.append(e)
    return out


def name_back(els, sheet):
    """(element, code): the name step's back button, the one top_left button, when it carries
    a back word. None when there is not exactly one such button or its label is not a back
    word: the step's back cannot be told."""
    tl = top_left(els, sheet)
    if len(tl) != 1:
        return None, "control_not_found" if not tl else "control_ambiguous"
    return find(tl, "name_back")


def picker_exit(els, sheet, typed=None):
    """(element, rule, code): the picker's way out. The back described New chat (26.x) when the
    header has one; else, only when it has none, WhatsApp 27.1.19's Cancel, which must sit in the
    left half of the header (Next is at the right)."""
    e, code = control(els, sheet, "picker_back", typed)
    if code != "control_not_found":
        return e, "picker_back", code
    e, code = control(els, sheet, "picker_cancel", typed)
    sf, f = box(frame(sheet)), box(frame(e)) if e is not None else None
    if e is not None and not (sf and f and f[0] + f[2] / 2 < sf[0] + sf[2] / 2):
        return None, "picker_cancel", "control_not_found"
    return e, "picker_cancel", code


def discard_alert(els, picker):
    """The Discard button of WhatsApp 27.1.19's discard alert, else None. picker is (path,
    frame) of the picker sheet the walk just pressed Cancel on. While the alert is up WhatsApp
    hides the picker's contents (live run 8), so the picker is told by that sheet alone: one
    window, exactly two sheets, the outer one at that path and frame, the alert inside it;
    no control in the outer sheet outside the alert; the alert holds exactly two controls,
    both AXButtons, one Cancel and one Discard."""
    if picker is None or \
            len(windows(els)) > 1:
        return None
    sh = sheets(els)
    if len(sh) != 2:
        return None
    outer, inner = sorted(sh, key=lambda e: len(e.get("path") or ()))
    op = list(outer.get("path") or ())
    if op != list(picker[0]) or frame(outer) != picker[1] or \
            list(inner.get("path") or ())[:len(op)] != op or len(inner["path"]) <= len(op):
        return None
    within = inside(els, inner)
    ids = {id(e) for e in within} | {id(inner)}
    roles = CONTROL_ROLES + ROW_ROLES
    if any(e.get("role") in roles for e in inside(els, outer) if id(e) not in ids):
        return None
    ctl = [e for e in within if e.get("role") in roles]
    if len(ctl) != 2 or any(e.get("role") != "AXButton" for e in ctl):
        return None
    cancel = [e for e in ctl if matches(e, els, CONTROLS["picker_cancel"]["label"])]
    disc = [e for e in ctl if matches(e, els, CONTROLS["discard"]["label"])]
    if len(cancel) != 1 or len(disc) != 1 or cancel[0] is disc[0]:
        return None
    return disc[0]


def creates(els):
    """Every control inside els carrying a create word (recorded on the name step, never
    pressed)."""
    return [e for e in els if e.get("role") in ("AXButton", "AXCell", "AXRow")
            and any(re.search(CREATE_LABEL, t) for t in own_labels(e))]


def control(els, sheet, rule, typed=None):
    """(element, code) for a sheet control: the header ones from the header only, the name
    step's back by position, New group anywhere in the sheet (it sits in the list, live)."""
    if rule in HEADER_RULES:
        field, head = header(els, sheet, typed)
        if field is None:
            return None, "header_unknown"
        return find(head, rule)
    if rule == "name_back":
        return name_back(els, sheet)
    return find(inside(els, sheet), rule)


def input_source_bubble(els, top) -> bool:
    """True when the window at path top is macOS's input source bubble (first real tap, Air:
    a small window shown as WhatsApp's own, holding exactly one AXButton whose identifier is
    InputSource): nothing else is in it."""
    win = [e for e in els if tuple(e.get("path") or ()) == top]
    rest = [e for e in els if tuple(e.get("path") or ())[:1] == top
            and len(e.get("path") or ()) > 1]
    return len(win) == 1 and win[0].get("role") == "AXWindow" and len(rest) == 1 and \
        rest[0].get("role") == "AXButton" and rest[0].get("identifier") == "InputSource" and \
        not any(rest[0].get(f) for f in ("title", "value", "help"))


def windows(els) -> set:
    """The top-level windows on screen, leaving out the input source bubble."""
    tops = {tuple(e.get("path") or ())[:1] for e in els if e.get("path")}
    return {t for t in tops if not input_source_bubble(els, t)}


def sheets(els) -> list:
    """Every sheet or dialog on screen (WhatsApp's New chat screen and picker are AXSheets in
    the main window, D-2026-10-29-08; so is a real alert)."""
    return [e for e in els if e.get("role") in ALERT_ROLES or e.get("subrole") in ALERT_SUBROLES]


def inside(els, sheet) -> list:
    p = tuple(sheet.get("path") or ())
    return [e for e in els if len(e.get("path") or ()) > len(p) and tuple(e["path"][:len(p)]) == p]


def flow_sheet(els, typed=None):
    """(kind, sheet): "picker" when the one sheet on screen has the picker's way out
    (picker_exit: the back described New chat, or 27.1.19's Cancel at the left) and Next, each
    exactly once in its header; "new_chat" when its header
    has close and no Next and the sheet has New group; "name" when it has no search field, one
    button top left (top_left) and exactly one create control; "none" when no sheet is
    on screen; "alert" for anything else (a sheet or dialog without those features, more than
    one, a header that cannot be told, or a second window: an alert in its own window, review
    M-1)."""
    if len(windows(els)) > 1:
        return "alert", None
    sh = sheets(els)
    if not sh:
        return "none", None
    if len(sh) != 1:
        return "alert", None
    field, head = header(els, sh[0], typed)
    has = {r: find(head, r)[1] == "ok" for r in HEADER_RULES}
    if field is not None and has["next"] and picker_exit(els, sh[0], typed)[2] == "ok":
        return "picker", sh[0]
    if field is not None and has["sheet_close"] and not has["next"] and \
            find(inside(els, sh[0]), "new_group")[1] == "ok":
        return "new_chat", sh[0]
    if field is None and len(top_left(els, sh[0])) == 1 and \
            len(creates(inside(els, sh[0]))) == 1:
        return "name", sh[0]
    return "alert", None


def shape(e):
    fields = [f for f in ("title", "value", "desc", "name", "help", "identifier")
              if norm(e.get(f))]
    return {"fields": fields, "len": [len(norm(e.get(f))) for f in fields],
            "digits": any(ch.isdigit() for f in fields for ch in norm(e.get(f)))}


def outline(snap):
    """Every element: role, subrole, depth, parent, frame. A label is kept only on a control
    outside any list or table, and only when it is one of KNOWN_LABELS (never a value);
    everything else, and every list row and what is inside it, is shape only."""
    els = snap.get("elements", [])
    idx = {tuple(e.get("path") or ()): i for i, e in enumerate(els)}
    rows = []
    for i, e in enumerate(els):
        p = tuple(e.get("path") or ())
        rec = {"i": i, "d": len(p), "par": idx.get(p[:-1]), "role": e.get("role"),
               "subrole": e.get("subrole"), "frame": frame(e), "in_list": in_list(e, els)}
        kept = {}
        if not rec["in_list"] and e.get("role") in CONTROL_ROLES:
            for f in KEPT_FIELDS:
                v = e.get(f)
                if isinstance(v, str) and norm(v) in KNOWN_LABELS:
                    kept[f] = v
        rec["labels" if kept else "shape"] = kept if kept else shape(e)
        if not rec["in_list"] and e.get("role") in TEXT_FIELDS + WORD_ROLES:
            words = {f: field_words(e.get(f)) for f in ("desc", "title", "help", "name")
                     if norm(e.get(f))}
            if e.get("role") in WORD_ROLES and norm(e.get("identifier")):
                words["identifier"] = field_words(split_words(e.get("identifier")))
            if words:
                rec["words"] = words
        rows.append(rec)
    return {"ok": snap.get("ok"), "frontmost": snap.get("frontmost"),
            "windows": snap.get("windows"), "elements": len(els), "outline": rows}


def field_words(v) -> list:
    """A text field's description word by word: a word of FIELD_WORDS or a mark of
    FIELD_PUNCT as is, anything else as its length."""
    return [t if t in FIELD_WORDS or t in FIELD_PUNCT else len(t)
            for t in re.findall(r"\w+|[^\w\s]", norm(v))]


def frame(e):
    try:
        return [round(float(v)) for v in list(e["pos"]) + list(e["size"])]
    except (KeyError, TypeError, ValueError):
        return None


def ref(e, els):
    """Where a control is, by index, with its kept labels (for Dispatch to name it)."""
    i = els.index(e)
    o = outline({"elements": els})["outline"][i]
    return {"i": i, "role": e.get("role"), **({"labels": o["labels"]} if "labels" in o else {})}


# ---- the picker reads (step 4), label-free: roles, frames and counts only ----
ROWLIKE_ROLES = ("AXCell", "AXRow", "AXGroup", "AXButton", "AXStaticText", "AXCheckBox")
ROW_H = (30, 80)  # a contact row is about 44 points tall (the New chat sheet's rows: 43)
LIST_ATTRS = ("AXVisibleChildren", "AXRows", "AXContents", "AXChildrenInNavigationOrder")
GRID_COLS = 3
GRID_STEP = 22
GRID_MAX = 120


def box(f):
    return f if isinstance(f, list) and len(f) == 4 else None


def band(els, sheet, field):
    """(x0, y0, x1, y1): the part of the sheet below its first section heading under the
    search field (below the field when there is no heading), inset from the sheet's edges."""
    sf, ff = box(frame(sheet)), box(frame(field))
    if sf is None or ff is None:
        return None
    top = ff[1] + ff[3]
    heads = sorted(f[1] + f[3] for f in (box(frame(e)) for e in inside(els, sheet)
                                         if e.get("role") == "AXHeading") if f and f[1] >= top)
    return (sf[0] + 16, heads[0] if heads else top, sf[0] + sf[2] - 16, sf[1] + sf[3] - 4)


def rowlike(e, b) -> bool:
    f = box(e.get("frame") if "frame" in e else frame(e))
    return bool(b and f and e.get("role") in ROWLIKE_ROLES and ROW_H[0] <= f[3] <= ROW_H[1]
                and f[2] >= (b[2] - b[0]) / 2 and b[1] <= f[1] and f[1] + f[3] <= b[3] + 4)


def summary(items, b) -> dict:
    """How many row-like items (distinct frames: a group and its text, or several hit points on
    one row, are one row), their roles and frames (no text)."""
    rows = [{"role": e.get("role"), "frame": box(e.get("frame") if "frame" in e else frame(e))}
            for e in items]
    hits = [r for r, e in zip(rows, items) if rowlike(e, b)]
    frames = sorted({tuple(r["frame"]) for r in hits})
    return {"items": len(rows), "rowlike": len(frames), "rowlike_roles": sorted(
        {r["role"] for r in hits}), "rowlike_frames": [list(f) for f in frames][:60]}


def grid(b) -> list:
    if not b:
        return []
    xs = [round(b[0] + (b[2] - b[0]) * (i + 1) / (GRID_COLS + 1)) for i in range(GRID_COLS)]
    ys = list(range(round(b[1]) + GRID_STEP // 2, round(b[3]), GRID_STEP))
    return [(x, y) for y in ys for x in xs][:GRID_MAX]


def signature(els, sheet, typed=None) -> list:
    """The picker's list under its header, compared in memory only (never output): path, role,
    frame, text. The header (the search field, its clear button) is left out: a value write that
    lands in the field without WhatsApp filtering changes only the header (review I-1)."""
    field, _ = header(els, sheet, typed)
    up = tuple(field["path"][:-1]) if field else None
    return [(tuple(e["path"]), e.get("role"), frame(e), tuple(e.get(f) for f in
            ("title", "value", "desc", "name", "help"))) for e in inside(els, sheet)
            if up is None or tuple(e["path"][:len(up)]) != up]


def selected_count(els, sheet, typed=None):
    """(count, how many numbers): the first whole number in the one heading of the header
    (live: Add members 0/1024), else None."""
    _, head = header(els, sheet, typed)
    hs = [e for e in head if e.get("role") == "AXHeading"]
    if len(hs) != 1:
        return None, 0
    nums = re.findall(r"\d+", " ".join(own_labels(hs[0])))
    return (int(nums[0]) if nums else None), len(nums)


# WhatsApp's own buttons in the picker's list that are not contacts (27.1.19 run 6: a "More"
# section under the results holds New contact), told by the whole label. Never pressed (no rule
# names them).
NOT_ROWS = r"new contact|ახალი კონტაქტი|новый контакт"


def result_rows(els, sheet, typed=None):
    """(rows, code): the AXGroup of each distinct row-like frame in the band under the header,
    leaving out WhatsApp's own New contact button (NOT_ROWS); code row_shape_unknown when a row
    frame has no AXGroup or several."""
    field, _ = header(els, sheet, typed)
    b = band(els, sheet, field) if field else None
    frames = {}
    for e in inside(els, sheet):
        if e.get("role") == "AXButton" and matches(e, els, NOT_ROWS):
            continue
        if rowlike(e, b):
            frames.setdefault(tuple(box(frame(e))), []).append(e)
    rows = []
    for f in sorted(frames):
        gs = [e for e in frames[f] if e.get("role") == "AXGroup"]
        if len(gs) != 1:
            return [], "row_shape_unknown"
        rows.append(gs[0])
    return rows, "ok"


def rows_code(rows) -> str:
    """The stop code when a search did not find exactly one row: number_not_found for none (the
    page's words key on it; the board said no_result_row), several_result_rows for two or more."""
    return "number_not_found" if not rows else "several_result_rows"


def row_text(els, row):
    """(text, code): the row's one child in the snapshot, an AXStaticText inside the row's
    frame; row_text_not_found when the row has no child or it is not such a text,
    row_text_ambiguous when the row has several children."""
    p = list(row["path"])
    kids = [e for e in els if len(e["path"]) == len(p) + 1 and e["path"][:-1] == p]
    if len(kids) > 1:
        return None, "row_text_ambiguous"
    rf, kf = box(frame(row)), box(frame(kids[0])) if kids else None
    if not kids or kids[0].get("role") != "AXStaticText" or not rf or not kf or not (
            rf[0] <= kf[0] and rf[1] <= kf[1] and kf[0] + kf[2] <= rf[0] + rf[2]
            and kf[1] + kf[3] <= rf[1] + rf[3]):
        return None, "row_text_not_found"
    return kids[0], "ok"


def selected_strip(els, sheet, typed=None) -> list:
    """The AXButtons between the search field and the list (live run 5: after the tick the
    search clears, the row leaves the list and the ticked contact shows as one chip there):
    inside the sheet, wholly below the field and wholly above the first heading under it.
    [] when the field or such a heading cannot be found: the strip cannot be told."""
    field, _ = header(els, sheet, typed)
    ff = box(frame(field)) if field else None
    if ff is None:
        return []
    top = ff[1] + ff[3]
    heads = sorted(f[1] for f in (box(frame(e)) for e in inside(els, sheet)
                                  if e.get("role") == "AXHeading") if f and f[1] >= top)
    if not heads:
        return []
    out = []
    for e in inside(els, sheet):
        f = box(frame(e))
        if e.get("role") == "AXButton" and f and f[1] >= top and f[1] + f[3] <= heads[0]:
            out.append(e)
    return out


CHIP_FIELDS = ("value", "desc", "title", "name")


MIN_DIGITS = 8  # the unsaved rule's shortest number (brief 2026-11-01 picker unsaved rule)


def digits_match(row, chip, typed) -> bool:
    """The unsaved rule (live run 9: the row reads the number spaced and comma'd, the chip
    formats it differently, so no field equals another): the row's description and the chip's
    value each carry exactly the typed number's digits, all non-digits removed, at least
    MIN_DIGITS of them. In memory only."""
    want = digits_of(typed)
    return (len(want) >= MIN_DIGITS and digits_of(row.get("desc")) == want
            and digits_of(chip.get("value")) == want)


def selected_after(els, sheet, row, typed=None):
    """(ok, info) after the row press: the header's count reads 1 AND the strip above the list
    holds exactly one chip AND either one of the chip's texts equals the pressed row's name
    (its description, compared whole after norm(); a saved contact, live run 8) or the row's
    description and the chip's value carry exactly the typed digits (digits_match; an unsaved
    number, live run 9). In memory only; only true or false is kept."""
    count1, _ = selected_count(els, sheet, typed)
    chips = selected_strip(els, sheet, typed)
    name = norm(row.get("desc"))
    reads = len(chips) == 1 and bool(name) and any(norm(chips[0].get(f)) == name
                                                   for f in CHIP_FIELDS)
    digits = len(chips) == 1 and digits_match(row, chips[0], typed)
    return (reads or digits) and count1 == 1, {"count_after": count1, "chips": len(chips),
                                               "chip_reads_row": reads,
                                               "chip_digits_match": digits}



def digits_of(s) -> str:
    return re.sub(r"\D", "", norm(s))


def expect_of(e) -> dict:
    """What the live element must still be at the press: the snapshot's frame and texts."""
    return {"frame": frame(e), "texts": tuple(e.get(f) for f in
                                              ("title", "value", "desc", "name", "help"))}


class Walk:
    def __init__(self, native):
        self.n, self.steps, self.attempted = native, [], False
        self.typed = None  # the search text once written: the filled field's only mark

    def snap(self):
        s = self.n.snapshot()
        return s, s.get("elements", [])

    def press(self, step, rule, e, els, row=None):
        if rule not in STEP_PRESS.get(step, ()):
            return "press_not_allowed"
        if denied(e, els):
            return "press_denied"
        self.attempted = True
        code = self.n.press(e["path"], e.get("role"), rule, expect_of(e),
                            **({"row": (list(row["path"]), expect_of(row))} if row else {}))
        if code == "ok":
            self.n.sleep(SETTLE)
        return code

    def settle(self, proven):
        """(snapshot, elements, kind, sheet, reads): re-read until proven(kind, sheet, elements)
        holds or SETTLE_READS reads have been made, SETTLE_GAP seconds apart, and return the
        last read. Classifying is left to the caller, on that last read."""
        for i in range(SETTLE_READS):
            if i:
                self.n.sleep(SETTLE_GAP)
            s, els = self.snap()
            kind, sheet = flow_sheet(els, self.typed)
            if proven(kind, sheet, els):
                break
        return s, els, kind, sheet, i + 1

    def record(self, step, code, snap, **extra):
        self.steps.append({"step": step, "code": code, **extra, **outline(snap)})
        return code == "ok"

    def run(self, number):
        """(step stopped at, code), or (None, "ok"). Step 0 raises WhatsApp with the sender's
        own frontmost rung and stops unless WhatsApp is frontmost after it (review M-4); each
        step proves its screen before the next one starts."""
        fcode, used, front = self.n.make_frontmost()
        code = fcode if fcode != "ok" else "ok" if front is True else "not_frontmost"
        self.steps.append({"step": 0, "code": code, "used": used, "frontmost_after": front})
        if code != "ok":
            return 0, code
        s, els, kind, _, r = self.settle(
            lambda k, _sh, els: k == "none" and find(els, "new_chat")[1] == "ok")
        start, code = find(els, "new_chat")
        if code == "ok" and kind != "none":
            code = "screen_not_reached"  # step 1: the main window shows no sheet
        if not self.record(1, code, s, control=ref(start, els) if start else None,
                           settle_reads=r):
            return 1, code
        code = self.press(2, "new_chat", start, els)
        s, els, kind, sheet, r = self.settle(lambda k, _sh, _e: k == "new_chat")
        if code == "ok" and kind != "new_chat":
            code = "screen_not_reached"  # step 2: the New chat sheet
        if not self.record(2, code, s, settle_reads=r):
            return 2, code
        e, code = control(els, sheet, "new_group")
        r = 0
        if e is not None:
            code = self.press(3, "new_group", e, els)
            s, els, kind, sheet, r = self.settle(lambda k, _sh, _e: k == "picker")
        if code == "ok" and kind != "picker":
            code = "screen_not_reached"  # step 3: the picker sheet
        if not self.record(3, code, s, settle_reads=r):
            return 3, code
        stopped, code, s, els = self.measure(number, sheet, els)
        if stopped is not None:
            return stopped, code
        return self.select(s, els)

    def reads(self, sheet, field, els) -> dict:
        """Every read of the picker, label-free. Never presses or selects anything."""
        b = band(els, sheet, field)
        sp = list(sheet["path"])
        groups = [sp] + [e["path"] for e in inside(els, sheet) if e.get("role") == "AXGroup"]
        attrs = self.n.attr_lists(groups, LIST_ATTRS)
        hits = self.n.hit_test(grid(b))
        return {"band": list(b) if b else None,
                "snapshot": summary(inside(els, sheet), b),
                "deep": summary(self.n.deep_snapshot(sp), b),
                "attrs": [{"group": i, "attr": a, "err": (r or {}).get("err"),
                           **summary((r or {}).get("items") or [], b)}
                          for i, got in enumerate(attrs) for a, r in sorted(got.items())],
                "hit": {"points": len(grid(b)), **summary([h for h in hits if h], b)}}

    def measure(self, number, sheet, els):
        """Step 4: the search, then the reads; if the list under the header did not change, the
        wake (only into the search field, proven focused) and the reads again. (stopped, code,
        snapshot, elements)."""
        before = signature(els, sheet)
        field, code = search_field(inside(els, sheet))
        if field is None:
            self.record(4, code, {"elements": els})
            return 4, code, None, els
        code = self.n.set_value(field["path"], number)
        if code != "ok":
            self.record(4, code, {"elements": els})
            return 4, code, None, els
        self.typed = number
        self.n.sleep(SETTLE * 2)
        s, els, kind, sheet, r = self.settle(lambda k, _sh, _e: k == "picker")
        if kind != "picker":
            self.record(4, "screen_not_reached", s, settle_reads=r)
            return 4, "screen_not_reached", s, els
        changed = signature(els, sheet, self.typed) != before
        out = {"search_changed": changed, "settle_reads": r,
               "reads": self.reads(sheet, field, els)}
        if not changed:
            focused = self.n.focused_is(field["path"]) is True
            out["focused_is_search_field"] = focused
            out["wake"] = self.n.wake_search(field["path"], number) if focused \
                else "skipped_not_focused"
            if focused:
                self.n.sleep(SETTLE * 2)
            s, els, kind, sheet, r = self.settle(lambda k, _sh, _e: k == "picker")
            out["settle_reads_after_wake"] = r
            if kind != "picker":
                self.record(4, "screen_not_reached", s, **out)
                return 4, "screen_not_reached", s, els
            out["changed_after_wake"] = signature(els, sheet, self.typed) != before
            out["reads_after_wake"] = self.reads(sheet, field, els)
        self.record(4, "ok", s, **out)
        return None, "ok", s, els

    def select(self, s, els):
        """Step 5: with exactly one result row, its own press, then a re-read: the row reads
        selected (its value changed and holds no negation) and the header's count went 0 to 1.
        Step 6: Next in the picker's header, then the name step read (subject field, Create
        control) and recorded. Create is never pressed and no name is typed."""
        kind, sheet = flow_sheet(els, self.typed)
        if kind != "picker":
            self.record(5, "screen_not_reached", s)
            return 5, "screen_not_reached"
        rows, code = result_rows(els, sheet, self.typed)
        info = {"rows_found": len(rows)}
        if code == "ok" and len(rows) != 1:
            code = rows_code(rows)
        count0, nums0 = selected_count(els, sheet, self.typed)
        info.update(count_before=count0, count_numbers=nums0)
        if code == "ok" and count0 != 0:
            code = "count_not_zero" if count0 is not None else "count_unreadable"
        if code != "ok":
            self.record(5, code, s, **info)
            return 5, code
        row = rows[0]
        text, code = row_text(els, row)
        if code == "ok":
            code = self.press(5, "picker_text", text, els, row=row)
        if code != "ok":
            self.record(5, code, s, **info)
            return 5, code
        s, els, kind, sheet, r = self.settle(
            lambda k, sh, els: k == "picker" and self.ticked(els, sh, row))
        info["settle_reads"] = r
        if kind != "picker":
            self.record(5, "screen_not_reached", s, **info, kind_after=kind)
            return 5, "screen_not_reached"
        ok, after = selected_after(els, sheet, row, self.typed)
        info.update(after)
        code = "ok" if ok else "row_not_selected"
        if not self.record(5, code, s, **info):
            return 5, code
        nxt, code = control(els, sheet, "next", self.typed)
        r = 0
        if nxt is not None:
            code = self.press(6, "next", nxt, els)
            s, els, kind, sheet, r = self.settle(lambda k, _sh, _e: k == "name")
        else:
            s, els = self.snap()
            kind, sheet = flow_sheet(els, self.typed)
        if code == "ok" and kind != "name":
            code = "screen_not_reached"
        name = {}
        if sheet is not None and kind == "name":
            sub = inside(els, sheet)
            cr = creates(sub)
            name = {"subject_fields": [ref(e, els) for e in sub if e.get("role") in TEXT_FIELDS],
                    "create_controls": [ref(e, els) for e in cr],
                    "create_frame": frame(cr[0]) if len(cr) == 1 else None}
        self.record(6, code, s, kind_after=kind, name_step=name, settle_reads=r)
        return (None, "ok") if code == "ok" else (6, code)

    def ticked(self, els, sheet, row):
        """The proven tick: the count 0 to 1, exactly one chip, and the chip reads the row's
        name or carries the typed number's digits (selected_after)."""
        return selected_after(els, sheet, row, self.typed)[0]

    def back_out(self):
        """Step 7: on the name step press its back, on the picker its way out (picker_exit: the
        back described New chat, or 27.1.19's Cancel), on the New chat sheet its close; done when the main window shows no sheet and its new
        chat control. Each screen is re-read and recorded before its press. Any other sheet or
        dialog, or a second window, is an alert: nothing in it is pressed, except, once and only
        right after the walk's own picker_cancel, Discard in WhatsApp 27.1.19's discard alert
        (discard_alert)."""
        last, discarded, cancelled_on = None, False, None
        for _ in range(MAX_BACK + 2):
            picker = cancelled_on if last == "picker_cancel" and not discarded else None
            s, els, kind, sheet, r = self.settle(
                lambda k, _sh, els: k in BACKOUT_PRESS or
                (k == "none" and find(els, "new_chat")[1] == "ok") or
                discard_alert(els, picker) is not None)
            disc = discard_alert(els, picker) if kind == "alert" else None
            if disc is not None:
                # 27.1.19: the walk's own Cancel asked Discard (two or more members ticked)
                discarded, last = True, "discard"
                code = self.press(7, "discard", disc, els)
                self.steps.append({"step": 7, "code": code, "kind": "discard_alert",
                                   "pressed": "discard"})
                if code != "ok":
                    self.record(7, "backout_" + code, s, main_window=False)
                    return "backout_" + code
                continue
            if kind == "alert":
                self.record(7, "backout_alert", s, main_window=False, settle_reads=r)
                return "backout_alert"
            if kind == "none":
                ok = find(els, "new_chat")[1] == "ok"
                code = "ok" if ok else "backout_main_not_proven"
                self.record(7, code, s, main_window=ok, settle_reads=r)
                return code
            rule = BACKOUT_PRESS[kind]
            if kind == "picker":
                back, rule, bcode = picker_exit(els, sheet, self.typed)
            else:
                back, bcode = control(els, sheet, rule, self.typed)
            if back is None:
                self.record(7, "backout_" + bcode, s, main_window=False, settle_reads=r)
                return "backout_" + bcode
            code = self.press(7, rule, back, els)
            last, cancelled_on = rule, (list(sheet["path"]), frame(sheet))
            self.steps.append({"step": 7, "code": code, "kind": kind, "pressed": rule})
            if code != "ok":
                self.record(7, "backout_" + code, s, main_window=False)
                return "backout_" + code
        s, els = self.snap()
        self.record(7, "backout_incomplete", s, main_window=False)
        return "backout_incomplete"


def walk(number, native, group_ids, is_saved):
    """The one-number measure walk (the board's tool B select round, kept for its tests; the product
    makes groups through group_create.create). The label-free reading. Refuses before any action unless WhatsApp already runs.
    group_ids() is the set of group session ids in WhatsApp's DB (None when unreadable). The
    back out runs in a finally (review M-3) whenever the walk pressed anything, after a stop or
    an exception alike; a walk that pressed nothing leaves the screen as it found it."""
    if native.pid() is None:
        return {"result": "whatsapp_not_running"}
    digits = re.sub(r"\D", "", number)
    before = group_ids()
    out = {"saved_contact": is_saved(digits)}
    w = Walk(native)
    stopped, code, back = "exception", "exception", "not_needed"
    try:
        stopped, code = w.run(number)
    except Exception as e:  # noqa: BLE001  recorded; the back out still runs below
        out["exception"] = type(e).__name__
    finally:
        if w.attempted:
            try:
                back = w.back_out()
            except Exception as e:  # noqa: BLE001  the flow is then reported open
                back = "backout_exception"
                out["backout_exception"] = type(e).__name__
    native.sleep(GROUP_SETTLE)
    after = group_ids()
    ok = isinstance(before, (set, frozenset)) and isinstance(after, (set, frozenset))
    new = len(set(after) - set(before)) if ok else None
    done = back in ("ok", "not_needed")
    out.update(groups_before=len(before) if ok else None, groups_after=len(after) if ok
               else None, new_group_sessions=new, steps=w.steps, stopped_at=stopped,
               backout=back, result=code if stopped is not None else ("ok" if done else back))
    out["group_count_rose"] = rose = not ok or new > 0
    if rose:
        out["result"] = "FAILURE_group_count_rose"
    out["flow_open"] = not done
    m = next((x for x in w.steps if x["step"] == 4 and x["code"] == "ok"), None)
    if m:
        rd = [m["reads"]] + ([m["reads_after_wake"]] if "reads_after_wake" in m else [])
        by = {}
        for r in rd:
            for k in ("snapshot", "deep", "hit"):
                by[k] = max(by.get(k, 0), r[k]["rowlike"])
            for a in r["attrs"]:
                by[a["attr"]] = max(by.get(a["attr"], 0), a["rowlike"])
        out["rows_by_read"], out["rows_readable"] = by, any(by.values())
    sel = next((x for x in w.steps if x["step"] == 5), None)
    if sel:
        out["select"] = {k: sel.get(k) for k in ("code", "rows_found", "count_before",
                                                  "count_after", "chips", "chip_reads_row",
                                                  "chip_digits_match")}
    nm = next((x for x in w.steps if x["step"] == 6), None)
    if nm:
        out["name_step"] = {"code": nm["code"], "kind": nm.get("kind_after"),
                            "subject_fields": len(nm["name_step"].get("subject_fields", [])),
                            "create_controls": nm["name_step"].get("create_controls", [])}
    return out


# ---- the real side: read-only DB access and the AX calls ----

def ro(db: Path) -> sqlite3.Connection:
    con = sqlite3.connect("file:" + urllib.parse.quote(str(db)) + "?mode=ro", uri=True)
    con.execute("PRAGMA query_only=ON")
    return con


class RealNative:
    """The only native calls the walk makes, through sender.axnative."""

    def __init__(self):
        self.ax = axnative

    def pid(self):
        return self.ax.whatsapp_pid()

    def snapshot(self):
        pid = self.ax.whatsapp_pid()
        if pid is None:
            return {"ok": False, "error": "no_process", "elements": []}
        return self.ax.snapshot_once(pid, SNAP_LIMIT)

    def make_frontmost(self):
        """The sender's own frontmost rung (ax.make_frontmost: AXFrontmost, else AXRaise on
        WhatsApp's window). It never starts WhatsApp."""
        from . import ax
        return ax.make_frontmost(native=self.ax)

    def press(self, path, role, rule, expect=None, row=None):
        """AXPress on the element at path after the live re-check. With row (its path and
        expect), the element must be the one and only child of that row, the row still the
        snapshot's AXGroup, and path the row's path plus [0]."""
        a = self.ax
        _, lib = a._libs()

        def act(el):
            # The live element read by the snapshot's own reader, with the texts inside it,
            # must still be the rule's control (role and label), the very element the snapshot
            # proved (its frame and texts, expect) and pass the deny rule.
            els = self.live_els(el, path)
            live = els[0]
            if live.get("role") != role or role not in CONTROLS[rule]["roles"]:
                return "role_changed"
            if not matches(live, els, CONTROLS[rule]["label"]):
                return "control_changed"
            if expect is not None and expect_of(live) != expect:
                return "control_moved"
            if denied(live, els):
                return "press_denied"
            if "AXPress" not in a.action_names(el):
                return "no_action"
            return "ok" if lib.AXUIElementPerformAction(el, a.cfstr("AXPress")) == a.AX_OK \
                else "press_failed"
        pid = a.whatsapp_pid()
        if pid is None:
            return "no_process"
        if row is None:
            return a.at_path(pid, path, act)
        rpath, rexpect = list(row[0]), row[1]
        if list(path) != rpath + [0]:
            return "row_text_not_found"

        def via_row(rel):
            live = a._element(rel, rpath)
            if live.get("role") != "AXGroup" or expect_of(live) != rexpect:
                return "row_moved"
            held = []
            try:
                kids = self._children(rel, held)
                if len(kids) != 1:
                    return "row_text_ambiguous" if kids else "row_text_not_found"
                return act(kids[0])
            finally:
                self._release(held)
        return a.at_path(pid, rpath, via_row)

    # -- the picker reads: read only, nothing here presses, selects or clicks --
    def deep_snapshot(self, path, limit=6000):
        """The sheet and everything under it, no depth cap (an element cap only)."""
        out = []

        def go(el):
            held = []
            def down(x, p):
                if len(out) >= limit:
                    return
                out.append(self.ax._element(x, p))
                for i, k in enumerate(self._children(x, held, cap=None)):
                    down(k, p + [i])
            try:
                down(el, list(path))
            finally:
                self._release(held)
            return "ok"
        pid = self.ax.whatsapp_pid()
        return out if pid is not None and self.ax.at_path(pid, path, go) == "ok" else out

    def attr_lists(self, paths, names):
        """For each path, each named attribute: its AX error and the role and frame of each
        element it lists."""
        a = self.ax
        cf, _ = a._libs()
        res = []

        def read(el):
            got = {}
            for n in names:
                err, ref = a.copy_attr(el, n)
                items = []
                if err == a.AX_OK and ref:
                    try:
                        if cf.CFGetTypeID(ref) == cf.CFArrayGetTypeID():
                            for i in range(min(cf.CFArrayGetCount(ref), 500)):
                                x = cf.CFArrayGetValueAtIndex(ref, i)
                                items.append({"role": a.attr(x, "AXRole"), "frame": frame(
                                    {"pos": a.attr(x, "AXPosition"),
                                     "size": a.attr(x, "AXSize")})})
                    finally:
                        cf.CFRelease(ref)
                got[n] = {"err": err, "items": items}
            res.append(got)
            return "ok"
        pid = a.whatsapp_pid()
        for p in paths:
            if pid is None or a.at_path(pid, p, read) != "ok":
                res.append({})
        return res

    def hit_test(self, points):
        """AXUIElementCopyElementAtPosition at each point: the role and frame found there.
        Read only: it asks what is under a point, it never posts a click."""
        a = self.ax
        cf, lib = a._libs()
        lib.AXUIElementCopyElementAtPosition.restype = ctypes.c_int32
        lib.AXUIElementCopyElementAtPosition.argtypes = [
            ctypes.c_void_p, ctypes.c_float, ctypes.c_float, ctypes.POINTER(ctypes.c_void_p)]
        pid = a.whatsapp_pid()
        if pid is None or not a.trusted():
            return []
        out = []
        with a.App(pid) as app:
            for x, y in points:
                ref = ctypes.c_void_p()
                if lib.AXUIElementCopyElementAtPosition(app.el, x, y, ctypes.byref(ref)) \
                        != a.AX_OK or not ref.value:
                    out.append(None)
                    continue
                try:
                    out.append({"role": a.attr(ref.value, "AXRole"), "frame": frame(
                        {"pos": a.attr(ref.value, "AXPosition"),
                         "size": a.attr(ref.value, "AXSize")})})
                finally:
                    cf.CFRelease(ref.value)
        return out

    def focused_is(self, path):
        """True only when WhatsApp's focused element is the very element at path (CFEqual)."""
        a = self.ax
        cf, _ = a._libs()
        cf.CFEqual.restype = ctypes.c_bool
        cf.CFEqual.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        pid = a.whatsapp_pid()
        if pid is None or not a.trusted():
            return False
        with a.App(pid) as app:
            el, held = a._resolve(app, path)
            try:
                err, foc = a.copy_attr(app.el, "AXFocusedUIElement")
                if el is None or err != a.AX_OK or not foc:
                    return False
                try:
                    return bool(cf.CFEqual(el, foc))
                finally:
                    cf.CFRelease(foc)
            finally:
                for h in held:
                    cf.CFRelease(h)

    def wake_search(self, path, text):
        """The sender's wake (axnative.wake_element: space then delete to WhatsApp's pid) into
        the search field at path, only while it is focused and holds exactly the number. Its
        press is disabled here, so a field that is not focused gets no keys and no press. Each
        key goes alone, right after WhatsApp's focused element is re-proven to be the field
        (CFEqual, focused_is): a focus move onto a row stops the keys (review M-2)."""
        a = self.ax
        pid = a.whatsapp_pid()
        if pid is None:
            return "no_process"
        out = []

        def keys_one_by_one(keys):
            for k in keys:
                if self.focused_is(path) is not True:
                    return False
                if not a.post_keys(pid, [k]):
                    return False
            return True

        def go(el):
            out[:] = a.wake_element(
                el, lambda b: isinstance(b.get("value"), str) and b["value"] == text,
                role=lambda e: a.attr(e, "AXRole"), read=a.read_text_box,
                focused=lambda e: a.attr(e, "AXFocused") is True, press=lambda e: False,
                post=keys_one_by_one, sleep=self.sleep)
            return out[0]
        return a.at_path(pid, path, go)

    def live_els(self, el, path, depth=3):
        """el and its descendants up to depth levels, each read by axnative._element."""
        a, held = self.ax, []
        els = [a._element(el, list(path))]

        def down(x, p, d):
            for i, k in enumerate(self._children(x, held) if d else []):
                els.append(a._element(k, p + [i]))
                down(k, p + [i], d - 1)
        try:
            down(el, list(path), depth)
        finally:
            self._release(held)
        return els

    def _children(self, x, held, cap=50):
        a = self.ax
        cf, _ = a._libs()
        err, kids = a.copy_attr(x, "AXChildren")
        if err != a.AX_OK or not kids:
            return []
        held.append(kids)
        if cf.CFGetTypeID(kids) != cf.CFArrayGetTypeID():
            return []
        n = cf.CFArrayGetCount(kids)
        return [cf.CFArrayGetValueAtIndex(kids, i) for i in range(n if cap is None else
                                                                  min(n, cap))]

    def _release(self, held):
        cf, _ = self.ax._libs()
        for h in held:
            cf.CFRelease(h)

    def set_value(self, path, text):
        a = self.ax
        _, lib = a._libs()

        def put(el):
            if a.attr(el, "AXRole") not in TEXT_FIELDS:
                return "not_text_field"
            if not a._settable(el, "AXValue"):
                return "not_settable"
            return "ok" if lib.AXUIElementSetAttributeValue(
                el, a.cfstr("AXValue"), a.cfstr(text)) == a.AX_OK else "set_failed"
        pid = a.whatsapp_pid()
        return "no_process" if pid is None else a.at_path(pid, path, put)

    def sleep(self, s):
        import time
        time.sleep(s)
