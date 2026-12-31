"""The label-free measurement of turn 2 (D-2026-10-26-18): one `measure` block per run, read
from a snapshot the run already took, plus the recipient's DB tail. Nothing here asks
WhatsApp for anything: no AX call, no native read.

The block holds:
- `outline`: one entry per snapshot element in walk order (up to OUTLINE_MAX): index, depth,
  parent index, role, subrole, rounded frame, child count, and its label shape (which label
  fields hold a visible string, each one's length, time-shaped token count and line count,
  whether any holds a digit, whether the whole label is a time).
- `marks`: element indices of the compose box or boxes, the box the pane is judged against,
  every candidate the row rule refused, the chosen row and the elements _pane_header accepts.
  Each outline entry inside the box's column (contents._in_column, at any height) carries the
  stage of contents.observe it stopped at (`stage`).
- `observe`: the counts at each stage of contents.observe for the recipient, and its reason.
- `grammar`: where each of the last TAIL_N text messages of the DB sits inside the labels that
  hold it, as offsets, lengths, separators and words from fixed sets.

Every value is an int, a bool, None or a member of a fixed set: never a character of a label,
of the DB text or of a name. Everything is pure and is tested on fixture trees.
"""
from __future__ import annotations

import re
from datetime import datetime

from . import ax, common, contents

OUTLINE_MAX = 96  # a live window has 73 to 82 elements; the blind tree had 4000
MARKS_MAX = 16  # indices per marker list
TAIL_N = 8  # DB rows the grammar is measured against, newest first
HOLDERS_MAX = 4  # holders recorded per message (the count is always whole)
INDEX_MAX = ax.MAX_ELEMENTS  # an element index or count never reaches past the snapshot's cap
LEN_MAX = 9999  # a length or count is clamped here: 9999 reads "9999 or more"
FRAME_MAX = 10 ** 6  # a frame value is clamped to +-FRAME_MAX (the board's DIAG_INT_MAX)
DEPTH_MAX = 64  # a path is never longer than axnative.MAX_DEPTH + 1
# Outline entries and grammar holders are rows, one value per column in this order, so the
# block stays small enough for the result file (the board reads at most 64 KB). The block
# carries the column names itself.
OUTLINE_COLUMNS = ("i", "depth", "parent", "role", "subrole", "frame", "kids", "stage", "label")
LABEL_COLUMNS = ("digits", "whole_time", "lines", "fields")  # fields: [field, len, times] each
HOLDER_COLUMNS = ("el", "field", "start", "len", "field_len", "before_len", "before_sep",
                  "before_times", "time", "between_len", "between_sep", "minute_eq",
                  "after_len", "words", "ticks", "other_words",
                  "before_commas",  # [how many comma spaces before the text, the first offsets]
                  "in_column")  # words: counts in WORDS order
COMMAS_MAX = 8  # offsets listed per holder (the count is always whole)
# A holder of a message with a link preview (_preview_holder): parts [name, offset, length] and
# gaps [length, separator that starts it], both in label order
PREVIEW_COLUMNS = ("el", "parts", "gaps", "left")

# A time-shaped token anywhere in a label: the reader's own (contents.TIME_TOKEN). Counted
# only; its minute is read by contents.minute_of.
TIME_TOKEN = contents.TIME_TOKEN
# The fixed vocabularies the block may name.
SEPARATORS = ("comma_space", "colon_space", "newline", "space", "other", "none")
WORDS = ("read", "delivered", "sent", "edited", "starred", "pinned", "forwarded")
TICKS = ("✓", "✔")  # check marks WhatsApp may put after a time
# where each element of the compose box's column stopped in contents.observe, or not_read (a
# truncated snapshot, which observe does not read)
STAGES = contents.STAGES + ("not_read",)
BOX_FROM = ("chat_view", "single", "none")
OBSERVE_EXTRA = ("no_box",)  # the reason the measurement adds to observe's own
GRAMMAR_ERRORS = ("tail_not_read", "tail_unreadable", "grammar_failed")
_WORD = re.compile(r"[^\W\d_]+")


def _clamp(n, hi=LEN_MAX):
    return max(0, min(int(n), hi))


def _fields(e):
    """(field, raw string) for every label field holding a visible string, in LABEL_FIELDS
    order."""
    return [(f, e[f]) for f in ax.LABEL_FIELDS if isinstance(e.get(f), str) and ax._visible(e[f])]


