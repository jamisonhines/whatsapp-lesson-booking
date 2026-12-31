"""Contents check: the open chat is confirmed by what it says, not only by its name.

Before anything is typed, after the fill, and again just before the press, the last N messages
WhatsApp's DB holds for the recipient's JID must be the last N message bubbles at the foot of the
open conversation (read by AX, read-only): same text, same order, same side (incoming or
outgoing), same time to the minute (D-2026-10-24-01). Two chats can carry the same name; they do
not carry the same last four messages.

The reader follows the bubble WhatsApp 26.42.19 shows in the Mac's session, as sends 34 to 36
measured it (D-2026-10-27-02): one AXStaticText with no children, in the conversation column
(inside the conversation pane, the compose box's parent, and its frame overlapping the compose
box's x-range, at any height: D-2026-10-27-05 and the scroll fix, _pane), whose description holds
a prefix ending in comma space, the message's whole text, comma space, a short middle, then the
time, then a trailer. Under the Today heading the middle is empty: the time starts right after
the text's comma space (dry runs 47 and 48 on WhatsApp 26.43.20, D-2026-10-29-01), so the
message's local date decides the middle: empty when sent today, not empty when sent earlier
(D-2026-10-29-02); on macOS 26.7.2 an earlier middle is one whole shape, a month word, a day
number, comma space, a two-letter word (`March 27, at `, D-2026-11-06-04), and nothing else
(D-2026-11-09-02). A message with a link preview has the preview between its text and the middle
(_preview_text, 2026-12-30) and one more word after its prefix (_LINK_PREFIX).
The prefix differs with the side and the sender (14 and 25 characters measured), so the text is
found inside the description, never cut at a fixed length. Message bubbles of every kind carry a
help string; date headings and system lines carry none.

Four answers: "match"; "mismatch" (the open chat is not the recipient's: refuse before any
typing, `contents_mismatch`); "not_at_newest" (the chat is left scrolled up: the bubbles at the
foot match an older run of the DB's last TAIL_N rows while its newest message has no bubble;
never a mismatch and never a pass, `not_at_newest`); and "unavailable" (not enough text messages
on the DB side, a tail that is not plain text, or bubbles that cannot be read: the caller
decides, see sender.sender).

Everything here is pure: it takes a snapshot and DB rows, returns codes and counts. No text,
name or number leaves this module except inside the returned bubbles, which stay in memory.
"""
from __future__ import annotations

import re
from datetime import datetime

from . import ax

# Why 4: three is too thin (short replies such as "ok" repeat inside one minute and a window of
# three can agree by chance), five rarely fits a small WhatsApp window with media and date
# separators between the bubbles, and each extra bubble is one more thing AX must read right.
N = 4
# DB rows the check reads: the last N are compared, the older ones tell a chat left scrolled up
# (its foot then shows an older run of these rows) from one that is not the recipient's.
TAIL_N = 8
SEP = ", "  # the measured separator before and after a message's text in its bubble's label
BUBBLE_ROLE = "AXStaticText"
# A time-shaped token anywhere in a label: 1 or 2 digits, a colon or dot, 2 digits, optionally
# AM or PM, no digit on either side. Its minute is read by minute_of.
TIME_TOKEN = re.compile(r"(?<!\d)\d{1,2}[:.]\d{2}(?!\d)(?:\s?[AaPp]\.?\s?[Mm]\.?)?")
# A label that is a time, optionally led by ONE day word or ONE numeric date ("Yesterday 14:05",
# "Mon, 2:05 PM", "10/23/26, 2:05 PM", "23.10.2026 14:05") and followed by read ticks. Compared
# by hour and minute only, so 24 h and 12 h forms, "14:05" and "14.05", all read the same. A
# 12 h label needs AM or PM (12 AM is 0, 12 PM is 12); without one the hour is a 24 h hour.
_PREFIX = r"(?:[^\W\d_]{1,20}\.?|\d{1,4}[./-]\d{1,2}[./-]\d{1,4}),?\s"
_TIME = re.compile(
    r"^(?:" + _PREFIX + r")?(?P<h>\d{1,2})[:.](?P<m>\d{2})(?::\d{2})?"
    r"(?:\s?(?P<ap>[AaPp])\.?\s?[Mm]\.?)?[\s✓✔]*$")
