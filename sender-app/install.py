"""Installs Lessons Sender on this Mac, in this user. Run from a copy of sender-app/ this user owns:

    /usr/bin/python3 -I -B install.py --allow <jid> [--allow <jid> ...]
    /usr/bin/python3 -I -B install.py allow-all          (any chat; only on the instructor's OK)
    /usr/bin/python3 -I -B install.py allow <jid> [...]  (back to a list)
    /usr/bin/python3 -I -B install.py allow-groups       (any group; needs allow-all first; only on the instructor's OK)
    /usr/bin/python3 -I -B install.py no-groups          (groups off again)
    /usr/bin/python3 -I -B install.py --allow <jid> --spare     (this Mac is a spare one: the Air)
    /usr/bin/python3 -I -B install.py --allow <jid> --no-spare  (not spare again)

The sender half of the earlier whatsapp-board installer (efb0885), cut down:
- builds "Lessons Sender.app" here and copies it into ~/Applications, unless the same build is
  already there (same code hash), so the macOS grants survive a re-install. A new build
  replaces it and macOS drops its grants: the report says so;
- copies the code into ~/Library/Application Support/lessons-sender/code (owner-only; the
  previous version kept once as code.prev);
- writes config.json once (never overwritten by an install; `allow` and `allow-all` change it;
  --spare sets `spare: true` in it, --no-spare removes the key, a plain install keeps it as it
  is: on a spare Mac the sender may quit and reopen WhatsApp, never on a Mac someone uses);
- writes the LaunchAgent and loads, reloads or restarts only what changed.
Nothing needs admin rights.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import plistlib
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

SRC_ROOT = Path(__file__).resolve().parent
if str(SRC_ROOT) not in sys.path:
    sys.path.insert(0, str(SRC_ROOT))

from launcher import appbuild  # noqa: E402

SUPPORT_REL = "Library/Application Support/lessons-sender"
LABEL = "ge.jamisonhines.lessons-sender"
# What the code folder holds: (path in sender-app, name in the code folder). The sender imports
# the name rules in board/reader.py, so it carries board/ too.
CODE = [("launcher/run_sender.py", "run_sender.py"), ("sender", "sender"), ("board", "board")]
LAUNCHCTL_TIMEOUT = 60


class InstallError(Exception):
    pass


def _check_dir(path: Path, uid: int, create: bool = True, private: bool = False) -> Path:
    """A plain folder (not a link) owned by uid and not writable by group or others. Created
    when missing (0700). private: also tightened to 0700."""
    path = Path(path)
    if create:
        try:
            path.mkdir(mode=0o700)
        except FileExistsError:
            pass
    st = os.lstat(path)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        raise InstallError(f"{path} is not a plain folder")
    if st.st_uid != uid:
        raise InstallError(f"{path} belongs to another user")
    if private:
        os.chmod(path, 0o700)
    elif st.st_mode & (stat.S_IWGRP | stat.S_IWOTH):
        raise InstallError(f"{path} is writable by others")
    return path


def _chain(home: Path, rel: str, uid: int, private_from: int) -> Path:
    p = Path(home)
    _check_dir(p, uid, create=False)
    for i, part in enumerate(Path(rel).parts):
        p = _check_dir(p / part, uid, private=i >= private_from)
    return p


def _copy_entries(src: Path, dest: Path) -> None:
    dest.mkdir(mode=0o700)
    for a, b in CODE:
        s, d = src / a, dest / b
        if s.is_symlink():
            raise InstallError(f"{a} in the source is a link")
        if s.is_dir():
            shutil.copytree(s, d, symlinks=True, ignore=shutil.ignore_patterns("__pycache__"))
        else:
            shutil.copyfile(s, d)
    for p in [dest, *dest.rglob("*")]:
        if p.is_symlink():
            raise InstallError(f"{p.relative_to(dest)} in the source is a link")
        os.chmod(p, 0o700 if p.is_dir() else 0o600)


def tree_digest(path: Path) -> str:
    h = hashlib.sha256()
    for p in sorted(Path(path).rglob("*")):
        h.update(b"D " if p.is_dir() else b"F ")
        h.update(p.relative_to(path).as_posix().encode() + b"\0")
        if not p.is_dir():
            h.update(hashlib.sha256(p.read_bytes()).digest())
    return h.hexdigest()


def install_code(src: Path, home: Path, uid: int) -> str:
    """'installed', 'updated' or 'unchanged'."""
    sup = _chain(home, SUPPORT_REL, uid, private_from=2)
    code, new, prev = sup / "code", sup / "code.new", sup / "code.prev"
    for p in (code, new, prev):
        if os.path.lexists(p):
            _check_dir(p, uid, create=False, private=True)
    if new.exists():
        shutil.rmtree(new)
    _copy_entries(src, new)
    if code.exists() and tree_digest(code) == tree_digest(new):
        shutil.rmtree(new)
        return "unchanged"
    had = code.exists()
    if had:
        if prev.exists():
            shutil.rmtree(prev)
        os.rename(code, prev)
    os.rename(new, code)
    return "updated" if had else "installed"


def install_app(home: Path, uid: int) -> str:
    """'kept' (the same build is there: grants stay), 'replaced' (grants dropped) or 'installed'."""
    apps = _check_dir(Path(home) / "Applications", uid)
    dest = apps / appbuild.app_name("sender")
    with tempfile.TemporaryDirectory() as tmp:
        built = appbuild.build("sender", Path(tmp), uid)
        if os.path.lexists(dest):
            _check_dir(dest, uid, create=False)
            if appbuild.verify(dest, "sender") and appbuild.signature(dest)["cdhash"] == built["cdhash"]:
                return "kept"
            shutil.rmtree(dest)
            state = "replaced"
        else:
            state = "installed"
        subprocess.run(["/usr/bin/ditto", built["app"], str(dest)], check=True)
    if not appbuild.verify(dest, "sender"):
        raise InstallError(f"the copied {appbuild.app_name('sender')} failed its signature check")
    return state


def sender_config(allow_jids) -> dict:
    from sender.common import ConfigError, validate_config
    try:
        return validate_config({"allow_jids": None if allow_jids is None else list(allow_jids)})
    except ConfigError as e:
        raise InstallError(f"sender config: {e}")


def _write_json(path: Path, data: dict, exclusive: bool) -> str:
    body = (json.dumps(data, indent=2) + "\n").encode()
    if exclusive:
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        except FileExistsError:
            st = os.lstat(path)
            if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
                raise InstallError(f"{path.name} is not a plain file: {path}")
            return "kept"
        with os.fdopen(fd, "wb") as fh:
            fh.write(body)
        return "written"
    tmp = path.with_name(path.name + ".tmp")
    if os.path.lexists(tmp):
        os.unlink(tmp)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "wb") as fh:
        fh.write(body)
    os.replace(tmp, path)
    return "changed"


def plist(home: Path) -> dict:
    home = Path(home)
    a = appbuild.APPS["sender"]
    exe = home / "Applications" / appbuild.app_name("sender") / "Contents/MacOS" / a["exe"]
    log = str(home / "Library/Logs" / f"{a['exe']}.log")
    return {
        "Label": LABEL,
        # The app binary itself: TCC sees one identity (launcher/main.c).
        "ProgramArguments": [str(exe)],
        "AssociatedBundleIdentifiers": [a["bundle_id"]],
        "WorkingDirectory": str(home / SUPPORT_REL),
        "RunAtLoad": True,
        "KeepAlive": True,
        "ThrottleInterval": 10,
        "LimitLoadToSessionType": "Aqua",  # the logged-in session, where WhatsApp lives
        "ProcessType": "Interactive",
        "StandardOutPath": log,
        "StandardErrorPath": log,
    }


def write_plist(path: Path, data: dict) -> str:
    body = plistlib.dumps(data)
    old = None
    if os.path.lexists(path):
        st = os.lstat(path)
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
            raise InstallError(f"{path} is not a plain file")
        old = path.read_bytes()
    if old == body:
        return "unchanged"
    tmp = path.with_name(path.name + ".tmp")
    if os.path.lexists(tmp):
        os.unlink(tmp)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, "wb") as fh:
        fh.write(body)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)
    return "written" if old is None else "changed"


def run_launchctl(args, exe: str = "/bin/launchctl", timeout: float = LAUNCHCTL_TIMEOUT) -> int:
    try:
        return subprocess.run([exe, *args], capture_output=True, timeout=timeout).returncode
    except subprocess.TimeoutExpired:
        return 124


def _existing_config(path: Path, spare):
    """The config.json already there, read and validated with the spare change made (spare
    True: the key set, False: removed, None: as it is), before anything is installed: a bad
    one refuses the install with nothing written. (there, to_write): there False when there
    is none; to_write the validated config when the spare change alters it, else None."""
    from sender.common import ConfigError, validate_config
    if not os.path.lexists(path):
        return False, None
    st = os.lstat(path)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        raise InstallError(f"{path.name} is not a plain file: {path}")
    try:
        cur = json.loads(path.read_text())
    except (OSError, ValueError) as e:
        raise InstallError(f"can't read config.json: {e}")
    if not isinstance(cur, dict):
        raise InstallError("config.json is not an object")
    new = cur if spare is None else {**cur, "spare": True} if spare else \
        {k: v for k, v in cur.items() if k != "spare"}
    try:
        cfg = validate_config(new)
    except ConfigError as e:
        raise InstallError(f"sender config: {e}")
    return True, (None if new == cur else cfg)


def install(src: Path, home: Path, *, allow_jids, uid: int | None = None, launchctl=run_launchctl,
            spare=None) -> dict:
    """spare: True (--spare) sets config.json's spare key, False (--no-spare) removes it, None
    keeps the config as it is."""
    uid = os.getuid() if uid is None else uid
    cfg = sender_config(allow_jids)  # first: a bad JID writes nothing
    if spare is True:
        cfg["spare"] = True
    conf = Path(home) / SUPPORT_REL / "config.json"
    there, change = _existing_config(conf, spare)  # a bad one refuses before any install
    rep = {"app": None, "code": None, "config": None, "plist": None, "launchctl": [], "failed": []}
    rep["app"] = install_app(home, uid)
    rep["code"] = install_code(Path(src), Path(home), uid)
    sup = Path(home) / SUPPORT_REL
    for sub in ("jobs", "results"):
        _check_dir(sup / sub, uid, private=True)
    if not there:
        rep["config"] = _write_json(sup / "config.json", cfg, exclusive=True)
    elif change is None:
        rep["config"] = "kept"
    else:
        rep["config"] = _write_json(sup / "config.json", change, exclusive=False)
    _check_dir(Path(home) / "Library/Logs", uid)
    agents = _check_dir(Path(home) / "Library/LaunchAgents", uid)
    path = agents / f"{LABEL}.plist"
    rep["plist"] = write_plist(path, plist(home))
    domain = f"gui/{uid}"

    def do(*args):
        rep["launchctl"].append(" ".join(args))
        if launchctl(list(args)) != 0:
            rep["failed"].append(" ".join(args[:1]))

    loaded = launchctl(["print", f"{domain}/{LABEL}"]) == 0
    if not loaded:
        do("bootstrap", domain, str(path))
    elif rep["plist"] != "unchanged" or rep["app"] != "kept":
        do("bootout", f"{domain}/{LABEL}")
        do("bootstrap", domain, str(path))
    elif rep["code"] != "unchanged" or rep["config"] == "changed":
        do("kickstart", "-k", f"{domain}/{LABEL}")
    return rep


def set_allow(home: Path, allow_jids, *, uid: int | None = None, launchctl=run_launchctl) -> str:
    """Rewrites config.json's allow_jids (None: any chat) and restarts the sender to read it."""
    uid = os.getuid() if uid is None else uid
    cfg = sender_config(allow_jids)
    sup = _chain(home, SUPPORT_REL, uid, private_from=2)
    try:
        cur = json.loads((sup / "config.json").read_text())
    except (OSError, ValueError):
        cur = {}
    for key in ("create", "spare"):  # separate switches: allow/allow-all keep them
        if isinstance(cur, dict) and cur.get(key) is True:
            cfg = {**cfg, key: True}
    _write_json(sup / "config.json", cfg, exclusive=False)
    launchctl(["kickstart", "-k", f"gui/{uid}/{LABEL}"])
    return "changed"


