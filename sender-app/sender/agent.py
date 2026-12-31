"""The sender's LaunchAgent loop in the instructor's user: status every 30 s, one job at a time.

Promoted from the probe's agent.py. Run by launchd through Lessons Sender.app (S5). The board
writes `jobs/job-<send_id>.json`; the result goes to `results/<send_id>.json`.

Create jobs (make-groups): the board also writes `jobs/create-<create_id>.json`; the loop takes
send and create jobs oldest first, one per turn, and a create's result goes to
`results/<create_id>.json`, exactly {create_id, state, code, pressed, group_jid, left_open,
finished} (see _create). Same marker rules: the marker is written inside the Create press, right
before it; nothing is pressed after Create.

Idempotency: right before the press, `results/pressing-<send_id>` is written (after the fence
has counted the send). The result is written after, then the marker removed. A marker with no
result, on start (recover) or when its job comes round, becomes result `unknown` and is never
pressed again. A job whose result exists is ignored. Logs and results carry ids, codes and
counts only, never text, names or numbers.

One press per job across processes (I1): each job runs under an flock on `agent.lock`, the
marker is created with O_EXCL, the fence checks and records under its own lock, and results
are created, never overwritten. Expiry: a job older than job.MAX_AGE (300 s) by its
created_at, or dated in the future, is refused `stale` at pickup, before a gap wait that would
cross that deadline, and again right before the press.
"""
from __future__ import annotations

import contextlib
import json
import logging
import math
import os
import random
import re
import subprocess
import sys
import threading
import time
import unicodedata
from pathlib import Path

from . import axnative, common, create_job, fence, group_create, group_walk, job, sender, status
from . import vguard

STATUS_EVERY = 30
POLL_EVERY = 2
# While the DB cannot be read, exit every so often so launchd starts a fresh process: a grant
# switched on in System Settings is then picked up without anyone visiting the Mac's screen.
BLIND_RESTART = 300
# While a job runs the heartbeat refreshes status.json; a job reaches its press within
# job.MAX_AGE and confirms within 30 s, so a beat past this means the job is stuck.
BUSY_MAX = job.MAX_AGE + 60
MARKER = re.compile(r"^pressing-([A-Za-z0-9_-]{1,40})$")
# The idle wait (round 2a): WhatsApp is raised only after `any` hardware input is IDLE_MIN
# seconds old (the bench's reading, tools/smoke/idle_smoke.py), read every IDLE_STEP seconds
# for at most IDLE_CAP seconds, and never past the job's own deadline.
IDLE_MIN = 3.0
IDLE_CAP = 60.0
IDLE_STEP = 0.5
# A create result's code: the plugin's rule (a string of at most 80 characters), kept to a code's
# shape so a malformed walk result never puts other text in a result.
CREATE_CODE = re.compile(r"^[a-z][a-z0-9_]{0,79}$")

log = logging.getLogger("lessons-sender")

# The dry fence (repair fix round, C1). sender.py is mostly a repair's to edit, so a dry or trial
# run never trusts it to stop before Send: run_send gets ops whose Send press is refused, not
# pressed, and logged. Refused: press_button (ax's press, which only ever presses the Send
# button), an action on a path a look of this run showed as the Send button, and an action whose
# label, menu title or menu item is a Send word. The Send words and the identifier are kept here,
# in this protected file, as ax.find_send_button matches them (ax.SEND_LABELS, ax.SEND_ID), so an
# edit of ax.py cannot open the fence. A refusal makes the run `failed`/`press_refused`, whatever
# the run itself reports, so a trial never passes on a run that asked to press.
# Everything else is a fixed list too (final review BI3): the operations and the `perform` actions
# the dry path uses today. Any other (a new way to post a key, AXConfirm on the message box) is not
# done, and the run is `failed`/`act_refused`.
FENCE_SEND_WORDS = ("Send", "Send message")
FENCE_SEND_ID = "ChatBar_SendButton"
FENCE_REFUSED = "not_button"  # one of sender.NOT_PRESSED: read as "the press never ran"
# ops methods that only read: passed through untouched. Every other method is checked.
FENCE_READS = frozenset({
    "app_running", "wa_version", "wa_process", "idle", "db_baseline", "lookup_chat", "lookup_new",
    "new_sessions", "recent_tail", "measure_tail", "find_sent", "outbound_since", "reply_row",
    "clock", "sleep", "ax_shape", "raw_actions", "menu_titles", "menu_bar_items", "front_app",
    "app_runs"})


# ops methods that act and that a dry run uses. Any name in neither list is refused.
FENCE_ACTS = frozenset({
    "ax_snapshot", "open_url", "close_window", "relaunch", "make_frontmost", "row_act",
    "press_back", "select_child", "press_scroll", "set_text", "wake", "perform", "press_menu_item",
    "press_menu_bar", "cancel_menu", "open_search", "type_search", "cancel_search"})
FENCE_ACTIONS = frozenset({"AXPress", "AXCancel", "AXShowMenu", "AXScrollUpByPage",
                           "AXScrollDownByPage"})
FENCE_CUSTOM = "Name:Reply"  # the first line of a bubble's own Reply action (reply.action_word)
FENCE_VALUES = frozenset({"spare", "recover"})  # what the sender reads that is not a method


def _fence_action_ok(a, k) -> bool:
    """perform's action: one of FENCE_ACTIONS, or the bubble's Reply."""
    action = k.get("action", a[1] if len(a) > 1 else None)
    return isinstance(action, str) and (
        action in FENCE_ACTIONS or action.split("\n", 1)[0] == FENCE_CUSTOM)


def _fence_norm(s) -> str:
    """ax._norm, kept here: NFKC, format characters (WhatsApp's U+200E) dropped, spaces folded."""
    if not isinstance(s, str):
        return ""
    s = unicodedata.normalize("NFKC", s)
    s = "".join(" " if unicodedata.category(c) == "Zs" else c for c in s
                if unicodedata.category(c) != "Cf")
    return " ".join(s.split())