# The earlier-date middle measured on WhatsApp 26.44.15 / macOS 26.7.2 (D-2026-11-06-04, the
# labeldiag run report): as a WHOLE string (fullmatch) one word of 1 to 20 letters, a space, 1 or
# 2 ASCII digits, comma space, a word of exactly 2 letters, a space ("November 5, at "). It is the
# only earlier-date middle holds() accepts (D-2026-11-09-02): the older rule of D-2026-10-29-02
# let the rest of a longer Today text pass for a date, and every earlier label measured on this
# Mac has this shape. The rest of a longer text plus its comma space in front of the real middle
# always leaves an extra comma space, so it never fits.
EARLIER_26_7_2 = re.compile(r"[^\W\d_]{1,20} [0-9]{1,2}, [^\W\d_]{2} ")
# What stands before the text in the label of a message with a link preview, measured on WhatsApp
# 26.49.75, macOS 14.5 (2026-12-30): 20 characters for its chat's plain 14 outgoing, 15 for 9
# incoming. The outgoing one's comma spaces stand at 12 and 18 (send sskgd5nuaskkhrt62l6ju,
# measure.grammar's `before_commas`), so one more part of 4 characters follows the plain prefix;
# incoming, 7 and 13 are expected from the lengths. As a WHOLE string: the plain prefix with no
# comma space of its own, comma space, one word of exactly 4 letters.
_LINK_PREFIX = re.compile(r"(?:(?!, ).)+, [^\W\d_]{4}")
# Why a bubble of the window cannot be read (_pair), in the order verdict names them
UNREAD = ("side_unknown", "label_unreadable", "text_ambiguous")
# observe's reasons, and where each element of the column stopped (the measure block's stages)
OBSERVE_REASONS = ("snapshot_truncated", "no_bubbles")
STAGES = ("header", "skipped_role", "no_path", "heading", "children", "unlabelled", "no_help",
          "bubble")


def minute_of(label) -> int | None:
    """Minutes since midnight a time label shows, or None when the label is not a time."""
    if not isinstance(label, str):
        return None
    m = _TIME.match(ax._norm(label))
    if not m:
        return None
    h, mi, ap = int(m["h"]), int(m["m"]), m["ap"]
    if mi > 59:
        return None
    if ap:
        if not 1 <= h <= 12:
            return None
        h = h % 12 + (12 if ap.lower() == "p" else 0)
    elif h > 23:
        return None
    return h * 60 + mi


def _label(e):
    """An element's first visible value, description or title, normalised (the measure
    block's `whole_time` column reads it)."""
    for f in ("value", "desc", "title"):
        v = e.get(f)
        if isinstance(v, str) and ax._visible(v):
            return ax._norm(v)
    return None


def _visible_str(v) -> bool:
    return isinstance(v, str) and ax._visible(v)


