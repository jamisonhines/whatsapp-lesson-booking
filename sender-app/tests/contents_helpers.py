"""Fixtures for the contents-check suites: a WhatsApp-shaped open chat with message bubbles
in the shape measured in the Kestrel session (turn 3)."""
from __future__ import annotations

import time
from datetime import date, timedelta

import sender_helpers as ph
from sender_helpers import el
from sender import contents

T0 = 1_790_000_000  # unix seconds; the tail below is spaced a minute and more apart
PANE_X, PANE_W = 330, 760
# The clock the contents suites read at (D-2026-10-29-02: a message's local date decides its
# bubble's middle): the day after T0, so the fixtures' messages were sent earlier, whatever the
# real date.
READ_DAY = date.fromtimestamp(T0) + timedelta(days=1)


def hhmm(ts, fmt="24"):
    t = time.localtime(ts)
    if fmt == "24":
        return f"{t.tm_hour:02d}:{t.tm_min:02d}"
    h = t.tm_hour % 12 or 12
    return f"{h}:{t.tm_min:02d} {'AM' if t.tm_hour < 12 else 'PM'}"


def msgs(*specs, start=T0):
    """specs: (from_me, text) pairs, oldest first, a few minutes apart: (from_me, ts, text)."""
    return [(me, start + 150 * i, text) for i, (me, text) in enumerate(specs)]


def tail_rows(messages):
    """What status.recent_tail returns for these messages: newest first, kind text."""
    return [(bool(me), ts, "text", text) for me, ts, text in reversed(messages)]


# The bubble label measured in the Kestrel session (sends 34 to 36, D-2026-10-27-02), with synthetic
# letters only: a prefix ending in comma space (14 characters on outgoing bubbles, 25 on incoming
# ones in the group), the text, a middle of 14 starting with comma space, the time, a trailer
# (49 characters with the word "sent" on outgoing bubbles, 48 on incoming ones), and the help
# string text bubbles share (50 characters).
PREFIX = {True: "q" * 12 + ", ", False: "q" * 23 + ", "}
MIDDLE = ", " + "March 7, at "  # the measured 26.7.2 middle, as long as the old one (D-2026-11-09-02)
HELP = "h" * 50


def trailer(me, edited=False):
    """The characters after a bubble's time: the measured status word, other words, padded."""
    words = (["sent"] if me else []) + (["edited"] if edited else []) + ["qq"] * 7
    s = ", " + " ".join(words)
    return s + "q" * max(0, (49 if me else 48) - len(s))


def bubble_label(me, text, time_label, edited=False, prefix=None):
    """A bubble's description in the measured grammar (prefix: a replacement prefix)."""
    return (PREFIX[bool(me)] if prefix is None else prefix) + text + MIDDLE + time_label \
        + trailer(me, edited)


def bubbles(messages, fmt="24", label=None, edited=(), gap=30, prefixes=None):
    """AX elements for the bubbles, in the measured shape: each ONE AXStaticText with no
    children, its description holding prefix, text, middle, time and trailer (bubble_label),
    and the shared help string. Outgoing bubbles sit at the pane's right edge, incoming at the
    left. Each bubble is 40 px high, `gap` px below the one before it. label(ts): the time as
    the bubble shows it (default hhmm(ts, fmt)); edited: indexes whose trailer says edited;
    prefixes: {index: prefix} replacing the measured prefix."""
    out = []
    for i, (me, ts, text) in enumerate(messages):
        y = 100 + (40 + gap) * i
        w = 300
        x = PANE_X + PANE_W - w - 10 if me else PANE_X + 10
        e = el("AXStaticText", x, y, w, 40, path=[0, 1, 20 + 3 * i],
               desc=bubble_label(me, text, label(ts) if label else hhmm(ts, fmt), i in edited,
                                 (prefixes or {}).get(i)))
        e["help"] = HELP
        out.append(e)
    return out


def chat_tree(messages=(), box_value="", header=ph.HEADER, fmt="24", extra=(), label=None,
              edited=(), show_send=None, gap=30):
    t = ph.good_tree(text=box_value, header=header)
    t["elements"] = [e for e in t["elements"] if e.get("role") != "AXButton"]
    if box_value or show_send:
        t["elements"].append(el("AXButton", 1110, 725, 30, 30, desc="Send", path=[0, 1, 6],
                                identifier=ph.SEND_ID))
    t["elements"] += bubbles(list(messages), fmt, label, edited, gap) + list(extra)
    return t


def box_of(snap, header=ph.HEADER, digits=ph.DIGITS):
    from sender import ax
    ok, _, box = ax.chat_view(snap, header, digits)
    assert ok
    return box


def observed(snap, header=ph.HEADER, digits=ph.DIGITS):
    return contents.observe(snap, box_of(snap, header, digits), header, digits)


def checked(snap, messages, header=ph.HEADER, digits=ph.DIGITS, rows=None, today=READ_DAY):
    """contents.check of the snapshot against these messages' DB tail (or `rows`), read on the
    local date `today`."""
    return contents.check(tail_rows(messages) if rows is None else rows, snap,
                          box_of(snap, header, digits), header, digits, today=today)