def _fence_path(v):
    """An index path (a list or tuple of non-negative ints), or an element's, else None."""
    if isinstance(v, dict):
        v = v.get("path")
    if isinstance(v, (list, tuple)) and v and all(
            isinstance(i, int) and not isinstance(i, bool) and i >= 0 for i in v):
        return tuple(v)
    return None


def _fence_is_send(e) -> bool:
    """A snapshot element that is the Send button: an AXButton with Send's identifier or a Send word."""
    return isinstance(e, dict) and e.get("role") == "AXButton" and (
        e.get("identifier") == FENCE_SEND_ID
        or _fence_norm(e.get("desc")) in FENCE_SEND_WORDS
        or _fence_norm(e.get("title")) in FENCE_SEND_WORDS)


def _fence_words(name, a, k):
    """The label-like arguments of an action: perform's label, a menu item's title, a menu bar item."""
    if name == "perform":
        return [k.get("label"), a[3] if len(a) > 3 else None]
    if name == "press_menu_item":
        return [k.get("title"), a[0] if a else None]
    if name == "press_menu_bar":
        return [k.get("item"), a[1] if len(a) > 1 else None, k.get("menu"), a[0] if a else None]
    return []


def _dry_ops(inner, sid):
    """(ops for a dry or trial run, what was refused: "send" for a press of Send, "act" for
    anything else outside the fixed lists). The real ops stay in this closure, never an attribute
    of the wrapper."""
    refused = []
    send_paths = set()

    def refuse(name):
        refused.append("send")
        log.error("job %s: a dry run asked to press Send (%s); refused, nothing pressed", sid, name)
        return FENCE_REFUSED

    def refuse_act(name):
        refused.append("act")
        log.error("job %s: a dry run asked for %s; refused, nothing done", sid, name)
        return FENCE_REFUSED

    def look(snap):
        if isinstance(snap, dict) and isinstance(snap.get("elements"), list):
            for e in snap["elements"]:
                p = _fence_path(e.get("path")) if _fence_is_send(e) else None
                if p is not None:
                    send_paths.add(p)
        return snap

    def checked(name, method):
        def act(*a, **k):
            if name == "press_button":
                return refuse(name)
            if any(_fence_path(v) in send_paths for v in list(a) + list(k.values())
                   if _fence_path(v) is not None):
                return refuse(name)
            if any(_fence_norm(w) in FENCE_SEND_WORDS for w in _fence_words(name, a, k)):
                return refuse(name)
            if name == "perform" and not _fence_action_ok(a, k):
                return refuse_act(name)
            return method(*a, **k)
        return act

    class DryOps:
        __slots__ = ()

        def __getattr__(self, name):
            if name.startswith("__"):
                raise AttributeError(name)  # no __dict__ or other way through to the real ops
            value = getattr(inner, name)
            if name == "ax_snapshot":
                return lambda *a, **k: look(value(*a, **k))
            if not callable(value):
                if name not in FENCE_VALUES:
                    raise AttributeError(name)
                return value
            if name in FENCE_READS:
                return value
            if name != "press_button" and name not in FENCE_ACTS:
                return lambda *a, **k: refuse_act(name)
            return checked(name, value)

        def __setattr__(self, name, value):
            # run_send turns ops.recover off and on; nothing else may be set on the real ops (an
            # `ops.idle = ...` would replace the agent's own idle read)
            if name != "recover":
                raise AttributeError(name)
            setattr(inner, name, value)

    return DryOps(), refused


def _result_path(home, sid):
    return common.results_dir(home) / f"{sid}.json"


def _marker_path(home, sid):
    return common.results_dir(home) / f"pressing-{sid}"


def _unknown_after_restart(sid):
    return {"send_id": sid, "state": "unknown", "code": "restart_after_press", "pressed": True,
            "wa_pk": None, "steps": [], "finished": common.now_iso()}


def _create_result(cid, state, code, pressed=0, group_jid=None, left_open=False):
    """A create's result, exactly the plugin's createResult keys: codes, a count, a boolean and
    the group JID only, never the name or the numbers."""
    return {"create_id": cid, "state": state, "code": code, "pressed": pressed,
            "group_jid": group_jid, "left_open": left_open, "finished": common.now_iso()}


def _create_unknown_after_restart(cid):
    return _create_result(cid, "unknown", "restart_after_press", pressed=1)