def _pane(els, box):
    """The conversation pane the column is read in, found by structure (the scroll fix, C-1):
    the compose box's parent, the one element of the snapshot at the box's path less its last
    index, with a frame, and not a window (the box's path has three indices or more). Measured
    in sends 34 to 36 and the one-to-one outline: an AXGroup at [0, 0, 0, 1, 1, 1, 0], 594 px
    of a 1200 px window, holding the message list (every bubble) and the compose bar, while the
    chat list and the header lie in other branches. It is the pane ax.scroll_button tells the
    arrow by. (path, frame), or None when the box has no usable path or no such element is
    found exactly once: then nothing is in the column.

    A window-wide element is never the pane, at any depth (scroll fix 2, A-C1, D-2026-10-28-01):
    the parent must be narrower than the window that holds it, the one AXWindow at the box's
    path's first index, with a frame; without one, no pane. Above the measured pane, [0, 0],
    [0, 0, 0] and [0, 0, 0, 1] have the window's own frame and [0, 0, 0, 1] holds the chat list
    too: a box moved under any of them reads nothing, never a window-wide text or a chat-list
    row (_in_column keeps every element within the pane's x-range).

    The pane holds no part of the chat list, shown by relations, never by width alone (scroll
    fix 3, A3-C1, D-2026-10-28-03): no chat-list row (_list_rows) is under the parent by path,
    and the parent's x-range is clear of every row's (they may touch). With no chat-list row
    found, that cannot be shown: no pane. A group narrower than its window by any amount that
    holds the chat list or reaches over it is never the pane."""
    c = ax._box(box) if isinstance(box, dict) else None
    bp = ax._index_path(box.get("path")) if isinstance(box, dict) else None
    if not c or bp is None or len(bp) < 3:
        return None
    holder = [e for e in els if isinstance(e, dict) and ax._index_path(e.get("path")) == bp[:-1]]
    f = ax._box(holder[0]) if len(holder) == 1 else None
    win = [e for e in els if isinstance(e, dict) and ax._index_path(e.get("path")) == bp[:1]]
    w = ax._box(win[0]) if len(win) == 1 and win[0].get("role") == "AXWindow" else None
    if not (f and w and f[2] < w[2]):
        return None
    pp, rows = bp[:-1], _list_rows(els, box)
    if not rows:
        return None
    for p, r in rows:
        if p[:len(pp)] == pp or not (r[0] + r[2] <= f[0] or f[0] + f[2] <= r[0]):
            return None
    return pp, f


def pane_found(snap: dict, box: dict) -> bool:
    """True when the snapshot holds the conversation pane observe reads in (_pane). observe
    answers no_bubbles where there is no pane, so a caller that takes no bubble as proof of an
    empty chat (sender._look_new) must ask this first."""
    els = [e for e in snap.get("elements", []) if isinstance(e, dict)]
    return _pane(els, box) is not None


def _list_rows(els, box):
    """The chat list's rows, [(path, frame)], found label-free by the sender's chat-list row
    rule (ax._in_list: inside a list container; ax._row_shaped: the measured row's shape) and
    by one relation: the row's frame lies wholly beside the compose box's x-range (left or
    right of it; touching counts as beside). The conversation's own row-shaped elements (its
    header, its date headings) and the window-wide toolbar all overlap the box's x-range, so
    none is a row. Measured: sends 34 to 36 give 11, 12 and 12 rows (the chat list's header,
    its filter row and its chat rows, all at x 108 to 713, the pane at 714); the one-to-one
    outline 12 at x 0 to 605 (the pane at 606); the flat outline 10, under the box's parent.
    An element without a frame cannot be placed and is not a row."""
    c = ax._box(box) if isinstance(box, dict) else None
    if not c:
        return []
    by_path = {}
    for e in els:
        p = ax._index_path(e.get("path")) if isinstance(e, dict) else None
        if p is not None:
            by_path.setdefault(p, e)
    roles = {p: e.get("role") for p, e in by_path.items()}
    rows = []
    for e in els:
        if not isinstance(e, dict) or not (ax._in_list(e, roles) or ax._row_shaped(e, by_path)):
            continue
        b = ax._box(e)
        if b and (b[0] + b[2] <= c[0] or c[0] + c[2] <= b[0]):
            rows.append((ax._index_path(e.get("path")), b))
    return rows


def _in_column(e, box, pane) -> bool:
    """e is in the conversation column: it lies inside the conversation pane (`pane`, from
    _pane: under the pane's path, and its frame within the pane's x-range, at any height, since
    send 34's bottom bubble reaches 4 px below the pane's frame) and its frame overlaps the
    compose box's x-range, however narrow e is (D-2026-10-27-05, replacing the horizontal centre
    rule of D-2026-10-26-19: a client's two-character reply 16 px into a one-to-one pane,
    measured at [622, 634, 92, 33] against a box at [670, 800, 468, 21], has its centre 2 px left
    of the box). The pane keeps out what only reaches into the box's x-range: a window-wide
    element, a chat-list row, another window's (the scroll round's Reviewer, C4 to C6). An
    element with no usable path is placed by its frame alone, and observe stops it at no_path.
    No pane, no box or no frame: not in the column."""
    b = ax._box(e) if isinstance(e, dict) else None
    c = ax._box(box) if isinstance(box, dict) else None
    if pane is None or not b or not c:
        return False
    pp, (px, _, pw, _) = pane
    p = ax._index_path(e.get("path"))
    if p is not None and (len(p) <= len(pp) or p[:len(pp)] != pp):
        return False
    if not (px <= b[0] and b[0] + b[2] <= px + pw):
        return False
    return b[0] < c[0] + c[2] and c[0] < b[0] + b[2]


