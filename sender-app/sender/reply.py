"""Replies (round 2f part 2). Task 2: the reply probe, a dry run that measures how WhatsApp on
this Mac offers Reply, so the real reply send (Task 3) can be built from what it found.

The probe runs only for a dry job with `probe: "reply"`, right after the run's first contents
check matched (sender._run_send), and it never types and never presses Send. What it does, all
by AX actions (no posted mouse or key event, D-2026-10-26-05):
- finds the tagged message's row in WhatsApp's DB (status.reply_row) and its bubble on screen
  (contents.find_bubble), and reads the bubble's AX action names and its two parents';
- reads whether the menu bar's Chat menu holds Reply to Last Message and, only when the tagged
  message is the chat's newest, presses it, looks, and presses the quote bar's close button;
- on the bubble, performs the custom action named exactly Reply, else AXShowMenu and presses
  the menu item titled exactly Reply (never "Reply privately"), looks, and closes the quote; a
  menu left open with nothing pressed is cancelled (AXCancel).

`run.result["probe"]` holds codes, counts, booleans and words from the fixed sets below only:
never a character of a label, the DB text, a name or a number (as sender.measure).

Task 3, the reply send (start, quote_ok, close): a job with `reply` starts a real WhatsApp reply
right after the run's first contents check, by the paths the probe proved on both Macs
(build/2026-12-21-reply-probe.md): Chat > Reply to Last Message for the newest message when it
is incoming, AXShowMenu and the menu's Reply on the bubble for every other one. The quote bar
is told from the compose box by ax.quote_parts; the run's later looks require it to hold the
tagged text (quote_ok), and every stop after it opened closes it (close). Its steps carry codes
and fixed words only.
"""
from __future__ import annotations

import re

from . import ax, axnative, contents, measure, status

MENU_WORDS = ("Reply", "Reply privately", "Forward", "Copy", "Delete", "Star", "Unstar", "Pin",
              "Info", "React", "Edit", "Select", "Report", "Keep", "Save as", "Message")
CLOSE_WORDS = ("Cancel", "Close", "Cancel reply", "Dismiss", "Remove", ax.QUOTE_CLOSE)
# The only custom action names a result may carry (controller ruling, 2026-12-21): any other
# name, even plain ASCII ("Message Nika"), is custom:?.
CUSTOM_WORDS = tuple(dict.fromkeys(MENU_WORDS + ("Reply", "React", "Show Menu", "Press", "Copy",
                                                 "Forward", "Delete", "Info", "Star", "Pin")))
LAST_MENU = ("Chat", "Reply to Last Message")  # the menu bar menu and its item
REPLY_TITLE = "Reply"  # the bubble's custom action name and its menu item, compared exactly
HEAD_CHARS = 20  # a quote holds the tagged text when a band label holds this many of its chars
BAND_MAX = 24  # band rows recorded (band_count is always whole)
ACTIONS_MAX = 32  # action words recorded per element
MENU_WAIT = 0.5  # seconds after AXShowMenu, before the menu is read
QUOTE_WAIT = 1.0  # seconds after an action, before the look that decides what it did
BAND_COLUMNS = ("depth", "role", "subrole", "frame", "label")  # label: measure.label_shape
_AX_NAME = re.compile(r"^AX[A-Za-z]{1,40}$")


def action_word(n) -> str:
    """An AX action name as a fixed word: an AXSomething name as is; a custom action
    ("Name:<x>\\nTarget:...") as custom:<x> when <x> is a CUSTOM_WORDS member, else custom:?;
    anything else "other"."""
    if not isinstance(n, str):
        return "other"
    if _AX_NAME.fullmatch(n):
        return n
    if n.startswith("Name:"):
        x = n[len("Name:"):].split("\n", 1)[0]
        return "custom:" + x if x in CUSTOM_WORDS else "custom:?"
    return "other"


def menu_word(t) -> str:
    """A context menu title as a MENU_WORDS member, else "other"."""
    s = ax._norm(t) if isinstance(t, str) else ""
    return s if s in MENU_WORDS else "other"


def _head(text) -> str:
    return ax._norm(text)[:HEAD_CHARS] if isinstance(text, str) else ""