def _marker_is_create(path, sid) -> bool:
    """A create's marker holds {"create_id", "at"}, a send's {"send_id", "at"}. A marker that
    cannot be read is a create's when its id has a create id's shape (`g` ids)."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            data = os.read(fd, 4096)
        finally:
            os.close(fd)
        obj = json.loads(data.decode("utf-8"))
    except (OSError, ValueError):
        obj = None
    if isinstance(obj, dict) and ("create_id" in obj or "send_id" in obj):
        return obj.get("create_id") == sid
    return bool(create_job.ID.match(sid))


def _unlink(p: Path):
    try:
        os.unlink(p)  # removes a link itself, never its target
    except OSError:
        pass


def recover(home=None) -> list:
    """On start: every pressing marker without a result becomes result `unknown`. Returns the
    ids so marked. Markers whose result exists are just removed. Runs under the agent lock, the
    one a job runs under: a second process starting while the first is between its marker and
    its result waits, then finds the result and no marker (m-a). Where the lock cannot be
    taken (a link in its place, no access) nothing is marked: a marker is then judged when its
    job comes round, and the job itself is refused (m-d)."""
    try:
        with common.exclusive(common.agent_lock_path(home)):
            return _recover(home)
    except OSError as e:
        log.error("recover: agent lock unusable: %s", type(e).__name__)
        return []


def _recover(home) -> list:
    out = []
    rdir = common.results_dir(home)
    try:
        names = sorted(os.listdir(rdir))
    except OSError:
        return out
    for n in names:
        m = MARKER.match(n)
        if not m:
            continue
        sid = m.group(1)
        if not os.path.lexists(_result_path(home, sid)):
            res = _create_unknown_after_restart(sid) if _marker_is_create(rdir / n, sid) \
                else _unknown_after_restart(sid)
            try:
                common.write_json_atomic(_result_path(home, sid), res, exclusive=True)
                out.append(sid)
                log.info("job %s: marker without result, recorded unknown", sid)
            except FileExistsError:
                pass
        _unlink(rdir / n)
    return out


def _refuse(sid, step, code, **extra):
    run = sender.Run(sid)
    run.step(step, False, code, **extra)
    return run.done("failed", code)


def _idle_seconds(reading):
    """The `any` reading as a float, or None when it cannot be told (never idle)."""
    try:
        v = float(reading["any"])
    except (TypeError, KeyError, ValueError):
        return None
    return v if math.isfinite(v) and v >= 0 else None


def _input_ages(reading):
    """(key, click) in seconds as floats, or None when either cannot be told."""
    try:
        key, click = float(reading["key"]), float(reading["click"])
    except (TypeError, KeyError, ValueError):
        return None
    return (key, click) if all(math.isfinite(v) and v >= 0 for v in (key, click)) else None


def _person_since(ops, since) -> bool:
    """A person touched the Mac less than `since` seconds ago. False when it cannot be told."""
    try:
        age = float(ops.touched())
    except Exception:  # noqa: BLE001
        return False
    return math.isfinite(age) and 0 <= age < since


def _wait_idle(j, ops, now, sleep):
    """Wait until the Mac has had no input for IDLE_MIN seconds. Returns (code, waited_ms):
    "ok", "user_active" (the cap or the job's deadline came first) or "idle_unreadable" (a
    reading could not be had: no further read). waited_ms runs from the first read to the last,
    by the injected clock."""
    t0 = now()
    while True:
        seen = _idle_seconds(ops.idle())
        ms = int(round((now() - t0) * 1000))
        if seen is None:
            return "idle_unreadable", ms
        if seen >= IDLE_MIN:
            return "ok", ms
        # the next read comes IDLE_STEP later: not past the cap, not past the deadline
        if now() - t0 + IDLE_STEP > IDLE_CAP or job.is_stale(j, now() + IDLE_STEP):
            return "user_active", ms
        sleep(IDLE_STEP)


# The `restore_front` step's codes (round 3). They are step codes only: the run's own state and
# code are never changed by the restore.
R_OK, R_NOT_NEEDED, R_USER_MOVED = "ok", "not_needed", "user_moved"
R_APP_GONE, R_FAILED = "app_gone", "failed"
RESTORE_CODES = (R_OK, R_NOT_NEEDED, R_USER_MOVED, R_APP_GONE, R_FAILED)


def _read_front(ops):
    """The pid of the app in front, or None; a read that raises is None, never a stop."""
    try:
        return ops.front_app()
    except Exception:  # noqa: BLE001
        return None


def _restore_code(ops, front):
    """What to do for the app that was in front (round 3), and the code of having done it."""
    if front is None:
        return R_FAILED  # nothing known to restore
    proc = ops.wa_process()
    wa = proc.get("pid") if isinstance(proc, dict) else None
    if front == wa:
        return R_NOT_NEEDED
    if not ops.app_runs(front):
        return R_APP_GONE
    now = ops.front_app()
    if now is None:
        return R_FAILED
    if now == wa:
        return R_OK if ops.restore_front(front) is True else R_FAILED
    return R_NOT_NEEDED if now == front else R_USER_MOVED


def _restore_front(ops, front) -> dict:
    """The `restore_front` step. Never raises, never changes the run; a code only, no name."""
    try:
        code = _restore_code(ops, front)
    except Exception:  # noqa: BLE001
        code = R_FAILED
    return {"step": "restore_front", "ok": code != R_FAILED, "code": code}


def _send(j: dict, cfg: dict, ops, home, now, sleep, rng) -> dict:
    """_gated, with WhatsApp's version read first (vguard): its `version` step leads every
    result's steps, and a dry run that ends at its dry stop with every step ok, that step
    included, records the version as proven (never for a `trial` job). The reading is the version and the running
    process (vguard.snapshot); before_press reads it again (fix round I-1), and a dry run
    proves only if its end reading still matches its start."""
    sp = common.state_path(home)
    snap = vguard.snapshot(ops)
    version = snap["version"]
    proven = vguard.is_proven(sp, version)
    lead = {"step": "version", "ok": version is not None,
            "code": "ok" if version is not None else "version_unreadable"}
    if version is not None:
        lead["version"] = version
    lead["proven"] = proven
    seen = {}  # _gated puts the front app's pid here once the idle wait has passed
    res = None
    try:
        res = _gated(j, cfg, ops, home, now, sleep, rng, snap, proven, seen)
    finally:
        # Round 3: every run that got past the idle wait (sent, refused, dry, an exception)
        # puts the app the instructor had in front back, before the result is written.
        if "front" in seen:
            restore = _restore_front(ops, seen["front"])
            log.info("job %s: restore_front=%s", j["send_id"], restore["code"])
            if res is not None:
                res["steps"].append(restore)
    steps = res["steps"]
    if not (steps and steps[0].get("step") == "version"):
        steps.insert(0, lead)
    if res.get("state") == "dry" and res.get("code") == "dry_stop" and all(
            st.get("ok") is True for st in steps if st.get("step") != "restore_front"
    ) and vguard.snapshot(ops) == snap:
        if j["trial"] is True:
            log.info("job %s: trial, version not proven", j["send_id"])
        else:
            try:
                vguard.prove(sp, version, j["send_id"], common.now_iso())
            except Exception as e:  # noqa: BLE001  the dry result stands, nothing is proven
                log.error("job %s: proof not recorded: %s", j["send_id"], type(e).__name__)
    return res


def _with_idle(res, idle_step):
    """The passed idle step leads the steps of the run after it (_send puts `version` before)."""
    res["steps"].insert(0, idle_step)
    return res


def _gated(j: dict, cfg: dict, ops, home, now, sleep, rng, snap, proven, seen) -> dict:
    sid = j["send_id"]
    version = snap["version"]
    sp = common.state_path(home)
    if job.is_stale(j, now()):
        return _refuse(sid, "expiry", "stale")
    if j.get("new_chat") is True and "reply" in j:
        # A new chat has no message to reply to: never both in one job (round 2f part 2).
        return _refuse(sid, "recipient", "bad_new_chat")
    allow = cfg.get("allow_jids")
    if common.is_group(j["chat_jid"]):
        # A group is sent to only when allow_jids lists it, or, with allow_jids null, when
        # allow_groups is "all" or lists it (D-2026-11-09-06): no allowlist allows no group.
        ag = cfg.get("allow_groups")
        if isinstance(allow, list):
            ok = j["chat_jid"] in allow
        else:
            ok = allow is None and (ag == "all" or isinstance(ag, list) and j["chat_jid"] in ag)
        if not ok:
            return _refuse(sid, "allow", "not_allowed")
    elif allow is not None and j["chat_jid"] not in allow:
        return _refuse(sid, "allow", "not_allowed")
    try:
        sends = fence.load(sp)
    except fence.StateError:
        return _refuse(sid, "fence", "rate_state_unreadable")
    code = fence.check(sends, now())
    if code != "ok":
        return _refuse(sid, "fence", code)
    wait = fence.wait_for_gap(sends, now(), fence.jitter(rng))
    if wait > fence.MIN_GAP + fence.JITTER:
        return _refuse(sid, "fence", "rate_clock")  # a send time in the future: clock moved back
    if job.is_stale(j, now() + wait):
        return _refuse(sid, "expiry", "stale")  # never sleep past the job's deadline (m8)
    if wait > 0:
        sleep(wait)
    if j.get("dry") is not True:
        # The version guard, before the first WhatsApp read: a dry run always runs.
        if version is None:
            return _refuse(sid, "version", "version_unreadable", proven=False)
        if not proven:
            return _refuse(sid, "version", "version_unproven", version=version, proven=False)
    # The idle wait, before WhatsApp or its data is touched: a dry run waits too.
    idle_code, waited_ms = _wait_idle(j, ops, now, sleep)
    if idle_code == "user_active":
        return _refuse(sid, "idle", "user_active", waited_ms=waited_ms)
    if idle_code == "idle_unreadable":
        return _refuse(sid, "idle", "idle_unreadable", waited_ms=waited_ms)
    idle_step = {"step": "idle", "ok": True, "code": "ok", "waited_ms": waited_ms}
    t_idle = now()  # the press check's reference (round 2b): input since here is the person's
    seen["front"] = _read_front(ops)  # round 3: read once, before WhatsApp is touched
    try:
        # A job with new_chat goes to a number WhatsApp holds no conversation with
        # (status.new_recipient: chat_not_new when it does); any other job as before.
        if j.get("new_chat") is True:
            rcpt = ops.lookup_new(j["chat_jid"])
        else:
            rcpt = ops.lookup_chat(j["chat_jid"])
            rcpt.pop("new", None)
    except status.ChatError as e:
        return _with_idle(_refuse(sid, "recipient", e.code), idle_step)
    except Exception as e:  # noqa: BLE001  any DB failure means no send
        return _with_idle(_refuse(sid, "recipient", "db_unreadable", error=type(e).__name__),
                          idle_step)

    ref = {"snap": snap}  # the guard's reading before_press compares with

    def relaunched():
        # The sender itself quit and reopened WhatsApp (sender._relaunch, a spare Mac only):
        # the reopened process becomes the reading before_press compares with, only when it
        # runs the same version (True). Another version or none: False, and the run stops
        # version_changed. Any restart the sender did not make stays version_changed too.
        again = vguard.snapshot(ops)
        if again["version"] is None or again["version"] != version:
            return False
        ref["snap"] = again
        return True

    def can_relaunch():
        # no quit for a run that could not be pressed anyway: the job would pass its age
        # limit before the relaunch and the open step after it could end
        return not job.is_stale(j, now() + sender.RELAUNCH_NEEDS)

    def before_press():
        # A key or a click since the idle wait passed is the person's: no press, so what they
        # typed never lands in a client's chat (round 2b). `any` is not used: the sender's own
        # posted keys reset it. A dry run is checked too. Unreadable is not idle.
        ages = _input_ages(ops.idle())
        if ages is None:
            return "idle_unreadable"
        since = now() - t_idle
        if ages[0] < since or ages[1] < since:
            return "user_input_during_send"
        if job.is_stale(j, now()):
            return "stale"  # no press later than created_at + MAX_AGE, whatever the flow took
        # The same running WhatsApp, on the same version, that the guard checked (I-1): an
        # update or relaunch since then, or a proof gone, means no press. A dry run need not
        # be on a proven version, but it too stops on a change: it then proves nothing.
        again = vguard.snapshot(ops)
        if again != ref["snap"] or (j.get("dry") is not True
                             and not vguard.is_proven(sp, again["version"])):
            return "version_changed"
        if j.get("dry"):
            # The same caps decide, but a dry run never presses: no count, no marker.
            try:
                return fence.check(fence.load(sp), now())
            except fence.StateError:
                return "rate_state_unreadable"
        try:
            code = fence.reserve(sp, now())
            if code != "ok":
                return code
            # Created, never overwritten: a marker already there belongs to another run.
            common.write_json_atomic(_marker_path(home, sid),
                                     {"send_id": sid, "at": common.now_iso()}, exclusive=True)
        except FileExistsError:
            log.error("job %s: a pressing marker already exists", sid)
            return "marker_exists"
        except Exception as e:  # noqa: BLE001  no marker, no press
            log.error("job %s: pre-press write failed: %s", sid, type(e).__name__)
            return "marker_failed"
        return "ok"
    def stale(ahead=0):
        # the job's age rule, `ahead` seconds from now: the sender ends a run `stale` before
        # an open step it could not finish in time (sender.STALE_AHEAD)
        return job.is_stale(j, now() + ahead)
    fenced = j.get("dry") is True or j.get("trial") is True
    run_ops, refused = _dry_ops(ops, sid) if fenced else (ops, [])
    res = sender.run_send(j, rcpt, run_ops, before_press=before_press, relaunched=relaunched,
                          can_relaunch=can_relaunch, stale=stale)
    if refused:
        # The fence held: nothing of it was done through ops, and the run is not a dry stop.
        send = "send" in refused
        res["steps"].append({"step": "dry_fence", "ok": False,
                             "code": "send_refused" if send else "act_refused",
                             "count": refused.count("send") if send else len(refused)})
        res["state"], res["code"] = "failed", "press_refused" if send else "act_refused"
    elif (j.get("dry") is True and res["state"] == "failed"
          and _person_since(ops, now() - t_idle)):
        # The person came back during a dry run: what it found then says nothing about the
        # sender. `user_active` is interrupted, not failed (src/health.ts). A real send keeps its
        # code.
        res["steps"].append({"step": "person_back", "ok": False, "code": res["code"]})
        res["code"] = "user_active"
    return _with_idle(res, idle_step)


def handle(path: Path, cfg: dict, ops, home=None, now=time.time, sleep=time.sleep,
           rng=random.SystemRandom(), maker=None) -> dict | None:
    """Process one job file and always remove it. Returns the result written, if any. The
    whole job runs under the agent lock: a second sender process waits, then finds the job
    gone (I1). A lock that cannot be taken (a link in its place, no access) refuses the job
    with a result, `lock_unavailable`, and removes it: no retry every 2 s until it goes stale
    (m-d). A `create-` file is a create job (_handle_create, with `maker`: RealMaker when
    None)."""
    try:
        with contextlib.ExitStack() as stack:
            try:
                stack.enter_context(common.exclusive(common.agent_lock_path(home)))
            except OSError as e:
                return _lock_refused(path, home, e)
            if _is_create(path):
                return _handle_create(path, cfg, ops, home, now, sleep, rng, maker)
            return _handle(path, cfg, ops, home, now, sleep, rng)
    finally:
        _unlink(path)


def _is_create(path) -> bool:
    return Path(path).name.startswith("create-")


def _lock_refused(path, home, e):
    if _is_create(path):
        m = create_job.NAME.match(Path(path).name)
        sid = m.group(1) if m else None
        res = _create_result(sid, "failed", "lock_unavailable")
    else:
        m = job.NAME.match(Path(path).name)
        sid = m.group(1) if m else None
        res = {"send_id": sid, "state": "failed", "code": "lock_unavailable", "pressed": False,
               "wa_pk": None, "steps": [], "finished": common.now_iso()}
    log.error("job %s: agent lock unusable: %s", sid, type(e).__name__)
    try:
        if not m:
            common.write_json_atomic(common.results_dir(home) / "last-rejected.json", res)
        elif not os.path.lexists(_marker_path(home, sid)):
            _write_result(_result_path(home, sid), res, sid)  # created, never overwritten
    except OSError as e2:
        log.error("job %s: refusal not written: %s", sid, type(e2).__name__)
    return res


def _write_result(target, res, sid) -> bool:
    try:
        common.write_json_atomic(target, res, exclusive=True, compact=True)
        return True
    except FileExistsError:
        log.error("job %s: a result already exists, kept", sid)
        return False


def _handle(path, cfg, ops, home, now, sleep, rng):
    rdir = common.results_dir(home)
    m = job.NAME.match(Path(path).name)
    try:
        try:
            j = job.read_file(path, os.getuid(), groups=cfg.get("groups") is True)
        except job.JobError as e:
            sid = m.group(1) if m else None
            res = {"send_id": sid, "state": "failed", "code": "bad_job", "job_error": e.code,
                   "pressed": False, "wa_pk": None, "steps": [], "finished": common.now_iso()}
            if not m:
                common.write_json_atomic(rdir / "last-rejected.json", res)
            elif not os.path.lexists(_marker_path(home, sid)):
                _write_result(_result_path(home, sid), res, sid)
            log.info("job rejected: %s", e.code)
            return res
        sid = j["send_id"]
        target = _result_path(home, sid)
        if os.path.lexists(target):
            log.info("job %s: result exists, ignored", sid)
            return None
        if os.path.lexists(_marker_path(home, sid)):
            res = _unknown_after_restart(sid)
        else:
            try:
                res = _send(j, cfg, ops, home, now, sleep, rng)
            except Exception as e:  # noqa: BLE001  a result, never silence (m9)
                log.error("job %s: run failed: %s", sid, type(e).__name__)
                res = _unknown_after_restart(sid) if os.path.lexists(_marker_path(home, sid)) \
                    else _refuse(sid, "run", "internal_error", error=type(e).__name__)
            if res.get("code") == "marker_exists":
                return res  # the marker and the result are the other run's
        if _write_result(target, res, sid):
            _unlink(_marker_path(home, sid))
        log.info("job %s: state=%s code=%s", sid, res.get("state"), res.get("code"))
        return res
    finally:
        _unlink(path)


class RealMaker:
    """The real side of a create job: WhatsApp's own DB read with the name DBs' numbers
    (group_create.db_state), the walk's native with its one-press bind (group_create.bind), and
    the walk itself (group_create.create)."""

    def __init__(self, home=None):
        self.home = home

    def reader(self):
        """One job's DB reader: the name DBs read once, then each call reads WhatsApp's DB.
        A name DB that cannot be read makes every read None (db_unreadable)."""
        db = common.wa_db_path(self.home)
        try:
            names = status.AllNames(db.parent)
        except Exception:  # noqa: BLE001  status.ChatError and anything else: unreadable
            return lambda: None
        return lambda: group_create.db_state(db, names.phones_of)

    def native(self):
        return group_create.bind(group_walk.RealNative())

    def own_jid(self):
        """The account's own phone JID from WhatsApp's shared settings file (OwnJabberID, the
        file the plugin reads too), or None when it can't be read or is not a phone JID."""
        f = (common.wa_db_path(self.home).parent / "Library" / "Preferences"
             / "group.net.whatsapp.WhatsApp.shared.plist")
        try:
            # plutil, as the plugin: Python's plistlib refuses WhatsApp's file (checked live)
            got = subprocess.run(["/usr/bin/plutil", "-extract", "OwnJabberID", "raw", "-o", "-",
                                  str(f)], capture_output=True, timeout=5, check=False)
        except Exception:  # noqa: BLE001  plutil missing or hung: not known
            return None
        own = got.stdout.decode("utf-8", "replace").strip() if got.returncode == 0 else None
        return own if isinstance(own, str) and common.JID.fullmatch(own) else None

    def create(self, native, read, now, plan, dry, own_jid, may_press=None):
        return group_create.create(native, read, now, plan, dry, own_jid, may_press=may_press)