def _side(e, box):
    """"in" or "out" by the margin rule (the wider margin of the box's width), None when both
    margins are equal."""
    x, _, w, _ = ax._box(e)
    bx, _, bw, _ = ax._box(box)
    left, right = x - bx, (bx + bw) - (x + w)
    return None if left == right else ("out" if left > right else "in")


def observe(snap: dict, box: dict, header_name: str, digits: str | None, trace: dict | None = None,
            paths: bool = False):
    """(reason, bubbles): the message bubbles of the open conversation, oldest first (top to
    bottom), each (side, label): side "in", "out" or None (equal margins), label the bubble's
    description, normalised. reason is None when any bubble was found, else a fixed code:
    snapshot_truncated (a snapshot that stopped at its element cap may have lost any bubble, so
    it is not read at all) or no_bubbles.

    A bubble is an element of the conversation column (_in_column: inside the pane, _pane,
    and overlapping the compose box's x-range; the compose box excluded) that is not one
    carrying the header rule (the conversation's header), whose role is AXStaticText, that has a
    usable path, sits in no AXHeading (a date heading), has no children in the snapshot, and
    carries a visible description and a visible help string. The chat list, the window's other
    groups and anything else outside the pane never count; with no pane, nothing does
    (no_bubbles). Which text a bubble holds is decided against the DB by holds(), never here.

    `trace`: a dict the measurement (sender.measure) passes to see each stage; observe only
    writes into it: `column` (the column's elements), `stage` ({id(element): STAGES member}) and
    `read` (the ids of the bubbles it returned). It never changes what observe answers.

    `paths` (find_bubble): each bubble is (side, label, path), path its element's index path as
    a list; false (the default) gives exactly the pairs above."""
    t = trace if isinstance(trace, dict) else {}
    if snap.get("truncated"):
        return "snapshot_truncated", []
    els = [e for e in snap.get("elements", []) if isinstance(e, dict)]
    heads = {id(h) for h in ax._header_els(snap, header_name, digits)}
    roles, parents = {}, set()
    for e in els:
        p = ax._index_path(e.get("path"))
        if p is not None:
            roles.setdefault(p, e.get("role"))
            if len(p) > 1:
                parents.add(p[:-1])
    pane = _pane(els, box)
    column = [e for e in els if e is not box and _in_column(e, box, pane)]
    stage, found = {}, []
    for e in column:
        p = ax._index_path(e.get("path"))
        if id(e) in heads:
            stage[id(e)] = "header"
        elif e.get("role") != BUBBLE_ROLE:
            stage[id(e)] = "skipped_role"
        elif p is None:
            stage[id(e)] = "no_path"
        elif any(roles.get(p[:k]) == "AXHeading" for k in range(1, len(p))):
            stage[id(e)] = "heading"
        elif p in parents:
            stage[id(e)] = "children"
        elif not _visible_str(e.get("desc")):
            stage[id(e)] = "unlabelled"
        elif not _visible_str(e.get("help")):
            stage[id(e)] = "no_help"
        else:
            stage[id(e)] = "bubble"
            x, y, _, _ = ax._box(e)
            found.append((y, x, e))
    found.sort(key=lambda b: (b[0], b[1]))
    t.update(column=column, stage=stage, read=[id(e) for _, _, e in found])
    if not found:
        return "no_bubbles", []
    if paths:
        return None, [(_side(e, box), ax._norm(e["desc"]), list(ax._index_path(e.get("path"))))
                      for _, _, e in found]
    return None, [(_side(e, box), ax._norm(e["desc"])) for _, _, e in found]


