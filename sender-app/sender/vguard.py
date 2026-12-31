"""The version guard (D-2026-10-28-05, brief 2026-10-29). The sender drives WhatsApp through
accessibility, which carries no stability promise, so a real send runs only on a WhatsApp
version a dry run has passed on. Every send reads the version (CFBundleShortVersionString of the
WhatsApp running in this user) at its start and records it on its diag (agent._send). A real
send on a version with no passing dry run on record, or on an unreadable version, is refused
before any WhatsApp action; a dry run always runs, and one that ends at its dry stop with every
step ok records its version as proven, with the time and the send id. The record is the
`proven` list in the fence's state file (state.json), written under the fence's own lock.
Nothing is seeded: a version is proven only by a dry run on it.

make-groups: making a WhatsApp group walks other screens than a send, so it has its own list,
`create_proven` beside `proven` in the same file, written by prove_create (a clean create dry
run on that version) and read by is_create_proven. A version proven for sends is not proven for
creates, and the other way round.

Fix round I-1: the guard's reading is the version AND the running process (pid, start time)
(snapshot). Right before the press the sender reads both again (agent before_press) and a real
send refuses `version_changed` if either differs or the version is no longer proven; a dry run
proves its version only if its start, press and end readings all match. A bundle modified on
disk after the running process started reads as an unreadable version for that process.
"""
from __future__ import annotations

import json
import os
import plistlib
import re
import subprocess
import time
from pathlib import Path
from types import MappingProxyType

from . import common

VERSION = re.compile(r"[0-9]{1,6}(?:\.[0-9]{1,6}){0,3}")
KEEP = 20  # versions kept in the proven list, newest last
MAX_STATE_BYTES = 1 << 20  # a bigger state.json reads as unreadable (m-2)
# lstart in English, whatever the locale; read-only (repair fix round 3)
PS_ENV = MappingProxyType({"LC_ALL": "C", "PATH": "/usr/bin:/bin"})


def clean(v):
    """v when it is a version string, else None (unreadable)."""
    return v if isinstance(v, str) and VERSION.fullmatch(v) else None


def read(fn):
    """fn() through clean(). Any failure reads as None, never raises: an unreadable version
    refuses every real send and proves nothing."""
    try:
        return clean(fn())
    except Exception:  # noqa: BLE001
        return None


def _pid(pid) -> bool:
    return isinstance(pid, int) and not isinstance(pid, bool) and pid > 0


def process_start(pid, run=subprocess.run):
    """When the process `pid` started, unix seconds (whole: ps lstart), or None."""
    if not _pid(pid):
        return None
    r = run(["/bin/ps", "-o", "lstart=", "-p", str(pid)], capture_output=True, text=True,
            env=PS_ENV)
    if r.returncode != 0:
        return None
    try:
        return time.mktime(time.strptime(r.stdout.strip(), "%a %b %d %H:%M:%S %Y"))
    except ValueError:
        return None


def process(pid, run=subprocess.run):
    """{"pid", "start"} of the running process `pid`, or None when either is unknown."""
    start = process_start(pid, run)
    return None if start is None else {"pid": pid, "start": start}


def bundle_version(pid, run=subprocess.run):
    """CFBundleShortVersionString of the app the process `pid` runs from: its executable's path
    (ps), up to the enclosing .app, then Contents/Info.plist. None when there is no pid, when
    the start time is unknown, or when the bundle changed on disk at or after the process
    started (the .app's or Contents' modification time, Info.plist's modification or change
    time): the plist on disk may then not be the code that runs, so its version is unreadable
    for that process."""
    if not _pid(pid):
        return None
    r = run(["/bin/ps", "-o", "comm=", "-p", str(pid)], capture_output=True, text=True)
    exe = r.stdout.strip() if r.returncode == 0 else ""
    i = exe.find(".app/Contents/MacOS/")
    if i < 0:
        return None
    start = process_start(pid, run)
    if start is None:
        return None
    app = Path(exe[:i + 4])
    plist = app / "Contents" / "Info.plist"
    st = os.stat(plist)
    if max(st.st_mtime, st.st_ctime, os.stat(app).st_mtime,
           os.stat(app / "Contents").st_mtime) >= start:
        return None
    with open(plist, "rb") as fh:
        return clean(plistlib.load(fh).get("CFBundleShortVersionString"))