def _create_code(code) -> str:
    return code if isinstance(code, str) and CREATE_CODE.fullmatch(code) else "bad_code"


def _map_create(cid, out, dry) -> dict:
    """group_create.create's dict as the result. made: a real job, result ok, exactly one press,
    the DB's group JID, nothing left open. dry: a dry job, result ok, no press. failed: no press,
    with the walk's code. unknown: any press counted that is not made (a press counted before
    a failure is never failed)."""
    if not isinstance(out, dict):
        return _create_result(cid, "unknown", "bad_create_result", pressed=1, left_open=True)
    code = _create_code(out.get("result"))
    presses = out.get("create_presses")
    left = out.get("left_open") is not False
    db = out.get("db") if isinstance(out.get("db"), dict) else {}
    jid = db.get("group_jid") if common.is_group(db.get("group_jid")) else None
    if type(presses) is not int or presses < 0:
        return _create_result(cid, "unknown", "bad_create_result", pressed=1, left_open=left)
    if presses == 0:
        if code == "ok" and dry and not left:
            return _create_result(cid, "dry", None)
        if code == "ok":
            code = "create_not_pressed"
        return _create_result(cid, "failed", code, left_open=left)
    if presses == 1 and code == "ok" and not dry and jid is not None and not left:
        return _create_result(cid, "made", None, pressed=1, group_jid=jid)
    return _create_result(cid, "unknown", "create_not_proven" if code == "ok" else code,
                          pressed=presses, group_jid=jid, left_open=left)