def find_bubble(snap: dict, box: dict, header_name: str, digits: str | None, row: dict,
                today=None):
    """(code, path) of the bubble showing `row` (status.reply_row: from_me, text, at in unix
    seconds) on this screen, read on the local date `today` (None: the clock's). Among
    observe's bubbles, those on the row's side (or with no side) whose label holds the row's
    text at its local minute (holds, any answer but None) are the candidates. Exactly one,
    holding it "whole" and on the row's side: ("ok", its path). None: ("reply_not_on_screen",
    None), also when nothing on screen can be read (observe's reason). Anything else, two or
    more, or one that only may hold it: ("reply_ambiguous", None), never a guess. Pure."""
    reason, bubbles = observe(snap, box, header_name, digits, paths=True)
    if reason:
        return "reply_not_on_screen", None
    d = datetime.fromtimestamp(row["at"])
    on = datetime.now().date() if today is None else today
    side = "out" if row["from_me"] else "in"
    found = []
    for s, label, path in bubbles:
        if s not in (side, None):
            continue
        got = holds(label, row["text"], d.hour * 60 + d.minute, d.date() == on)
        if got is not None:
            found.append((s, got, path))
    if not found:
        return "reply_not_on_screen", None
    if len(found) == 1 and found[0][0] == side and found[0][1] == "whole":
        return "ok", found[0][2]
    return "reply_ambiguous", None


def _preview_text(preview):
    """A link preview as its message's label shows it, from what WhatsApp's DB holds for that
    message (`preview`: (title, summary), status.recent_tail's fifth field): the title, comma
    space, the summary; the title alone when there is no summary. None without a title.

    Measured on WhatsApp 26.49.75 (2026-12-30, the Air, send sb6pron2en7xbg6ezpoxz): 180
    characters between the end of an outgoing text and its time, sent today. The DB held a title
    of 67 and a summary of 107 for it: comma space, 67, comma space, 107, comma space is 180, and
    no other set of that message's fields gives 180. Lengths alone do not prove the order nor the
    comma space between the two: measure.grammar's `preview` shows both, and a dry run read them
    so (the title at 2). A title without a summary is measured too (send sx4vlkqtocyfwzyql2bny):
    the title alone, then the middle of an earlier day. A label made up in any other way does not
    fit, so it stays unread. One thing the label cannot tell apart: another message, on the same
    side at the same minute, whose own plain text is this text, title and summary joined by comma
    spaces, reads the same; the other messages of the window must still match."""
    if not isinstance(preview, (tuple, list)) or len(preview) != 2 or not _visible_str(preview[0]):
        return None
    return ax._norm(SEP.join(p for p in preview if _visible_str(p)))