def _view(snap, header, digits, head):
    """(public, private) of one look, or (None, code). public: the band, the elements of the
    conversation column (contents._in_column) whose top lies between the lowest bubble's bottom
    and the compose box's top, as label-free rows (BAND_COLUMNS), band_count, holds_text (a
    band label holds `head`), buttons (band AXButtons as CLOSE_WORDS members or "other").
    private: the box's y and element, the first CLOSE_WORDS button."""
    if snap.get("blind") is True:
        return None, "ax_blind"
    ok, code, box = ax.chat_view(snap, header, digits, quote=True)
    if not ok:
        return None, code if code in ("chat_not_open", "box_ambiguous") else "chat_changed"
    els = [e for e in snap.get("elements", []) if isinstance(e, dict)]
    pane = contents._pane(els, box)
    by_path = {}
    for e in els:
        p = ax._index_path(e.get("path"))
        if p is not None:
            by_path.setdefault(p, e)
    _, bubbles = contents.observe(snap, box, header, digits, paths=True)
    frames = [ax._box(by_path[tuple(p)]) for _, _, p in bubbles if tuple(p) in by_path]
    bx = ax._box(box)
    low = max((f[1] + f[3] for f in frames if f), default=pane[1][1] if pane else bx[1])
    band = []
    for e in els:
        b = ax._box(e)
        if e is not box and b and contents._in_column(e, box, pane) and low <= b[1] < bx[1]:
            band.append((b[1], b[0], e))
    band = [e for _, _, e in sorted(band, key=lambda t: (t[0], t[1]))]
    buttons, close = [], None
    for e in band:
        if e.get("role") != "AXButton":
            continue
        word = next((ax._norm(v) for v in (e.get("desc"), e.get("title"))
                     if isinstance(v, str) and ax._norm(v) in CLOSE_WORDS), "other")
        buttons.append(word)
        if close is None and word != "other":
            close = e
    rows = []
    for e in band[:BAND_MAX]:
        p = ax._index_path(e.get("path"))
        sub = e.get("subrole")
        rows.append([min(len(p), measure.DEPTH_MAX) if p else 0, ax._ax_role(e.get("role")),
                     None if sub is None else ax._ax_subrole(sub), measure._frame(e),
                     measure.label_shape(e)])
    pub = {"band": rows, "band_count": min(len(band), measure.INDEX_MAX),
           "holds_text": bool(head) and any(head in lab for e in band for lab in ax._labels(e)),
           "buttons": buttons[:BAND_MAX]}
    return pub, {"y": bx[1], "box": box, "close": close}


class _Probe:
    def __init__(self, run, ops, rcpt, row):
        self.run, self.ops, self.row = run, ops, row
        self.header, self.digits = rcpt["header_name"], rcpt["digits"]
        self.head = _head(row["text"]) if row else ""
        self.base = None  # (public, private) of the look the probe started from

    def look(self, wait=QUOTE_WAIT):
        """A fresh look after an action: its public part with box_dy, and its private part."""
        self.ops.sleep(wait)
        pub, priv = _view(self.ops.ax_snapshot(), self.header, self.digits, self.head)
        if pub is None:
            return {"error": priv}, None
        pub["box_dy"] = int(round(priv["y"] - self.base[1]["y"]))
        return pub, priv

    def shown(self, q) -> bool:
        """The look shows something the start did not: the tagged text in the band, the box
        moved, or more band elements."""
        b = self.base[0]
        return "error" not in q and ((q["holds_text"] and not b["holds_text"])
                                     or q["box_dy"] != 0 or q["band_count"] > b["band_count"])

    def close(self, priv):
        """Press the look's first CLOSE_WORDS button: (closed, press code). closed: a fresh
        look shows the band as at the start (true), not (false); None when nothing was tried."""
        if priv is None or priv["close"] is None:
            return None, None
        e = priv["close"]
        code = self.ops.perform(ax._index_path(e.get("path")), "AXPress", "AXButton")
        if code != "ok":
            return False, code
        q, _ = self.look()
        b = self.base[0]
        return ("error" not in q and not (q["holds_text"] and not b["holds_text"])
                and q["band_count"] <= b["band_count"]), code


def _blank():
    return {"row": None, "bubble": None, "actions": [], "actions_up": [],
            "last_menu": False, "last_menu_newest": False, "last_menu_side": None,
            "last_menu_press": None, "last_menu_quote": None,
            "how": "none", "tries": [], "menu_items": [], "quote": None, "closed": None,
            "close_press": None, "left_open": None}