def _keep_steps(home, cid, out) -> None:
    """The walk's steps (label-free outlines: roles, frames, known control words; never a
    name, number or the group name) to results/<id>.steps.json, owner-only, for diagnosing a
    stop. Never fails the job."""
    steps = out.get("steps") if isinstance(out, dict) else None
    if not isinstance(steps, list):
        return
    try:
        path = common.results_dir(home) / f"{cid}.steps.json"
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "w") as fh:
            json.dump({"create_id": cid, "steps": steps}, fh, separators=(",", ":"), default=str)
    except Exception as e:  # noqa: BLE001
        log.error("create %s: steps not kept: %s", cid, type(e).__name__)


FRONT_TRIES, FRONT_GAP = 5, 0.5  # a create's raise: read back up to 5 times, about 2 s


def _create(j: dict, cfg: dict, ops, home, now, sleep, rng, maker, seen) -> dict:
    """One create job, in _gated's order: stale, the `create` switch (create_off), the fence
    (its caps and the gap; the slot itself is counted at the press, as a send's), the version (a
    real job only: proven for creates, vguard create_proven), the idle wait, WhatsApp raised,
    the prechecks (group_create.prechecks, on one DB read), then the walk (maker.create, the
    same reader). The Create press goes through a wrapper on the native: the fence slot and
    the pressing marker (O_EXCL) are written first, and with either missing nothing is pressed.
    A dry job's wrapper never presses. A clean dry run on an unchanged WhatsApp records the
    version as create-proven. `seen` gets the front app (for the restore) and whether the press
    was reached."""
    cid, dry = j["create_id"], j["dry"] is True
    sp = common.state_path(home)

    def fail(code):
        return _create_result(cid, "failed", code)
    if create_job.is_stale(j, now()):
        return fail("stale")
    if cfg.get("create") is not True:
        return fail("create_off")
    try:
        sends = fence.load(sp)
    except fence.StateError:
        return fail("rate_state_unreadable")
    code = fence.check(sends, now())
    if code != "ok":
        return fail(code)
    wait = fence.wait_for_gap(sends, now(), fence.jitter(rng))
    if wait > fence.MIN_GAP + fence.JITTER:
        return fail("rate_clock")
    if create_job.is_stale(j, now() + wait):
        return fail("stale")
    if wait > 0:
        sleep(wait)
    snap = vguard.snapshot(ops)
    version = snap["version"]
    if not dry:
        if version is None:
            return fail("version_unreadable")
        if not vguard.is_create_proven(sp, version):
            return fail("version_unproven")
    idle_code, _waited = _wait_idle(j, ops, now, sleep)
    if idle_code != "ok":
        return fail(idle_code)
    seen["front"] = _read_front(ops)
    for tries in range(FRONT_TRIES):
        # macOS switches apps a moment after it is asked (live on the Air, 2026-12-22: the
        # raise said ok, the read back said not yet): ask again, FRONT_GAP apart.
        if tries:
            sleep(FRONT_GAP)
        try:
            fcode, _used, front = ops.make_frontmost()
        except Exception:  # noqa: BLE001
            fcode, front = "front_failed", False
        if fcode != "ok" or front is True:
            break
    if fcode != "ok" or front is not True:
        return fail(fcode if fcode != "ok" else "not_frontmost")
    plan = group_create.Plan(j["name"], tuple(j["members"]), dry)
    own_jid = cfg.get("own_jid") or maker.own_jid()
    read = maker.reader()
    code = group_create.prechecks(read(), plan, own_jid, version, sp)
    if code:
        return fail(code)
    native = maker.native()
    press = native.press_create

    def press_create(path, expect=None):
        # Counted by the walk as a press from here on: whatever happens, the job is never
        # `failed` again (unknown at worst).
        if dry:
            seen["hook"] = "dry_no_press"
            return "dry_no_press"  # a dry run never presses Create
        seen["pressed"] = True
        code = _before_create(cid, home, sp, now)
        seen["hook"] = code
        if code != "ok":
            return code
        return press(path, expect)
    native.press_create = press_create
    def may_press():
        # Asked right before Create is counted: a walk can be long, and the page stops waiting
        # (CREATE_WAIT_MS) a while after the job's 300 s; an old job backs out, nothing pressed.
        return "stale" if create_job.is_stale(j, now()) else None
    out = maker.create(native, read, now, plan, dry, own_jid, may_press=may_press)
    if isinstance(out, dict):
        log.info("create %s: walk=%s stopped_at=%s backout=%s presses=%s left_open=%s",
                 cid, _create_code(out.get("walk")), out.get("stopped_at")
                 if isinstance(out.get("stopped_at"), int) else _create_code(out.get("stopped_at")),
                 _create_code(out.get("backout")), out.get("create_presses"),
                 out.get("left_open"))
    _keep_steps(home, cid, out)
    res = _map_create(cid, out, dry)
    if res["state"] == "dry" and vguard.snapshot(ops) == snap:
        try:
            vguard.prove_create(sp, version, cid)
        except Exception as e:  # noqa: BLE001  the dry result stands, nothing is proven
            log.error("create %s: proof not recorded: %s", cid, type(e).__name__)
    return res