def holds(label, text, minute, today=False, preview=None):
    """Whether a bubble's label holds the message `text` sent at `minute` (minutes since local
    midnight), on the local date the check reads on (`today` true) or an earlier one: "whole",
    "ambiguous", "no_time" or None.

    The text is found inside the label, never cut at a fixed length: it must stand between the
    prefix's comma space and the middle's comma space (", " + text + ", "), and the first
    time-shaped token after it, at the middle's start or past it, must show `minute`. A label
    holding the text only inside a longer text, with no comma space right around it, does not hold it ("ok" in "..., ok see you, ..."), and neither does one whose
    time shows another minute: None.

    "whole" only when that reading is the one the label allows: the text starts right after the
    label's first comma space (the prefix holds none of its own), the middle has the shape of
    the message's date (D-2026-10-29-02), and that token is the label's last time-shaped token
    (the trailer holds none). Sent today, the middle is empty, as measured under the Today
    heading: there the rest of a longer text and its comma space would pass for a middle ("see
    you" in "..., see you, at the lift, 10:13 PM, ..."). Sent earlier, the middle is, whole, the
    shape macOS 26.7.2 shows (EARLIER_26_7_2, D-2026-11-06-04) and nothing else: the older rule
    (a not empty middle with no comma space but as its last two characters, D-2026-10-29-02) let
    the rest of a longer Today text pass for a date and guarded nothing measured, so it is gone
    (D-2026-11-09-02, review lane C's I2).
    Otherwise the text could be part of a longer text that has a comma space or a time in it
    ("ok" in "..., ok, see you, ..."), or the label's heading is not the message's date (near
    midnight): the measured shape cannot tell, so "ambiguous", never a match. "no_time": the text stands between the
    separators but no time of a known shape follows it, so its minute cannot be read.

    `preview`: the link preview the DB holds for this very message, or None. When exactly that
    (_preview_text) and a comma space stand right after the text's comma space, the middle starts
    after them, and every rule above holds from there: the time is looked for after the preview,
    since a title may hold a time or a comma space of its own. Only then may the text also start
    right after the label's second comma space, when the second part is one word of 4 letters
    (_LINK_PREFIX). Anything else between the text and the middle (another preview, a part of this
    one, one more word) is read as without a preview, so never "whole"."""
    if not isinstance(label, str) or not isinstance(text, str) or minute is None:
        return None
    lab, want = ax._norm(label), ax._norm(text)
    if not want:
        return None
    key = SEP + want + SEP
    tokens = list(TIME_TOKEN.finditer(lab))
    shown_preview = _preview_text(preview)
    found = set()
    i = lab.find(key)
    while i >= 0:
        after = i + len(key)
        starts = [after]  # where the middle may start: after the text, or after its preview
        if shown_preview and lab.startswith(shown_preview + SEP, after):
            starts.append(after + len(shown_preview + SEP))
        for start in starts:
            m = next((tok for tok in tokens if tok.start() >= start), None)
            shown = minute_of(m.group()) if m is not None else None
            if shown is None:
                found.add("no_time")
            elif shown == minute:
                middle = lab[start:m.start()]
                dated = not middle if today else EARLIER_26_7_2.fullmatch(middle) is not None
                first = i == lab.find(SEP) or (
                    start > after and _LINK_PREFIX.fullmatch(lab[:i]) is not None)
                if first and dated and m.start() == tokens[-1].start():
                    return "whole"
                found.add("ambiguous")
        i = lab.find(key, i + 1)
    return next((r for r in ("ambiguous", "no_time") if r in found), None)


def _pair(bubble, message):
    """One bubble against one DB message (side, text, minute, sent today, link preview; without
    the fourth field, sent earlier; without the fifth, no preview): "whole" (same side, the text
    whole, the minute), "differs" (another side, or the label does not hold the text at that
    minute), or why it cannot be read: "side_unknown" (no side), "label_unreadable" (no time to
    read after the text) or "text_ambiguous" (the text may sit inside a longer one)."""
    side, label = bubble
    want_side, text, minute, today, preview = (*message, *(False, None)[len(message) - 3:])
    got = holds(label, text, minute, today, preview)
    if got is None:
        return "differs"
    if side is None:
        return "side_unknown"
    if side != want_side:
        return "differs"
    return {"whole": "whole", "no_time": "label_unreadable"}.get(got, "text_ambiguous")


def _plain(row, today=None):
    """(side, text, local minute, sent today) of one status.recent_tail row that is plain text,
    with its link preview as a fifth field when the row has one, else None. `today`: the local date the check reads on (None: the clock's)."""
    from_me, ts, kind, text, *preview = row
    if kind != "text" or not isinstance(text, str) or not ax._visible(text) or ts is None:
        return None
    d = datetime.fromtimestamp(ts)
    on = datetime.now().date() if today is None else today
    return ("out" if from_me else "in", ax._norm(text), d.hour * 60 + d.minute, d.date() == on,
            *preview)


def expected(rows, n: int = N, today=None):
    """(reason, bubbles): the chat's last n messages from status.recent_tail (newest first),
    oldest first as (side, text, minute) with the local minute. reason: few_expected (the chat
    has fewer than n messages: a new chat) or non_text_tail (one of the last n is media, a
    deleted message or has no text: the screen shows it in a shape this check does not read)."""
    if len(rows) < n:
        return "few_expected", []
    out = []
    for row in reversed(rows[:n]):
        m = _plain(row, today)
        if m is None:
            return "non_text_tail", []
        out.append(m)
    return None, out