def left_open(p) -> bool:
    """Whether a probe block may have left a quote bar (or a menu) open: an error, a final look
    that did not show the band as at the start (left_open not False), or a close that did not
    close. A skipped probe acted on nothing. The run then ends probe_left_open, never
    probe_done (sender._run_send)."""
    if not isinstance(p, dict) or "skipped" in p:
        return False
    lq = p.get("last_menu_quote")
    return "error" in p or p.get("left_open") is not False or p.get("closed") is False \
        or (isinstance(lq, dict) and lq.get("closed") is False)


def probe(run, ops, rcpt, job, snap, box) -> None:
    """The reply probe (module docstring): writes run.result["probe"]. `snap` and `box`: the
    look the run's first contents check matched on. Never raises: an exception leaves its
    class name in `error`, after cancelling any menu it may have left open and, when a quote
    may have opened, one fresh look that presses a CLOSE_WORDS button if one shows
    (`rescue_close`)."""
    out = _blank()
    run.result["probe"] = out
    state = {"menu": False, "quote": False, "acted": False, "probe": None}
    try:
        _run_probe(out, state, run, ops, rcpt, job, snap)
        if out["left_open"] is None and not state["acted"]:
            out["left_open"] = False  # no AX action was taken: nothing can be open
    except Exception as e:  # noqa: BLE001
        out["error"] = type(e).__name__
        if state["menu"]:
            try:
                out["menu_cancel"] = ops.cancel_menu()
            except Exception:  # noqa: BLE001
                out["menu_cancel"] = "failed"
        if state["quote"] and state["probe"] is not None:
            out["rescue_close"] = _rescue(ops, state["probe"])


def _rescue(ops, p) -> str:
    """After an exception, with a quote maybe open: one fresh look, and AXPress on its first
    CLOSE_WORDS band button. "ok", "none" (no such button), "look_failed", or the press code."""
    try:
        pub, priv = _view(ops.ax_snapshot(), p.header, p.digits, p.head)
        if pub is None:
            return "look_failed"
        if priv["close"] is None:
            return "none"
        return ops.perform(ax._index_path(priv["close"].get("path")), "AXPress", "AXButton")
    except Exception:  # noqa: BLE001
        return "look_failed"