def _lines(s: str) -> str:
    """s normalised the way contents normalises (ax._norm) but keeping its line breaks: each
    line normalised, empty lines dropped, joined by one newline. Replacing every newline with a
    space gives ax._norm(s), so an offset in one is an offset in the other."""
    return "\n".join(x for x in (ax._norm(line) for line in s.splitlines()) if x)


def label_shape(e):
    """The label shape of element e as a row (LABEL_COLUMNS): whether any visible label field
    holds a digit, whether the whole label (contents._label) is a time (contents.minute_of),
    the most lines any field holds, and per field [name, length after ax._norm, time-shaped
    tokens]. None when no label field holds a visible string."""
    fs = _fields(e)
    if not fs:
        return None
    norm = [ax._norm(raw) for _, raw in fs]
    main = contents._label(e)
    return [any(c.isdigit() for x in norm for c in x),
            bool(main) and contents.minute_of(main) is not None,
            _clamp(max(len(_lines(raw).split("\n")) for _, raw in fs)),
            [[f, _clamp(len(x)), _clamp(len(TIME_TOKEN.findall(x)))]
             for (f, _), x in zip(fs, norm)]]


def _frame(e):
    b = ax._box(e)
    f = ax._int_frame(list(b)) if b else None
    return [max(-FRAME_MAX, min(v, FRAME_MAX)) for v in f] if f else None


def _indexer(els):
    """id(element) -> walk index, and walk index of each element's parent (or None)."""
    idx = {id(e): i for i, e in enumerate(els)}
    by_path = {}
    for i, e in enumerate(els):
        p = ax._index_path(e.get("path")) if isinstance(e, dict) else None
        if p is not None:
            by_path.setdefault(p, i)
    parents, kids = [], [0] * len(els)
    for e in els:
        p = ax._index_path(e.get("path")) if isinstance(e, dict) else None
        par = by_path.get(p[:-1]) if p is not None and len(p) > 1 else None
        parents.append(par)
        if par is not None:
            kids[par] += 1
    return idx, parents, kids


def _pick_box(snap, header, digits):
    """(box, from): the box contents.observe would be given (ax.chat_view), else the one text
    box with geometry when there is exactly one, else none."""
    ok, _, box = ax.chat_view(snap, header, digits)
    if ok:
        return box, "chat_view"
    boxes = [e for e in snap.get("elements", []) if e.get("role") in ax.TEXT_ROLES and ax._box(e)]
    if len(boxes) == 1:
        return boxes[0], "single"
    return None, "none"


def _stages(snap, box, header, digits):
    """(counts, {id(element): stage}) of contents.observe on this snapshot, through its own
    trace: every element of the compose box's column (box excluded, at any height) with the
    stage it stopped at (contents.STAGES; not_read for a truncated snapshot, which observe does
    not read), the elements carrying the header rule anywhere (`header_els`), the column's size,
    a count per stage, `bubbles` (observe's own answer) and observe's reason."""
    trace = {}
    reason, bubbles = contents.observe(snap, box, header, digits, trace=trace)
    if snap.get("truncated"):
        els = [e for e in snap.get("elements", []) if isinstance(e, dict)]
        pane = contents._pane(els, box)
        column = [e for e in els if e is not box and contents._in_column(e, box, pane)]
        stage = {id(e): "not_read" for e in column}
    else:
        column, stage = trace.get("column", []), trace.get("stage", {})
    counts = {"header_els": len(ax._header_els(snap, header, digits)),  # clamped below
              "column": len(column)}
    for s in contents.STAGES:
        if s != "bubble":  # the bubbles read: observe's own answer, below
            counts[s] = sum(1 for v in stage.values() if v == s)
    counts.update(bubbles=len(bubbles), reason=reason or "ok")
    counts.update({k: min(v, INDEX_MAX) for k, v in counts.items()
                   if isinstance(v, int) and not isinstance(v, bool)})
    return counts, stage


def _sep_end(s: str) -> str:
    """The separator that ends s (the characters before a text)."""
    if not s:
        return "none"
    for tail, name in ((", ", "comma_space"), (": ", "colon_space"), ("\n", "newline"),
                       (" ", "space")):
        if s.endswith(tail):
            return name
    return "other"


def _sep_start(s: str) -> str:
    """The separator that starts s (the characters right after a text)."""
    if not s:
        return "none"
    for head, name in ((", ", "comma_space"), (": ", "colon_space"), ("\n", "newline"),
                       (" ", "space")):
        if s.startswith(head):
            return name
    return "other"


