"""Create jobs from the board: `jobs/create-<id>.json`, the sender's input for making a WhatsApp
group (make-groups Task 1). Their contents are untrusted.

A create job is exactly {create_id, name, members, created_at} plus an optional strict boolean
`dry` (walk to the name step, read it back, back out, never press Create). `members` are 1 to 9
distinct phone numbers `+<digits>`; the account's own number is refused later, by the prechecks
(group_create.prechecks), which know `own_jid`. The name is 1 to 100 characters, trimmed, one
line. Same file rules as send jobs (job.read_bytes)."""
from __future__ import annotations

import json
import re
from datetime import datetime
from pathlib import Path

from .job import JobError, read_bytes
from .job import pending as _pending

NAME = re.compile(r"^create-(g[A-Za-z0-9_-]{1,39})\.json$")
ID = re.compile(r"^g[A-Za-z0-9_-]{1,39}$")
KEYS = {"create_id", "name", "members", "created_at"}
OPTIONAL = {"dry"}
MEMBER = re.compile(r"^\+[1-9]\d{7,14}$")
MIN_MEMBERS, MAX_MEMBERS, NAME_MAX = 1, 9, 100
MAX_AGE = 300
MAX_BYTES = 8 * 1024

__all__ = ["JobError", "parse", "read_file", "pending", "created_ts", "is_stale"]


def parse(data: bytes, file_id: str) -> dict:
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
    cid = obj["create_id"]
    if not isinstance(cid, str) or not ID.match(cid) or cid != file_id:
        raise JobError("bad_id")
    name = obj["name"]
    if not isinstance(name, str) or not 1 <= len(name) <= NAME_MAX or name != name.strip() \
            or any(c in name for c in "\r\n\x00\u2028\u2029"):
        raise JobError("bad_name")
    members = obj["members"]
    if not isinstance(members, list) or not MIN_MEMBERS <= len(members) <= MAX_MEMBERS \
            or not all(isinstance(m, str) and MEMBER.match(m) for m in members) \
            or len(set(members)) != len(members):
        raise JobError("bad_members")
    created = obj["created_at"]
    try:
        if not isinstance(created, str) or len(created) > 40 or \
                datetime.fromisoformat(re.sub(r"Z$", "+00:00", created)).tzinfo is None:
            raise ValueError
    except ValueError:
        raise JobError("bad_created_at")
    dry = obj.get("dry", False)
    if not isinstance(dry, bool):
        raise JobError("bad_dry")
    return {"create_id": cid, "name": name, "members": list(members), "created_at": created,
            "dry": dry}


def created_ts(j: dict) -> float:
    return datetime.fromisoformat(re.sub(r"Z$", "+00:00", j["created_at"])).timestamp()


def is_stale(j: dict, now: float) -> bool:
    """Older than MAX_AGE, or dated in the future."""
    age = now - created_ts(j)
    return age > MAX_AGE or age < 0


def read_file(path: Path, owner_uid: int) -> dict:
    m = NAME.match(Path(path).name)
    if not m:
        raise JobError("bad_name")
    return parse(read_bytes(path, owner_uid, MAX_BYTES), m.group(1))


def pending(jobs_dir: Path, limit: int = 50) -> list:
    return _pending(jobs_dir, limit=limit, prefix="create-")
