"""The sender's own send limits, a second fence independent of the board (plan S2).

A day cap of 40 per day in the Mac's own time zone (common.local_day; the board counts its
cap in settings.md's time_zone, so the two match when the Mac is set to the instructor's zone),
at most 20 per hour, and between two sends a gap of 20 seconds plus 0 to 10 seconds of random
wait. The day and hour caps refuse (rate_day, rate_hour); the gap waits. A send is counted when its press is
about to happen (agent.before_press), whatever the press then does: the message may have gone.
The state file holds unix times only, plus the version guard's `proven` list (vguard.py),
which record() keeps. An unreadable state refuses every send instead of
resetting the count (the probe treated it as empty).
"""
from __future__ import annotations

import json
from pathlib import Path

from . import common

DAY_CAP = 40
PER_HOUR = 20
MIN_GAP = 20
JITTER = 10
KEEP = 2 * 86400


class StateError(Exception):
    pass


def _day(t: float):
    return common.local_day(t)


def check(sends: list, now: float) -> str:
    """"ok" or the fixed code of the cap that blocks."""
    today = _day(now)
    if sum(1 for t in sends if _day(t) == today) >= DAY_CAP:
        return "rate_day"
    if sum(1 for t in sends if now - t < 3600) >= PER_HOUR:
        return "rate_hour"
    return "ok"


def jitter(rng) -> float:
    return rng.uniform(0, JITTER)


def wait_for_gap(sends: list, now: float, extra: float) -> float:
    """Seconds to wait so the press comes at least MIN_GAP + extra after the last send."""
    if not sends:
        return 0
    return max(0, max(sends) + MIN_GAP + extra - now)


def load(path: Path) -> list:
    try:
        with open(path, encoding="utf-8") as fh:
            raw = json.load(fh)
    except FileNotFoundError:
        return []
    except (OSError, ValueError):
        raise StateError("unreadable")
    sends = raw.get("sends") if isinstance(raw, dict) else None
    if not isinstance(sends, list) or not all(
            isinstance(t, (int, float)) and not isinstance(t, bool) for t in sends):
        raise StateError("malformed")
    return [float(t) for t in sends]


def reserve(path: Path, now: float) -> str:
    """Check the caps and, when they pass, record a send at `now`, as one step under an
    exclusive lock next to the state file, so two processes can never read the same count
    and both add one (I1). "ok" or the cap's code; StateError when the state is unreadable."""
    with common.exclusive(Path(path).with_name("state.lock")):
        sends = load(path)
        code = check(sends, now)
        if code == "ok":
            record(path, sends, now)
        return code


def record(path: Path, sends: list, now: float) -> None:
    keep = [t for t in sends if now - t < KEEP] + [now]
    common.write_json_atomic(Path(path), {**_rest(path), "sends": keep})


def _rest(path: Path) -> dict:
    """Every key of the state file but `sends` (the version guard's `proven`), kept when the
    count is written: one file, two writers, both under state.lock."""
    try:
        with open(path, encoding="utf-8") as fh:
            raw = json.load(fh)
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in raw.items() if k != "sends"} if isinstance(raw, dict) else {}