def _proc(fn):
    """fn() when it is {"pid": int > 0, "start": number}, else None; never raises."""
    try:
        p = fn()
    except Exception:  # noqa: BLE001
        return None
    if not (isinstance(p, dict) and _pid(p.get("pid")) and isinstance(p.get("start"), (int, float))
            and not isinstance(p.get("start"), bool)):
        return None
    return {"pid": p["pid"], "start": float(p["start"])}


def snapshot(ops) -> dict:
    """WhatsApp as the guard sees it now: {"version", "proc"}. The process is read before and
    after the version; if it is unknown or changed during the read, the version reads None
    (unreadable), so a reading's version always belongs to its process. Never raises."""
    before = _proc(ops.wa_process)
    version = read(ops.wa_version)
    after = _proc(ops.wa_process)
    if before is None or before != after:
        return {"version": None, "proc": None}
    return {"version": version, "proc": before}


def _raw(path):
    """state.json parsed. Over MAX_STATE_BYTES or nested too deep for the parser reads as
    ValueError (unreadable), never RecursionError: the status loop calls this (m-2)."""
    with open(path, "rb") as fh:
        data = fh.read(MAX_STATE_BYTES + 1)
    if len(data) > MAX_STATE_BYTES:
        raise ValueError("state file too large")
    try:
        return json.loads(data)
    except RecursionError:
        raise ValueError("state file nested too deep") from None


def _entry(e, id_key="send_id") -> bool:
    return (isinstance(e, dict) and clean(e.get("version")) is not None
            and isinstance(e.get("at"), str) and isinstance(e.get(id_key), str))


def _load(path, key, id_key) -> list:
    try:
        raw = _raw(path)
    except (OSError, ValueError):
        return []
    got = raw.get(key) if isinstance(raw, dict) else None
    return [e for e in got if _entry(e, id_key)] if isinstance(got, list) else []


def load(path) -> list:
    """The proven list, [{"version", "at", "send_id"}], entries of another shape dropped. A
    missing or unreadable state file reads as empty: nothing proven, real sends stay refused
    (and the fence refuses every send on an unreadable file anyway)."""
    return _load(path, "proven", "send_id")


def load_create(path) -> list:
    """The create-proven list, [{"version", "at", "create_id"}], as load."""
    return _load(path, "create_proven", "create_id")


def is_proven(path, version) -> bool:
    return version is not None and any(e["version"] == version for e in load(path))


def is_create_proven(path, version) -> bool:
    """True only when a create dry run passed on `version` (create_proven). The send list
    (proven) does not count."""
    return clean(version) is not None and any(e["version"] == version
                                              for e in load_create(path))


def _record(path, version, key, id_key, run_id, at) -> bool:
    if clean(version) is None:
        return False
    with common.exclusive(Path(path).with_name("state.lock")):
        try:
            raw = _raw(path)
        except FileNotFoundError:
            raw = {"sends": []}
        except (OSError, ValueError):
            return False
        if not isinstance(raw, dict):
            return False
        keep = [e for e in _load(path, key, id_key) if e["version"] != version]
        raw[key] = (keep + [{"version": version, "at": at, id_key: run_id}])[-KEEP:]
        common.write_json_atomic(Path(path), raw)
        return True


def prove(path, version, send_id, at) -> bool:
    """Record `version` as proven by dry run `send_id` at `at`, under the fence's lock, the send
    count kept as it is; a version already listed moves to the end with its new time. An
    unreadable or malformed state file is left alone (False): the fence refuses every send on
    it, and an overwrite would reset its count."""
    return _record(path, version, "proven", "send_id", send_id, at)


def prove_create(path, version, create_id="", at=None) -> bool:
    """Record `version` as proven for creates (create_proven) by the clean create dry run
    `create_id` at `at` (now when None); the same file, lock and rules as prove. The send list
    is left as it is."""
    return _record(path, version, "create_proven", "create_id", str(create_id),
                   at if isinstance(at, str) else common.now_iso())


def create_status(path, version) -> dict:
    """The create guard's block: the version now and whether it is create-proven."""
    return {"version": version, "proven": is_create_proven(path, version)}


def status(path, version) -> dict:
    """status.json's block: the version now, whether it is proven, and the proven list,
    versions and times only (no send ids)."""
    return {"version": version, "proven": is_proven(path, version),
            "proven_list": [{"version": e["version"], "at": e["at"]} for e in load(path)]}