def _before_create(cid, home, sp, now) -> str:
    """Right before the Create press: the fence slot counted, then the pressing marker created,
    never overwritten. "ok", or the code that stops the press."""
    try:
        code = fence.reserve(sp, now())
        if code != "ok":
            return code
        common.write_json_atomic(_marker_path(home, cid),
                                 {"create_id": cid, "at": common.now_iso()}, exclusive=True)
    except FileExistsError:
        log.error("create %s: a pressing marker already exists", cid)
        return "marker_exists"
    except Exception as e:  # noqa: BLE001  no marker, no press
        log.error("create %s: pre-press write failed: %s", cid, type(e).__name__)
        return "marker_failed"
    return "ok"


def _handle_create(path, cfg, ops, home, now, sleep, rng, maker):
    """A create job file, as _handle a send's: a bad file is `failed` `bad_job`; a result that
    exists, ignored; a marker with no result, `unknown` `restart_after_press`, never run. The
    result is created, never overwritten, then the marker removed, then the app that was in
    front put back."""
    rdir = common.results_dir(home)
    m = create_job.NAME.match(Path(path).name)
    seen = {}
    try:
        try:
            j = create_job.read_file(path, os.getuid())
        except create_job.JobError as e:
            cid = m.group(1) if m else None
            res = _create_result(cid, "failed", "bad_job")
            if not m:
                common.write_json_atomic(rdir / "last-rejected.json", res)
            elif not os.path.lexists(_marker_path(home, cid)):
                _write_result(_result_path(home, cid), res, cid)
            log.info("create job rejected: %s", e.code)
            return res
        cid = j["create_id"]
        target = _result_path(home, cid)
        if os.path.lexists(target):
            log.info("create %s: result exists, ignored", cid)
            return None
        if os.path.lexists(_marker_path(home, cid)):
            res = _create_unknown_after_restart(cid)
        else:
            try:
                res = _create(j, cfg, ops, home, now, sleep, rng, maker or RealMaker(home), seen)
            except Exception as e:  # noqa: BLE001  a result, never silence
                log.error("create %s: run failed: %s", cid, type(e).__name__)
                pressed = seen.get("pressed") is True or os.path.lexists(_marker_path(home, cid))
                res = _create_result(cid, "unknown" if pressed else "failed", "internal_error",
                                     pressed=1 if pressed else 0, left_open=pressed)
            if seen.get("hook") == "marker_exists":
                return res  # the marker and the result are the other run's
        if _write_result(target, res, cid):
            _unlink(_marker_path(home, cid))
        log.info("create %s: state=%s code=%s pressed=%s left_open=%s", cid, res["state"],
                 res["code"], res["pressed"], res["left_open"])
        return res
    finally:
        _unlink(path)
        if "front" in seen:
            restore = _restore_front(ops, seen["front"])
            log.info("create job: restore_front=%s", restore["code"])