def _run_probe(out, state, run, ops, rcpt, job, snap):
    row = None
    if not isinstance(job.get("reply"), dict):
        out["row"] = "no_reply"
    else:
        try:
            row = ops.reply_row(rcpt["chat_pk"], job["reply"])
            out["row"] = "ok"
        except status.ChatError as e:
            out["row"] = e.code if e.code in ("reply_not_found", "reply_ambiguous") else "db_error"
        except Exception:  # noqa: BLE001  an unreadable DB: nothing is acted on
            out["row"] = "db_unreadable"
    items = ops.menu_bar_items(LAST_MENU[0])
    out["last_menu"] = isinstance(items, list) and any(
        axnative.unmark(t) == LAST_MENU[1] for t in items)
    if row is None:
        return
    p = _Probe(run, ops, rcpt, row)
    state["probe"] = p
    pub, priv = _view(snap, p.header, p.digits, p.head)
    if pub is None:
        out["bubble"] = priv
        return
    p.base = (pub, priv)
    out["base"] = {"band_count": pub["band_count"], "holds_text": pub["holds_text"]}

    tail = ops.recent_tail(rcpt["chat_pk"], 1)
    t = tail[0] if tail else None
    newest = bool(t) and t[0] == row["from_me"] and t[2] == "text" and t[3] == row["text"] \
        and t[1] is not None and abs(t[1] - row["at"]) < 1.0
    out["last_menu_newest"] = newest
    acted = False
    if newest:
        out["last_menu_side"] = "out" if row["from_me"] else "in"
        if out["last_menu"]:
            state["acted"] = state["quote"] = True
            code = ops.press_menu_bar(*LAST_MENU)
            out["last_menu_press"] = code
            acted = True
            if code == "ok":
                q, qp = p.look()
                closed, press = p.close(qp)
                out["last_menu_quote"] = dict(q, closed=closed, close_press=press)
                if closed is not True:
                    # a quote that did not close: no action is stacked on it, the bubble is
                    # not tried (its looks would compare against a start that no longer holds)
                    return _final(out, p)

    if acted:
        snap = ops.ax_snapshot()
        if snap.get("blind") is True:
            out["bubble"] = "ax_blind"
            return _final(out, p)
        ok, _, box = ax.chat_view(snap, p.header, p.digits, quote=True)
        if not ok:
            out["bubble"] = "chat_changed"
            return _final(out, p)
    else:
        box = priv["box"]
    code, path, role = _locate(snap, box, p, row)
    out["bubble"] = code
    if code != "ok":
        return _final(out, p) if acted else None
    raw = ops.raw_actions(path)
    out["actions"] = [action_word(n) for n in raw][:ACTIONS_MAX]
    out["actions_up"] = [[action_word(n) for n in ops.raw_actions(path[:-k])][:ACTIONS_MAX]
                         for k in (1, 2) if len(path) - k >= 1]

    target = next((n for n in raw if action_word(n) == "custom:" + REPLY_TITLE), None)
    if target is not None:
        state["acted"] = state["quote"] = True
        code = ops.perform(path, target, role)
        shown, qq = False, None
        if code == "ok":
            q, qp = p.look()
            shown, qq = p.shown(q), (q, qp)
        out["tries"].append({"how": "custom", "code": code, "shown": shown})
        if shown:
            out["how"], out["quote"] = "custom", qq[0]
            out["closed"], out["close_press"] = p.close(qq[1])
            return _final(out, p)
        if code == "ok":
            # the action ran and showed nothing: the tree may have moved, so the bubble is
            # found again on a fresh look before the menu is asked of it
            snap = ops.ax_snapshot()
            ok, _, box = (False, None, None) if snap.get("blind") is True else \
                ax.chat_view(snap, p.header, p.digits, quote=True)
            again = _locate(snap, box, p, row) if ok else ("chat_changed", None, None)
            if again[0] != "ok":
                out["bubble_again"] = again[0]
                return _final(out, p)
            path, role = again[1], again[2]

    state["acted"] = state["menu"] = True
    code = ops.perform(path, "AXShowMenu", role)
    press, shown, qq = None, False, None
    if code == "failed":
        out["menu_cancel"] = ops.cancel_menu()  # a failed call may still have opened one
    if code in ("ok", "timeout"):
        ops.sleep(MENU_WAIT)
        titles = ops.menu_titles()
        out["menu_items"] = [menu_word(x) for x in titles][:ACTIONS_MAX] \
            if isinstance(titles, list) else []
        state["quote"] = True
        press = ops.press_menu_item(REPLY_TITLE)  # exact: never "Reply privately"
        if press != "ok":
            out["menu_cancel"] = ops.cancel_menu()  # nothing pressed: close the menu
        state["menu"] = False
        if press == "ok":
            q, qp = p.look()
            shown, qq = p.shown(q), (q, qp)
    out["tries"].append({"how": "menu", "code": code, "press": press, "shown": shown})
    if shown:
        out["how"], out["quote"] = "menu", qq[0]
        out["closed"], out["close_press"] = p.close(qq[1])
    return _final(out, p)


def _locate(snap, box, p, row):
    """(find_bubble's code, path, the element's role) of the tagged bubble on this look."""
    code, path = contents.find_bubble(snap, box, p.header, p.digits, row)
    if code != "ok":
        return code, None, None
    el = next((e for e in snap.get("elements", []) if isinstance(e, dict)
               and ax._index_path(e.get("path")) == tuple(path)), None)
    return code, path, (el.get("role") if el else contents.BUBBLE_ROLE)


def _final(out, p):
    """One last look: whether a quote is still showing that the start did not (left_open)."""
    q, _ = p.look(wait=0)
    out["left_open"] = None if "error" in q else p.shown(q)


# ---- the reply send (Task 3): a job with `reply`, after the run's first contents check ----

PATHS = ("menu_bar", "bubble")  # how a reply was started, as the result's reply step says
MENU_TRIES = 3  # menu reads after AXShowMenu, MENU_WAIT apart: at most 1.5 s (a slower Mac)
QUOTE_TRIES = 2  # looks after a Reply press, QUOTE_WAIT apart, for its quote bar
# press_menu_bar codes that prove nothing was pressed: the bubble path is tried instead
BAR_UNPRESSED = ("no_menu", "no_item", "disabled")
CLOSE_CODES = ("ok", "none", "failed")
SEP = ", "  # what stands between the fields of a quote label (writer, text, maybe more)
OTHERS_N = 50  # DB rows read for the other messages a quote must not show (quote_ok)
CANCEL_WAIT = 0.5  # seconds between the two cancels when no menu was read (a late menu)


