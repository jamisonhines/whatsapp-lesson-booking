"""Job files from the board: the sender's only input. Their contents are untrusted.

Promoted from the probe's request.py: the file-opening rules are kept, the schema is new.
A job is exactly {send_id, chat_jid, text, created_at}, plus the optional
`dry` (a strict boolean), `reply` (the message replied to), `new_chat` (true), `probe`
("reply" or "search", dry runs only), `test` (the test switches, dry runs only) and `trial` (true,
dry runs only). It cannot name the header, the digits
or anything else about the recipient: the sender derives those from WhatsApp's own DB for the
job's JID (status.lookup_chat). Error codes are fixed strings, safe to write to a result.

Size cap: the board allows 4000 characters, and json.dumps escapes each non-ASCII character
to 6 bytes (12 for an emoji), so 4000 emoji are about 48 KB. The plan's 8 KB would refuse a
long Georgian reply, hence 64 KB.
"""
from __future__ import annotations

import json
import os
import re
import stat
from datetime import datetime
from pathlib import Path

from . import ax, common

MAX_AGE = 300  # seconds: an older job, or one dated in the future, is refused `stale`
MAX_BYTES = 64 * 1024
MAX_TEXT = 4000
NAME = re.compile(r"^job-([A-Za-z0-9_-]{1,40})\.json$")
ID = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
KEYS = {"send_id", "chat_jid", "text", "created_at"}
# trial: true only, with dry: a repair's test run, which never proves a version (agent._send)
OPTIONAL = {"dry", "reply", "new_chat", "probe", "test", "trial"}  # dry: a strict boolean, default false (every step up to the press)
PROBES = ("reply", "search")
TEST_SWITCHES = {"no_search", "no_scroll", "close_window", "hard_recovery"}  # send-contract.ts
MAX_REPLY_TEXT = 200
OTHER_CHAT = re.compile(r"@(g\.us|broadcast|newsletter)$")


class JobError(Exception):
    """`code` is a fixed string, safe to write to the results file."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def parse(data: bytes, file_id: str, groups=False) -> dict:
    """The job, or JobError. A group JID is a job only while `groups` is exactly True (the
    sender config's switch); else it is refused not_one_to_one, as before groups had Send."""
    if len(data) > MAX_BYTES:
        raise JobError("too_large")
    try:
        obj = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise JobError("bad_json")
    if not isinstance(obj, dict):
        raise JobError("not_object")
    if set(obj) - KEYS - OPTIONAL:
        raise JobError("unknown_keys")
    if KEYS - set(obj):
        raise JobError("missing_keys")
    sid = obj.get("send_id")
    if not isinstance(sid, str) or not ID.match(sid) or sid != file_id:
        raise JobError("bad_id")
    jid = obj.get("chat_jid")
    if not (groups is True and common.is_group(jid)):
        if isinstance(jid, str) and OTHER_CHAT.search(jid):
            raise JobError("not_one_to_one")
        if not common.one_to_one(jid):
            raise JobError("bad_jid")
    text = obj.get("text")
    if not isinstance(text, str) or "\x00" in text:
        raise JobError("bad_text")
    if len(text) > MAX_TEXT:
        raise JobError("text_too_long")
    if not ax._visible(text):
        raise JobError("text_blank")
    created = obj.get("created_at")
    try:
        if not isinstance(created, str) or len(created) > 40 or \
                datetime.fromisoformat(re.sub(r"Z$", "+00:00", created)).tzinfo is None:
            raise ValueError
    except ValueError:
        raise JobError("bad_created_at")
    dry = obj.get("dry", False)
    if not isinstance(dry, bool):
        raise JobError("bad_dry")
    out = {"send_id": sid, "chat_jid": jid, "text": text, "created_at": created, "dry": dry}
    if "reply" in obj:
        out["reply"] = _reply(obj["reply"])
    if "new_chat" in obj:
        if obj["new_chat"] is not True or not isinstance(jid, str) or not jid.endswith("@s.whatsapp.net"):
            raise JobError("bad_new_chat")
        out["new_chat"] = True
    if "probe" in obj:
        if not isinstance(obj["probe"], str) or obj["probe"] not in PROBES or dry is not True:
            raise JobError("bad_probe")
        out["probe"] = obj["probe"]
    switches = obj.get("test", {})
    if "test" in obj and (dry is not True or not isinstance(switches, dict) or set(switches) - TEST_SWITCHES
                          or any(v is not True for v in switches.values())):
        raise JobError("bad_test")
    out["test"] = frozenset(switches)  # always set, so later code can ask `"no_search" in job["test"]`
    if "trial" in obj and (obj["trial"] is not True or dry is not True):
        raise JobError("bad_trial")
    out["trial"] = "trial" in obj  # always set
    return out


def _iso_with_zone(v) -> bool:
    try:
        return isinstance(v, str) and len(v) <= 40 and \
            datetime.fromisoformat(re.sub(r"Z$", "+00:00", v)).tzinfo is not None
    except ValueError:
        return False


def _reply(r) -> dict:
    """The tagged message: {from_me, at, text}, nothing else."""
    if not isinstance(r, dict) or set(r) != {"from_me", "at", "text"}:
        raise JobError("bad_reply")
    t = r["text"]
    if not isinstance(r["from_me"], bool) or not _iso_with_zone(r["at"]) or not isinstance(t, str) \
            or not 1 <= len(t) <= MAX_REPLY_TEXT or "\x00" in t:
        raise JobError("bad_reply")
    return {"from_me": r["from_me"], "at": r["at"], "text": t}


def created_ts(j: dict) -> float:
    """The job's created_at (validated by parse: ISO with a zone) as unix seconds."""
    return datetime.fromisoformat(re.sub(r"Z$", "+00:00", j["created_at"])).timestamp()


def is_stale(j: dict, now: float) -> bool:
    """Older than MAX_AGE, or dated in the future (the board and the sender share one clock)."""
    age = now - created_ts(j)
    return age > MAX_AGE or age < 0


def read_file(path: Path, owner_uid: int, groups=False) -> dict:
    """Open without following links, then check the open file itself, so a swap between the
    check and the read cannot point us at something else."""
    m = NAME.match(Path(path).name)
    if not m:
        raise JobError("bad_name")
    return parse(read_bytes(path, owner_uid, MAX_BYTES), m.group(1), groups=groups)


def read_bytes(path: Path, owner_uid: int, max_bytes: int) -> bytes:
    """The file's bytes under the job file rules (no link, regular, one link, owner, size cap),
    or JobError. Shared by send jobs and create jobs."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError:
        raise JobError("open_failed")
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise JobError("not_regular")
        if st.st_nlink != 1:
            raise JobError("linked")
        if st.st_uid != owner_uid:
            raise JobError("wrong_owner")
        if st.st_size > max_bytes:
            raise JobError("too_large")
        data = os.read(fd, max_bytes + 1)
    finally:
        os.close(fd)
    if len(data) > max_bytes:
        raise JobError("too_large")
    return data


def pending(jobs_dir: Path, limit: int = 50, prefix: str = "job-") -> list:
    """Job-looking entries, oldest first (modification time, then name). Anything else in the
    folder is ignored. `prefix` picks the kind: "job-" sends, "create-" group creates."""
    try:
        names = [n for n in os.listdir(jobs_dir) if n.startswith(prefix)]
    except OSError:
        return []
    found = []
    for n in names:
        try:
            found.append((os.lstat(Path(jobs_dir) / n).st_mtime_ns, n))
        except OSError:
            continue
    return [Path(jobs_dir) / n for _, n in sorted(found)[:limit]]