def _side(e, box):
    """"in", "out" or "unknown" by the margin rule contents.observe uses."""
    b = ax._box(e)
    if box is None or b is None:
        return "unknown"
    bx, _, bw, _ = ax._box(box)
    left, right = b[0] - bx, (bx + bw) - (b[0] + b[2])
    return "unknown" if left == right else ("out" if left > right else "in")


# e lies inside the conversation pane (contents._pane) and its frame overlaps the compose
# box's x-range, at any height (D-2026-10-27-05 and the scroll fix): the reader's own rule
# (contents._in_column). No box or no pane, no column.
_in_column = contents._in_column


class TailUnreadable(Exception):
    """A DB tail row the grammar cannot read (wrong shape, or a date the clock refuses)."""


def _read_row(row):
    """(from_me, kind, text, local minute or None) of one status.recent_tail row, else
    TailUnreadable."""
    try:
        from_me, ts, kind, text, *_ = row  # a fifth field: its link preview (grammar)
        minute = None
        if isinstance(ts, (int, float)) and not isinstance(ts, bool):
            d = datetime.fromtimestamp(ts)
            minute = d.hour * 60 + d.minute
    except Exception as e:  # noqa: BLE001  any row that does not read: the outline still stands
        raise TailUnreadable(type(e).__name__) from None
    return from_me, kind, text, minute


def _holder(e_index, field, raw, want, minute):
    """Where the text `want` (ax._norm, case-folded) sits in the field `raw`, as a row
    (HOLDER_COLUMNS), or None when the field does not hold it. Offsets and lengths are counted
    in the field normalised the same way but keeping its line breaks (_lines), case-folded:
    `before_*` is what precedes the text (its length, the separator that ends it, its time
    tokens, and how many comma spaces it holds and where, which shows the prefix's parts); then
    the first time-shaped token after the text: the characters between (length, the separator that
    starts them), whether its minute (contents.minute_of) equals the DB row's local minute, the
    length of what follows it to the end of the field, and that rest as counts of each WORDS word,
    of tick characters and of any other word."""
    f = _lines(raw).casefold()
    start = f.replace("\n", " ").find(want)
    if start < 0:
        return None
    end = start + len(want)
    before, rest = f[:start], f[end:]
    commas = [m.start() for m in re.finditer(re.escape(contents.SEP), before.replace("\n", " "))]
    row = [_clamp(e_index, INDEX_MAX), field, _clamp(start), _clamp(len(want)), _clamp(len(f)),
           _clamp(len(before)), _sep_end(before), _clamp(len(TIME_TOKEN.findall(before))),
           False, None, None, None, None, [0] * len(WORDS), 0, 0,
           [_clamp(len(commas)), [_clamp(c) for c in commas[:COMMAS_MAX]]], False]
    m = TIME_TOKEN.search(rest)
    if m is None:
        return row
    between, after = rest[:m.start()], rest[m.end():]
    words = [w.casefold() for w in _WORD.findall(after)]
    tok = contents.minute_of(m.group())
    row[8:16] = [True, _clamp(len(between)), _sep_start(between),
               minute is not None and tok == minute, _clamp(len(after)),
               [_clamp(words.count(w)) for w in WORDS],
               _clamp(sum(after.count(t) for t in TICKS)),
               _clamp(sum(1 for w in words if w not in WORDS))]
    return row


def _preview_holder(e_index, raw, want, preview):
    """What stands between the text `want` and the time in the field `raw`, for a message with a
    link preview (title, summary), as a row (PREVIEW_COLUMNS), 2026-12-30: which of the two are
    found there whole (the summary looked for past the title first), each one's offset from the
    text's end and its length; the gaps before, between and after them up to the first
    time-shaped token past the last part (or the field's end); and `left`, how many characters
    the parts do not explain. contents._preview_text's make-up, sent today, reads: title,
    summary, three gaps of 2 comma_space, left 6."""
    f = _lines(raw).casefold()
    rest = f[f.replace("\n", " ").find(want) + len(want):]
    flat = rest.replace("\n", " ")
    title, summary = (ax._norm(p).casefold() if isinstance(p, str) else "" for p in preview)
    parts, at = [], flat.find(title) if title else -1
    if at >= 0:
        parts.append(["title", at, len(title)])
    past = at + len(title) if at >= 0 else 0
    s = flat.find(summary, past) if summary else -1
    if s < 0 and summary and at >= 0:
        s = flat.find(summary, 0, at)
    if s >= 0:
        parts.append(["summary", s, len(summary)])
    parts.sort(key=lambda p: p[1])
    last = parts[-1][1] + parts[-1][2] if parts else 0
    m = TIME_TOKEN.search(rest, last)
    gaps, here = [], 0
    for start, end in [(p[1], p[1] + p[2]) for p in parts] + [(m.start() if m else len(rest),) * 2]:
        gaps.append([_clamp(start - here), _sep_start(rest[here:start])])
        here = end
    return [_clamp(e_index, INDEX_MAX), [[n, _clamp(a), _clamp(k)] for n, a, k in parts], gaps,
            _clamp(sum(g[0] for g in gaps))]