def _at_field(lab, text) -> bool:
    """Whether the start of `text` (normalised) stands in the label `lab` as a field: its first
    HEAD_CHARS characters (_head) right after the label's start or a SEP; when that head is the
    whole text, followed by the label's end or a SEP too. No field is assumed at a fixed place
    (the label's shape is unmeasured: a "Replying to" prefix, a time or more may sit in it
    between SEPs), so every place the head stands is tried."""
    head = _head(text)
    if not head:
        return False
    whole = len(ax._norm(text)) <= HEAD_CHARS
    i = lab.find(head)
    while i >= 0:
        end = i + len(head)
        if (i == 0 or (i >= len(SEP) and lab[i - len(SEP):i] == SEP)) and (
                not whole or end == len(lab) or lab[end:end + len(SEP)] == SEP):
            return True
        i = lab.find(head, i + 1)
    return False


def quote_ok(snap, box, row, others=()) -> bool:
    """The quote bar (ax.quote_parts) shows directly above `box`; one of its labels,
    normalised as bubble labels are, holds the tagged row's text as a field (_at_field: its
    first HEAD_CHARS characters at the label's start or after a SEP and, for a text no longer
    than that, ending at the label's end or a SEP), so "ok" is not found in "Brooke, Sure
    thing" nor in "Nika, ok see you at 10"; and no label holds, as a field, the text of one of
    `others` (the chat's other messages, start reads them from the DB) unless the tagged text
    starts with that text's head (the same text, or a prefix of it, cannot be told apart). A
    text of another message there means the quote may be of that one: False (fail closed).
    False for anything else, a look without a quote bar included. Pure."""
    text = row.get("text") if isinstance(row, dict) else None
    c = ax._box(box) if isinstance(box, dict) else None
    if not _head(text) or not c or not isinstance(snap, dict):
        return False
    q, _ = ax.quote_parts(snap)
    if q is None or q is box or not ax._over(ax._box(q), c):
        return False
    labels = ax._labels(q)
    if not any(_at_field(lab, text) for lab in labels):
        return False
    want = ax._norm(text)
    for o in others or ():
        if not isinstance(o, str) or not _head(o) or want.startswith(_head(o)):
            continue
        if any(_at_field(lab, o) for lab in labels):
            return False
    return True


