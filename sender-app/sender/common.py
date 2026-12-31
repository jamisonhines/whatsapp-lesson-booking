"""Paths, config and small file helpers for the sender (promoted from the probe's common.py).

The sender runs in the instructor's macOS user, the same user as the board. Nothing it writes (results,
status, logs) may hold message text, names or numbers: only counts, timestamps, booleans, ids
and fixed step codes.
"""
from __future__ import annotations

import contextlib
import fcntl
import json
import os
import re
import stat
import tempfile
from datetime import date, datetime
from pathlib import Path

LABEL = "ge.jamisonhines.lessons-sender"
WA_CONTAINER_REL = "Library/Group Containers/group.net.whatsapp.WhatsApp.shared"
DB_NAME = "ChatStorage.sqlite"
APP_NAME = "WhatsApp"
APPLE_EPOCH = 978307200  # seconds between 1970-01-01 and 2001-01-01



def local_day(t: float) -> date:
    """The day of unix time `t` in this Mac's own time zone: the day the sender's day cap counts.

    The board counts its cap in settings.md's time_zone, the sender in the Mac's zone; the two
    match when the Mac is set to the instructor's zone."""
    return datetime.fromtimestamp(t).date()


# A 1:1 chat JID: country code first, 8 to 15 digits.
JID = re.compile(r"^([1-9][0-9]{7,14})@s\.whatsapp\.net$")
# A 1:1 chat under WhatsApp's account id (most client chats, D-2026-10-23-14). Its digits are
# not a phone number: never dialled, never put in a chat URL.
LID_JID = re.compile(r"^[1-9][0-9]{7,19}@lid$")
# A group chat (D-2026-10-23-18): a newer group's id (15 to 25 digits), or an older one's, the
# creator's number, a dash and the creation time. Sent to only while the config's `groups` is on.
GROUP_JID = re.compile(r"^(?:[1-9][0-9]{14,24}|[1-9][0-9]{7,14}-[1-9][0-9]{8,10})@g\.us$")


def one_to_one(jid) -> bool:
    """A phone or @lid JID and nothing else (fullmatch: "$" alone lets a trailing newline by)."""
    return isinstance(jid, str) and bool(JID.fullmatch(jid) or LID_JID.fullmatch(jid))


def is_group(jid) -> bool:
    """A group JID and nothing else (fullmatch, as one_to_one)."""
    return isinstance(jid, str) and bool(GROUP_JID.fullmatch(jid))


class ConfigError(Exception):
    pass


def app_support(home: Path | None = None) -> Path:
    return (home or Path.home()) / "Library/Application Support/lessons-sender"


def jobs_dir(home: Path | None = None) -> Path:
    return app_support(home) / "jobs"


def results_dir(home: Path | None = None) -> Path:
    return app_support(home) / "results"


def config_path(home: Path | None = None) -> Path:
    return app_support(home) / "config.json"


def state_path(home: Path | None = None) -> Path:
    return app_support(home) / "state.json"


def agent_lock_path(home: Path | None = None) -> Path:
    return app_support(home) / "agent.lock"


def status_path(home: Path | None = None) -> Path:
    return app_support(home) / "status.json"


def wa_db_path(home: Path | None = None) -> Path:
    return (home or Path.home()) / WA_CONTAINER_REL / DB_NAME