def grammar(els, box, rows):
    """The grammar block: for each of the last TAIL_N rows of status.recent_tail (newest
    first), its position, from_me, whether it is a text row, and the outline elements whose
    label holds its whole text (_holder), each flagged `in_column` (_in_column). The summaries
    are about the conversation's bubbles (D-2026-10-26-19), so they count only holders in the
    compose box's column: whether every such holder element's help string is identical and
    its length, and per side of the pane how many holders had characters before their text.
    `outside_column` counts the holders outside it (a chat-list preview, say), so every holder
    found is in a side or there. A message with a link preview also has `preview`: its title's
    and summary's lengths and what its recorded holders show after the text (_preview_holder).
    A row it cannot read raises TailUnreadable."""
    msgs, holder_els, col_els, outside = [], {}, {}, 0
    sides = {s: {"holders": 0, "prefixed": 0} for s in ("in", "out", "unknown")}
    pane = contents._pane(els, box)
    for k, row in enumerate(list(rows)[:TAIL_N]):
        from_me, kind, text, minute = _read_row(row)
        rec = {"pos": k, "from_me": bool(from_me),
               "text": kind == "text" and isinstance(text, str) and ax._visible(text)}
        if not rec["text"]:
            msgs.append(rec)
            continue
        want = ax._norm(text).casefold()
        holders = []
        for i, e in enumerate(els):
            if not isinstance(e, dict):
                continue
            inside = _in_column(e, box, pane)
            for field, raw in _fields(e):
                h = _holder(i, field, raw, want, minute)
                if h is None:
                    continue
                h[HOLDER_COLUMNS.index("in_column")] = inside
                holders.append(h)
                holder_els[i] = e
                if not inside:
                    outside += 1
                    continue
                col_els[i] = e
                side = _side(e, box)
                sides[side]["holders"] += 1
                sides[side]["prefixed"] += 1 if h[5] else 0
        rec.update(text_len=_clamp(len(want)), holder_count=_clamp(len(holders)),
                   # in-column holders first, inside the cap, so the newest bubbles' shape
                   # shows even when chat-list previews precede them in the tree (v1-today)
                   holders=sorted(holders, key=lambda h: not h[-1])[:HOLDERS_MAX])
        if len(row) > 4 and row[4]:
            rec["preview"] = {
                "columns": list(PREVIEW_COLUMNS),
                **{k + "_len": _clamp(len(ax._norm(p))) if isinstance(p, str) else None
                   for k, p in zip(("title", "summary"), row[4])},
                "holders": [_preview_holder(h[0], els[h[0]][h[1]], want, row[4])
                            for h in rec["holders"]]}
        msgs.append(rec)
    helps = [ax._norm(e["help"]) for e in col_els.values()
             if isinstance(e.get("help"), str) and ax._visible(e["help"])]
    same = bool(col_els) and len(helps) == len(col_els) and len(set(helps)) == 1
    for side in sides.values():
        side.update({k: _clamp(v) for k, v in side.items()})
    return {"holder_columns": list(HOLDER_COLUMNS), "words": list(WORDS), "messages": msgs,
            "holder_elements": _clamp(len(holder_els)), "help_count": _clamp(len(helps)),
            "help_same": same, "help_len": _clamp(len(helps[0])) if same else None,
            "sides": sides, "outside_column": _clamp(outside)}