def start(run, ops, rcpt, job, snap, box):
    """Start a WhatsApp reply to the job's tagged message, by AX actions only, before anything
    is typed. `snap` and `box`: the look the run's first contents check passed on. Returns
    (stop code, snapshot, box): on success (None, a fresh look, its compose box) with the quote
    bar showing the tagged text (quote_ok) and the box empty; else (code, None, None).

    The tagged row comes from WhatsApp's DB (status.reply_row: plain text only, so a link
    message is reply_not_found) and its bubble from this look (contents.find_bubble: one
    bubble holding it whole, else reply_not_on_screen or reply_ambiguous, never a guess).
    The other messages' texts quote_ok must not find in the quote come from the DB's last
    OTHERS_N rows (_others); a tagged row not among them stops reply_not_on_screen.
    When that bubble is the chat's newest message, the bottom bubble on screen, and is
    incoming, Chat > Reply to Last Message is pressed (WhatsApp disables it for the instructor's own
    newest); a code proving nothing was pressed falls to the bubble path. Its quote counts only
    while the DB's newest row is still the tagged one (a message landing before the press would
    be the one quoted). Every other message takes the bubble path: AXShowMenu on the bubble,
    refused before acting when the element at its path no longer carries the description it
    was found by (label_changed: reply_failed, nothing opened, nothing closed), its menu read
    up to MENU_TRIES times, and the item titled exactly Reply pressed (never Reply privately);
    no menu, or no such item, cancels any menu (no menu read: cancelled again CANCEL_WAIT
    later, for a menu that opens late) and stops reply_older_unsupported. A press that opens no
    quote, or one quoting another text, stops reply_failed after the quote is closed (close).
    Records one step `reply` (its code, `path` from PATHS, and `menu_bar`, the menu bar
    press's code, when asked) and sets run.quote right before the first press that can open a
    quote, so every later look and stop of the run knows a quote may be open (sender._clear
    closes it)."""
    header, digits = rcpt["header_name"], rcpt["digits"]
    rec = {"path": None}

    def stop(code):
        run.step("reply", False, code, **rec)
        return code, None, None

    try:
        row = ops.reply_row(rcpt["chat_pk"], job["reply"])
    except status.ChatError as e:
        return stop(e.code if e.code in ("reply_not_found", "reply_ambiguous") else "db_unreadable")
    except Exception:  # noqa: BLE001  an unreadable DB: nothing is acted on
        return stop("db_unreadable")
    code, path = contents.find_bubble(snap, box, header, digits, row)
    if code != "ok":
        return stop(code)
    try:
        others = _others(ops, rcpt, row)
        newest = _newest(ops, rcpt, row, snap, box, path)
    except Exception:  # noqa: BLE001
        return stop("db_unreadable")
    if others is None:
        return stop("reply_not_on_screen")  # older than the DB rows quote_ok compares with
    ctx = {"row": row, "header": header, "digits": digits, "others": others}

    if newest and not row["from_me"]:
        rec["path"] = "menu_bar"
        run.quote = ctx
        got = ops.press_menu_bar(*LAST_MENU)
        rec["menu_bar"] = got if got in ax.MENU_BAR_CODES else "failed"
        if got == "ok":
            # Reply to Last Message quotes whatever is newest when it is pressed: a message
            # that landed after _newest read the DB would be quoted instead (and may share the
            # tagged text), so the quote counts only while the DB's newest is still the row
            return _opened(run, ops, rec, ctx, pin=lambda: _is_newest(ops, rcpt, row))
        if got not in BAR_UNPRESSED:
            return _failed(run, ops, rec, "reply_failed")  # it may have acted: look, close
        run.quote = None  # provably nothing pressed

    rec["path"] = "bubble"
    el = next((e for e in snap.get("elements", []) if isinstance(e, dict)
               and ax._index_path(e.get("path")) == tuple(path)), None)
    desc = el.get("desc") if isinstance(el, dict) else None
    if not isinstance(desc, str):
        return stop("reply_failed")  # nothing to re-check the bubble by: nothing is done
    menu = False
    try:
        # the bubble is pinned by the label find_bubble read it by (its description): a
        # message that arrived or a scroll may have moved another bubble, of the same role, to
        # this index path (ax.perform: label_changed, nothing done)
        got = ops.perform(path, "AXShowMenu", el.get("role") or contents.BUBBLE_ROLE,
                          label=ax._norm(desc))
        if got in ("gone", "role_changed", "label_changed"):
            return stop("reply_failed")  # refused before acting: nothing was done
        menu = True
        titles = None
        if got in ("ok", "timeout"):
            for _ in range(MENU_TRIES):
                ops.sleep(MENU_WAIT)
                titles = ops.menu_titles()
                if isinstance(titles, list):
                    break
        if not isinstance(titles, list) \
                or REPLY_TITLE not in [axnative.unmark(t) for t in titles]:
            ops.cancel_menu()  # a call that failed may still have opened one
            if not isinstance(titles, list):
                # no menu was read: one that opens late must not stay on screen
                ops.sleep(CANCEL_WAIT)
                ops.cancel_menu()
            return stop("reply_older_unsupported")
        run.quote = ctx
        press = ops.press_menu_item(REPLY_TITLE)  # exact: never "Reply privately"
        menu = press != "ok"
    except Exception:
        if menu:
            try:
                ops.cancel_menu()
            except Exception:  # noqa: BLE001
                pass
        raise
    if press != "ok":
        ops.cancel_menu()
        return _failed(run, ops, rec, "reply_failed")  # a failed press may still have acted
    return _opened(run, ops, rec, ctx)


def _is_row(t, row) -> bool:
    """A status.recent_tail row (from_me, at, kind, text) is the tagged row."""
    return bool(t) and t[0] == row["from_me"] and t[2] == "text" and t[3] == row["text"] \
        and t[1] is not None and abs(t[1] - row["at"]) < 1.0