def validate_config(raw) -> dict:
    """allow_jids: null (no allowlist) or a list of 1:1 JIDs (phone or @lid) and group JIDs;
    only those may be sent to. An empty list allows nothing. The rehearsal sets it to the
    message-yourself chat. groups (optional, a strict boolean, absent is off): group jobs are
    taken only while it is true, and only for a group JID allow_jids lists (agent._send), or,
    with allow_jids null, one that allow_groups allows (D-2026-11-09-06). allow_groups
    (optional, null or absent: no group; a list of group JIDs; or exactly the string "all"; an
    empty list allows no group) lets named groups through while one-to-one chats stay open under
    a null allow_jids. It needs groups true and allow_jids null, else it is a config error.
    own_jid (optional, null or a phone JID): the WhatsApp account's own number. Its chat is
    never opened by the chat URL, which opens Settings for it (status.recipient_header).
    create (optional, a strict boolean, absent is off): create jobs (making a WhatsApp group) are
    taken only while it is true (install.py allow-create).
    spare (optional, a strict boolean, absent is off): this Mac is a spare one, used only for
    remote tasks (the Air), so a send's open step may quit and reopen WhatsApp there
    (sender._relaunch); set only by install.py --spare. Never on a Mac someone works on."""
    if not isinstance(raw, dict):
        raise ConfigError("config is not an object")
    if "allow_jids" not in raw or set(raw) - {"allow_jids", "groups", "own_jid", "allow_groups",
                                              "create", "spare"}:
        raise ConfigError("config keys must be allow_jids and, optionally, groups, own_jid,"
                          " allow_groups, create and spare")
    out = {}
    if "spare" in raw:
        if not isinstance(raw["spare"], bool):
            raise ConfigError("spare must be true or false")
        out["spare"] = raw["spare"]
    if "create" in raw:
        if not isinstance(raw["create"], bool):
            raise ConfigError("create must be true or false")
        out["create"] = raw["create"]
    if "groups" in raw:
        if not isinstance(raw["groups"], bool):
            raise ConfigError("groups must be true or false")
        out["groups"] = raw["groups"]
    if "own_jid" in raw:
        own = raw["own_jid"]
        if own is not None and not (isinstance(own, str) and JID.fullmatch(own)):
            raise ConfigError("own_jid must be null or the account's own <digits>@s.whatsapp.net")
        out["own_jid"] = own
    if "allow_groups" in raw:
        ag = raw["allow_groups"]
        if not (ag is None or ag == "all" or isinstance(ag, list) and all(is_group(j) for j in ag)):
            raise ConfigError('allow_groups must be null, "all" or a list of <id>@g.us')
        if ag is not None and (raw.get("groups") is not True or raw["allow_jids"] is not None):
            raise ConfigError("allow_groups needs groups true and allow_jids null")
        out["allow_groups"] = list(ag) if isinstance(ag, list) else ag
    allow = raw["allow_jids"]
    if allow is None:
        return {"allow_jids": None, **out}
    if not isinstance(allow, list) or not all(one_to_one(j) or is_group(j) for j in allow):
        raise ConfigError("allow_jids must be null or a list of <digits>@s.whatsapp.net, <id>@lid"
                          " or <id>@g.us")
    return {"allow_jids": list(allow), **out}


def load_config(path: Path | None = None) -> dict:
    p = path or config_path()
    with open(p, encoding="utf-8") as fh:
        return validate_config(json.load(fh))


def own_dir(path: Path) -> Path:
    """Create a 0700 folder we own. An existing one must be ours, a plain folder, not a link."""
    path = Path(path)
    try:
        path.mkdir(mode=0o700, parents=True)
    except FileExistsError:
        pass
    st = os.lstat(path)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        raise ConfigError("not a plain folder")
    if st.st_uid != os.getuid():
        raise ConfigError("folder belongs to another user")
    os.chmod(path, 0o700)
    return path


@contextlib.contextmanager
def exclusive(path: Path):
    """Hold an exclusive flock on `path` (created 0600, never through a link) for the block.
    Other processes asking for the same lock wait; the kernel drops it if we die."""
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def dumps_compact(data) -> str:
    """JSON with sorted keys and no whitespace: the form a send result is written in, so its
    size can be known before it is written (sender.measure.fit)."""
    return json.dumps(data, separators=(",", ":"), sort_keys=True)


def write_json_atomic(path: Path, data, mode: int = 0o600, exclusive: bool = False,
                      compact: bool = False) -> None:
    """Write to a temp file in the same folder, fsync, then rename, so a reader never sees half
    a file and a crash right after leaves either the old file or the new one. exclusive: the
    file must not exist yet (anything at the name, a dangling link too, raises
    FileExistsError): the temp file is hard linked into place instead of renamed over it.
    compact: no indent and no spaces after separators (dumps_compact), for a file whose size
    a reader caps (a send result, read by the board up to 64 KB)."""
    path = Path(path)
    fd, tmp = tempfile.mkstemp(prefix=".tmp-", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            if compact:
                fh.write(dumps_compact(data))
            else:
                json.dump(data, fh, indent=2, sort_keys=True)
            fh.write("\n")
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp, mode)
        if exclusive:
            os.link(tmp, path)
            os.unlink(tmp)
        else:
            os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise
    try:
        dfd = os.open(str(path.parent), os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(dfd)
    except OSError:
        pass
    finally:
        os.close(dfd)


def now_iso(now: datetime | None = None) -> str:
    return (now or datetime.now()).astimezone().isoformat(timespec="seconds")