def build(snap, rcpt, rows, why=None):
    """The measure block for one snapshot. `rows`: the recipient's status.recent_tail rows
    (newest first), or None when they were not read; the grammar is then left out and
    `grammar_error` holds `why` (GRAMMAR_ERRORS). Raises on anything unexpected: the caller
    (block) keeps only the exception's class name."""
    els = snap.get("elements") if snap.get("ok") else []
    els = els if isinstance(els, list) else []
    header, digits = rcpt["header_name"], rcpt["digits"]
    idx, parents, kids = _indexer(els)
    box, box_from = _pick_box(snap, header, digits) if els else (None, "none")
    counts, stage = ({"reason": "no_box"}, {}) if box is None else \
        _stages(snap, box, header, digits)
    row, row_code, refused = ax._row_judgement(snap, header, digits) if els else \
        (None, "row_not_found", [])
    outline = []
    for i, e in enumerate(els[:OUTLINE_MAX]):
        ent = [i, 0, parents[i], "other", None, None, _clamp(kids[i], INDEX_MAX), None, None]
        if isinstance(e, dict):
            p = ax._index_path(e.get("path"))
            sub = e.get("subrole")
            ent[1] = min(len(p), DEPTH_MAX) if p else 0
            ent[3] = ax._ax_role(e.get("role"))
            ent[4] = None if sub is None else ax._ax_subrole(sub)
            ent[5] = _frame(e)
            ent[7] = stage.get(id(e))  # null outside the box's column
            ent[8] = label_shape(e)
        outline.append(ent)

    def where(items):
        return [idx[id(e)] for e in items if id(e) in idx][:MARKS_MAX]

    boxes = [e for e in els if isinstance(e, dict) and e.get("role") in ax.TEXT_ROLES]
    heads = [e for e in els if isinstance(e, dict) and box is not None and e is not box
             and ax._labelled(e) and ax._pane_header(e, box, els)]
    out = {"elements": min(len(els), INDEX_MAX), "outline_cut": len(els) > OUTLINE_MAX,
           "truncated": snap.get("truncated") is True, "blind": snap.get("blind") is True,
           "outline_columns": list(OUTLINE_COLUMNS), "label_columns": list(LABEL_COLUMNS),
           "outline": outline,
           "marks": {"boxes": where(boxes), "box": where([box]) if box is not None else [],
                     "box_from": box_from, "refused": where(refused),
                     "refused_count": min(len(refused), INDEX_MAX),
                     "row": where([row]) if row is not None else [], "row_code": row_code,
                     "pane_headers": where(heads)},
           "observe": counts}
    if rows is None:
        out["grammar_error"] = why if why in GRAMMAR_ERRORS else "tail_not_read"
        return out
    try:  # the grammar failing never costs the outline, marks or observe (m5)
        out["grammar"] = grammar(els, box, rows)
    except TailUnreadable:
        out["grammar_error"] = "tail_unreadable"
    except Exception:  # noqa: BLE001
        out["grammar_error"] = "grammar_failed"
    return out


RESULT_BUDGET = 63 * 1024  # bytes: the whole result file, 1 KB under the board's 64 KB read cap


def fit(result, blk, budget=RESULT_BUDGET):
    """blk, cut so that the result carrying it, written compact (common.dumps_compact), stays
    within budget: the outline's tail entries go first (outline_cut true), then, when even an
    empty outline does not fit, the block becomes {"too_large": true}. A result that never
    reaches the bound is given blk unchanged."""
    def size(b):
        return len(common.dumps_compact({**result, "measure": b}).encode("utf-8"))
    if size(blk) <= budget:
        return blk
    outline = blk.get("outline") if isinstance(blk.get("outline"), list) else []
    lo, hi = 0, len(outline)  # the longest outline prefix that fits, by bisection
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if size({**blk, "outline": outline[:mid], "outline_cut": True}) <= budget:
            lo = mid
        else:
            hi = mid - 1
    cut = {**blk, "outline": outline[:lo], "outline_cut": True}
    return cut if size(cut) <= budget else {"too_large": True}


def block(snap, rcpt, tail):
    """build() that never raises: any exception leaves only {"error": <class name>}. `tail` is
    a function giving the recipient's rows (status.recent_tail, TAIL_N of them), or None; an
    exception inside it leaves the grammar out, never the block."""
    try:
        rows, why = None, "tail_not_read"
        if tail is not None:
            try:
                rows = list(tail())
            except Exception:  # noqa: BLE001  the DB read failed: the outline still stands
                rows, why = None, "tail_unreadable"
        return build(snap, rcpt, rows, why)
    except Exception as e:  # noqa: BLE001
        return {"error": type(e).__name__}