def runner(executable: str | None = None) -> str:
    """"app" when running inside Lessons Sender.app (the identity holding the grants)."""
    exe = sys.executable if executable is None else executable
    return "app" if exe.endswith("/Contents/MacOS/lessons-sender") else "python"


def ax_trusted(native=axnative):
    try:
        return native.trusted()
    except Exception:  # noqa: BLE001
        return None


def should_restart(snap: dict, was_trusted, uptime: float) -> str | None:
    """A fixed reason to exit (launchd restarts the job after ThrottleInterval), or None."""
    if was_trusted is False and snap.get("ax_trusted") is True:
        return "ax_granted"
    if snap.get("db_found") and not snap.get("db_readable") and uptime >= BLIND_RESTART:
        return "db_unreadable"
    return None


def write_status(home=None, started=None, native=axnative, last=None,
                 snap=status.snapshot, census=None) -> dict:
    """status.json: counts and flags from status.snapshot, whether AX is trusted, how the agent
    runs, the last send by id, state, code and time only, and the last names census
    (status.take_census: shape labels and counts, or an error code), and the version guard
    (vguard.status: WhatsApp's version now, whether it is proven, the proven list), and the
    create guard (vguard.create_status: the same version, whether it is proven for creates)."""
    out = snap(home)
    out["agent_started"] = started
    out["runner"] = runner()
    out["ax_trusted"] = ax_trusted(native)
    out["last_send"] = None if not last else {
        k: last.get(k) for k in ("send_id", "state", "code", "finished")}
    out["names_census"] = census
    version = vguard.read(lambda: native.whatsapp_version())
    out["version_guard"] = vguard.status(common.state_path(home), version)
    out["create_guard"] = vguard.create_status(common.state_path(home), version)
    common.write_json_atomic(common.status_path(home), out)
    return out