def set_groups(home: Path, on: bool, *, uid: int | None = None, launchctl=run_launchctl) -> str:
    """allow-groups: groups true and allow_groups "all" (only while allow_jids is null); no-groups
    removes both keys. Other keys stay. Restarts the sender to read it."""
    uid = os.getuid() if uid is None else uid
    sup = _chain(home, SUPPORT_REL, uid, private_from=2)
    from sender.common import ConfigError, validate_config
    try:
        cur = json.loads((sup / "config.json").read_text())
    except (OSError, ValueError) as e:
        raise InstallError(f"can't read config.json: {e}")
    if not isinstance(cur, dict):
        raise InstallError("config.json is not an object")
    if on:
        if cur.get("allow_jids", 0) is not None:
            raise InstallError("allow-groups needs allow-all first")
        cur = {**cur, "groups": True, "allow_groups": "all"}
    else:
        cur = {k: v for k, v in cur.items() if k not in ("groups", "allow_groups")}
    try:
        cfg = validate_config(cur)
    except ConfigError as e:
        raise InstallError(f"sender config: {e}")
    _write_json(sup / "config.json", cfg, exclusive=False)
    launchctl(["kickstart", "-k", f"gui/{uid}/{LABEL}"])
    return "changed"


def set_create(home: Path, on: bool, *, uid: int | None = None, launchctl=run_launchctl) -> str:
    """allow-create: create true (the sender may make WhatsApp groups); no-create removes the key.
    Other keys stay. Restarts the sender to read it."""
    uid = os.getuid() if uid is None else uid
    sup = _chain(home, SUPPORT_REL, uid, private_from=2)
    from sender.common import ConfigError, validate_config
    try:
        cur = json.loads((sup / "config.json").read_text())
    except (OSError, ValueError) as e:
        raise InstallError(f"can't read config.json: {e}")
    if not isinstance(cur, dict):
        raise InstallError("config.json is not an object")
    cur = {**cur, "create": True} if on else {k: v for k, v in cur.items() if k != "create"}
    try:
        cfg = validate_config(cur)
    except ConfigError as e:
        raise InstallError(f"sender config: {e}")
    _write_json(sup / "config.json", cfg, exclusive=False)
    launchctl(["kickstart", "-k", f"gui/{uid}/{LABEL}"])
    return "changed"