def tail_of(rows, n: int = TAIL_N, today=None):
    """The DB's last n rows (status.recent_tail, newest first), each (side, text, minute), or
    None for a row that is not plain text or that cannot be read: only used to tell a chat left
    scrolled up, so an older row that does not read is simply not matched."""
    out = []
    for row in list(rows)[:n]:
        try:
            out.append(_plain(row, today))
        except Exception:  # noqa: BLE001  an older row that does not read matches nothing
            out.append(None)
    return out


def _behind(bubbles, tail) -> bool:
    """The chat is left scrolled up (D-2026-10-27-02, send 34): the bubbles at the foot of the
    column match an older run of the DB's last rows, the bottom bubble the row at some position
    j >= 1, the one above it row j + 1, and so on ("whole" each, see _pair; a row that is not
    plain text ends the run), while every newer text row, positions 0 to j - 1, has no bubble
    anywhere in the column that holds it. Only the nearest such run counts: a farther one needs
    more of the newest rows absent."""
    for j in range(1, len(tail)):
        run = 0
        while run < len(bubbles) and j + run < len(tail) and tail[j + run] is not None \
                and _pair(bubbles[-1 - run], tail[j + run]) == "whole":
            run += 1
        if run:
            return all(not any(holds(lab, *m[1:]) for _, lab in bubbles)
                       for m in tail[:j] if m is not None)
    return False


def verdict(exp, obs, n: int = N, tail=()) -> dict:
    """Compare the DB's tail with the screen's. exp: (reason, the last n messages oldest first)
    from expected; obs: (reason, bubbles oldest first) from observe; tail: tail_of(rows), to
    tell a chat left scrolled up. {"result": "match"|"mismatch"|"not_at_newest"|"unavailable",
    "reason": code, "expected": count, "observed": count, "matched": how many of the bottom n
    bubbles hold their message whole, on its side, at its minute}. Codes and counts only.

    In order: a DB tail that cannot be compared (few_expected, non_text_tail) or a look that
    cannot be read (observe's reason) is unavailable; the bottom n bubbles holding the n
    messages, in order, is a match; a chat left scrolled up (_behind) is not_at_newest; fewer
    than n bubbles is unavailable (few_observed); bubbles that only fail to read (UNREAD: no
    side, no time to read, a text that may sit inside a longer one) are unavailable, since a
    reading failure is never a mismatch; anything else is a mismatch (differs)."""
    (er, eb), (orr, ob) = exp, obs
    rec = {"result": "unavailable", "reason": None, "expected": len(eb), "observed": len(ob),
           "matched": 0}
    if er:
        rec["reason"] = er
        return rec
    if orr:
        rec["reason"] = orr
        return rec
    pairs = [_pair(b, m) for b, m in zip(ob[-n:], eb)] if len(ob) >= n else []
    rec["matched"] = pairs.count("whole")
    if len(pairs) == n and rec["matched"] == n:
        rec.update(result="match", reason="ok")
    elif _behind(ob, list(tail)):
        rec.update(result="not_at_newest", reason="not_at_newest")
    elif len(ob) < n:
        rec["reason"] = "few_observed"
    elif "differs" not in pairs:
        rec["reason"] = next(r for r in UNREAD if r in pairs)
    else:
        rec.update(result="mismatch", reason="differs")
    return rec


def check(rows, snap, box, header_name, digits, n: int = N, today=None) -> dict:
    """The whole check on one look: the recipient's status.recent_tail rows (newest first, up
    to TAIL_N) against the open conversation in `snap`, whose compose box is `box`, read on the
    local date `today` (None: the clock's, taken once here; tests inject it)."""
    rows = list(rows)
    today = datetime.now().date() if today is None else today
    return verdict(expected(rows, n, today), observe(snap, box, header_name, digits), n,
                   tail_of(rows, today=today))