class Heartbeat:
    """While a job runs (handle() blocks the loop for up to about 330 s), rewrite status.json
    every `every` seconds: the last full status with a fresh `updated` and `busy: true`. The
    board judges health by this heartbeat, so a long but healthy job does not make the sender
    look offline. Only a file write, no AX or DB call. The beat stops when the job ends, or
    after `limit` seconds so a stuck job still lets the status go stale. No base status (the
    last write failed), no beat."""

    def __init__(self, home, base, every=STATUS_EVERY, limit=BUSY_MAX, write=None):
        self.home, self.base, self.every, self.limit = home, base, every, limit
        self.write = write or common.write_json_atomic
        self.stop = threading.Event()
        self.thread = None

    def __enter__(self):
        if self.base is not None:
            self.thread = threading.Thread(target=self._run, name="status-beat", daemon=True)
            self.thread.start()
        return self

    def __exit__(self, *exc):
        self.stop.set()
        if self.thread is not None:
            self.thread.join()
        return False

    def _run(self):
        t0 = time.monotonic()
        while not self.stop.wait(self.every):
            if time.monotonic() - t0 > self.limit:
                return
            try:
                self.write(common.status_path(self.home), dict(self.base, updated=common.now_iso(), busy=True))
            except OSError as e:
                log.error("status beat failed: %s", type(e).__name__)


def take_census(census, home) -> dict:
    """Run the names census (status.take_census) and log its totals: counts and codes only."""
    try:
        out = census(home)
    except Exception as e:  # noqa: BLE001  the census never stops the agent
        out = {"at": common.now_iso(), "error": "internal_error"}
        log.error("names census failed: %s", type(e).__name__)
        return out
    try:
        if "error" in out:
            log.error("names census failed: %s", out["error"])
        else:
            log.info("names census: name_unknown %d, subjectless_groups %d",
                     sum(out["name_unknown"].values()), sum(out["subjectless_groups"].values()))
    except Exception as e:  # noqa: BLE001  nor does a census return without its buckets
        log.error("names census malformed: %s", type(e).__name__)
        return {"at": common.now_iso(), "error": "internal_error"}
    return out


def next_job(jobs_dir):
    """The oldest pending job of either kind (a send `job-` or a create `create-`), by
    modification time then name, or None."""
    found = []
    for p in job.pending(jobs_dir, limit=1) + create_job.pending(jobs_dir, limit=1):
        try:
            found.append((os.lstat(p).st_mtime_ns, p.name, p))
        except OSError:
            continue
    return min(found)[2] if found else None


def serve(cfg: dict, ops, home=None, native=axnative, snap=status.snapshot, now=time.time,
          sleep=time.sleep, rng=random.SystemRandom(), loops=None, was_trusted=None,
          beat_every=STATUS_EVERY, census=status.take_census, maker=None):
    """recover, then the loop: status every STATUS_EVERY seconds (and right after a job), one
    job per turn (sends and creates oldest first, next_job; `maker` runs creates, RealMaker
    when None), with the Heartbeat going while the job runs. last_send is a send's only. The names census runs at start
    and after each job; every status write carries the last one. Returns a restart reason, or
    None after `loops` turns (tests)."""
    recover(home)
    names = take_census(census, home)
    started, last, last_status, t0 = common.now_iso(), None, None, now()
    s = None
    if was_trusted is None:
        was_trusted = ax_trusted(native)
    turn = 0
    while loops is None or turn < loops:
        turn += 1
        t = now()
        if last_status is None or t - last_status >= STATUS_EVERY:
            try:
                s = write_status(home, started, native, last, snap, names)
                why = should_restart(s, was_trusted, t - t0)
                if why:
                    log.info("restarting: %s", why)
                    return why
                was_trusted = s.get("ax_trusted")
            except OSError as e:
                s = None
                log.error("status write failed: %s", type(e).__name__)
            last_status = t
        todo = next_job(common.jobs_dir(home))
        if todo is not None:
            try:
                with Heartbeat(home, s, every=beat_every):
                    res = handle(todo, cfg, ops, home, now, sleep, rng, maker=maker)
                if res and "send_id" in res:
                    last = res
            except Exception as e:  # noqa: BLE001  keep the agent alive; launchd restarts it anyway
                log.error("job failed: %s", type(e).__name__)
            names = take_census(census, home)
            try:
                s = write_status(home, started, native, last, snap, names)
            except OSError as e:
                s = None
                log.error("status write failed: %s", type(e).__name__)
        sleep(POLL_EVERY)
    return None


def main(home=None, loops=None, native=axnative, snap=status.snapshot) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    os.umask(0o077)
    try:
        for d in (common.app_support(home), common.jobs_dir(home), common.results_dir(home)):
            common.own_dir(d)
        cfg = common.load_config(common.config_path(home))
    except (OSError, ValueError, common.ConfigError) as e:
        log.error("sender cannot start: %s", type(e).__name__)
        return 2
    log.info("sender agent started (%s)", runner())
    if loops is None:
        try:
            if not native.trusted():
                native.ask_trust()  # macOS's own prompt; only shows while the session is on screen
        except Exception as e:  # noqa: BLE001
            log.error("trust prompt failed: %s", type(e).__name__)
    serve(cfg, sender.RealOps(home, own_jid=cfg.get("own_jid"), spare=cfg.get("spare") is True),
          home=home, native=native, snap=snap, loops=loops)
    return 0


if __name__ == "__main__":
    sys.exit(main())