def _is_newest(ops, rcpt, row) -> bool:
    """The tagged row is the chat's newest message in WhatsApp's DB now. Never raises: a DB
    that cannot be read is False (fail closed)."""
    try:
        tail = ops.recent_tail(rcpt["chat_pk"], 1)
        return bool(tail) and _is_row(tail[0], row)
    except Exception:  # noqa: BLE001
        return False


def _others(ops, rcpt, row):
    """The texts of the chat's other messages among the DB's last OTHERS_N rows (the tagged
    row's one entry left out), for quote_ok; None when the tagged row is not among them (the
    other bubbles on screen may be older than the rows read: never a guess). In memory only."""
    tail = ops.recent_tail(rcpt["chat_pk"], OTHERS_N)
    tail = tail if isinstance(tail, list) else []
    at = next((i for i, t in enumerate(tail) if _is_row(t, row)), None)
    if at is None:
        return None
    return [t[3] for i, t in enumerate(tail) if i != at and isinstance(t[3], str) and t[3]]


def _newest(ops, rcpt, row, snap, box, path) -> bool:
    """The tagged row is the chat's newest message in WhatsApp's DB and its bubble is the
    bottom bubble of this look."""
    tail = ops.recent_tail(rcpt["chat_pk"], 1)
    if not (tail and _is_row(tail[0], row)):
        return False
    _, bubbles = contents.observe(snap, box, rcpt["header_name"], rcpt["digits"], paths=True)
    return bool(bubbles) and bubbles[-1][2] == list(path)


def _opened(run, ops, rec, ctx, pin=None):
    """Up to QUOTE_TRIES looks after a Reply press: the first whose quote bar holds the tagged
    text over an empty box starts the reply; a quote of anything else ends the looks. `pin`
    (the menu bar path): it must still answer True on that look, else reply_failed."""
    for _ in range(QUOTE_TRIES):
        ops.sleep(QUOTE_WAIT)
        snap = ops.ax_snapshot()
        if snap.get("blind") is True:
            continue
        ok, _, box = ax.chat_view(snap, ctx["header"], ctx["digits"], quote=True)
        if ok and quote_ok(snap, box, ctx["row"], ctx["others"]) \
                and ax.box_state(box) == "empty":
            if pin is not None and not pin():
                break  # the quote may be of a newer message: close it, never send on it
            run.result["reply"] = True
            run.step("reply", True, "ok", **rec)
            return None, snap, box
        if ax.quote_parts(snap)[0] is not None:
            break  # a quote shows, but not of the tagged text over an empty box
    return _failed(run, ops, rec, "reply_failed")


def _failed(run, ops, rec, code):
    run.step("reply", False, code, **rec)
    close(run, ops)
    return code, None, None


def close(run, ops) -> str:
    """Close the quote bar a reply run may have opened (run.quote): one fresh look; when it
    shows the quote bar (ax.quote_parts), AXPress on its close button, and "ok" only when a
    look after it shows no quote bar and exactly one compose box (ax.chat_view without the
    quote rule). "none" when the first look shows no quote bar and one compose box; "failed"
    otherwise (a blind look, another chat, a press that did not close). Records step
    `reply_close`; never raises."""
    ctx = run.quote
    if not isinstance(ctx, dict):
        return "none"
    try:
        code = _close(ops, ctx["header"], ctx["digits"])
    except Exception:  # noqa: BLE001
        code = "failed"
    code = code if code in CLOSE_CODES else "failed"
    run.step("reply_close", code != "failed", code)
    return code


def _close(ops, header, digits):
    snap = ops.ax_snapshot()
    if snap.get("blind") is True:
        return "failed"
    _, button = ax.quote_parts(snap)
    if button is None:
        return "none" if ax.chat_view(snap, header, digits)[0] else "failed"
    path = ax._index_path(button.get("path"))
    desc = button.get("desc")
    if path is None or not isinstance(desc, str):
        return "failed"
    # 27.1.19's close is the plain word "Close": the press re-checks it (label_changed when
    # another button moved to this index path), as the bubble's AXShowMenu does
    if ops.perform(path, "AXPress", "AXButton", label=ax._norm(desc)) != "ok":
        return "failed"
    ops.sleep(QUOTE_WAIT)
    snap = ops.ax_snapshot()
    if snap.get("blind") is True or ax.quote_parts(snap)[1] is not None:
        return "failed"
    return "ok" if ax.chat_view(snap, header, digits)[0] else "failed"