def describe(rep: dict) -> str:
    lines = [f"app {rep['app']}, code {rep['code']}, config {rep['config']}, launch agent {rep['plist']}"]
    lines += [f"launchctl {c}" for c in rep["launchctl"]]
    lines += [f"FAILED: launchctl {f}" for f in rep["failed"]]
    if rep["app"] in ("installed", "replaced"):
        lines.append('Turn on in System Settings, Privacy and Security: Accessibility and Full Disk Access '
                     'for "Lessons Sender".')
    return "\n".join(lines)


COMMANDS = ["install", "allow", "allow-all", "allow-groups", "no-groups", "allow-create", "no-create"]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Install Lessons Sender in this user.")
    ap.add_argument("command", nargs="?", choices=COMMANDS, default="install")
    ap.add_argument("jids", nargs="*")
    ap.add_argument("--allow", action="append", default=[], help="a chat JID the sender may send to")
    sp = ap.add_mutually_exclusive_group()
    sp.add_argument("--spare", dest="spare", action="store_const", const=True, default=None,
                    help="this Mac is a spare one (the Air): the sender may quit and reopen WhatsApp")
    sp.add_argument("--no-spare", dest="spare", action="store_const", const=False,
                    help="this Mac is not spare: WhatsApp is never quit")
    a = ap.parse_args(argv)
    home = Path.home()
    try:
        if a.spare is not None and a.command != "install":
            raise InstallError("--spare and --no-spare go with the install only")
        if a.command == "allow-all":
            set_allow(home, None)
            print("config: any chat")
        elif a.command == "allow-groups":
            set_groups(home, True)
            print("config: any group")
        elif a.command == "no-groups":
            set_groups(home, False)
            print("config: no groups")
        elif a.command == "allow-create":
            set_create(home, True)
            print("config: may make groups")
        elif a.command == "no-create":
            set_create(home, False)
            print("config: makes no groups")
        elif a.command == "allow":
            set_allow(home, a.jids)
            print(f"config: {len(a.jids)} chats")
        else:
            if not a.allow:
                raise InstallError("give at least one --allow <jid> (the test chat)")
            print(describe(install(SRC_ROOT, home, allow_jids=a.allow, spare=a.spare)))
    except InstallError as e:
        print(f"refused: {e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
