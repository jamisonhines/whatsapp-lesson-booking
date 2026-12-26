"""Builds "Lessons Sender.app" from the one launcher (launcher/main.c).

Run in the instructor's user by sender-app/install.py, for the user's uid. Each app is ad-hoc signed with
hardened runtime under its own bundle id. TCC pins a grant to the binary's code hash, so a
rebuild from the same source and toolchain gives the same hash and keeps the grant; any change
to the launcher or its Info.plist drops it. Python code updates never touch the apps.
First from a probe branch's appbuild.py (68712e6).
"""
from __future__ import annotations

import os
import plistlib
import re
import shutil
import subprocess
from pathlib import Path

PY_FRAMEWORKS = "/Library/Developer/CommandLineTools/Library/Frameworks"
SRC = Path(__file__).resolve().parent / "main.c"

# The one app. code_rel is relative to the user's home; entry is the script in that folder.
APPS = {
    "sender": {"bundle_id": "ge.jamisonhines.lessons-sender", "name": "Lessons Sender", "exe": "lessons-sender",
               "code_rel": "Library/Application Support/lessons-sender/code", "entry": "run_sender.py"},
}


class BuildError(Exception):
    pass


def app_name(key: str) -> str:
    return APPS[key]["name"] + ".app"


def info_plist(key: str) -> bytes:
    a = APPS[key]
    return plistlib.dumps({
        "CFBundleIdentifier": a["bundle_id"], "CFBundleName": a["name"],
        "CFBundleDisplayName": a["name"], "CFBundleExecutable": a["exe"],
        "CFBundlePackageType": "APPL", "CFBundleVersion": "1", "CFBundleShortVersionString": "1.0",
        "LSUIElement": True, "LSBackgroundOnly": True,
    })


def build(key: str, dest_dir: Path, allowed_uid: int, src: Path = SRC, extra_defines=()) -> dict:
    """Write dest_dir/<name>.app. extra_defines are for tests only (ROOT_DIR)."""
    if key not in APPS:
        raise BuildError(f"unknown app {key!r}")
    a = APPS[key]
    app = Path(dest_dir) / app_name(key)
    if app.exists():
        shutil.rmtree(app)
    macos = app / "Contents" / "MacOS"
    macos.mkdir(parents=True)
    (app / "Contents" / "Info.plist").write_bytes(info_plist(key))
    exe = macos / a["exe"]
    cmd = ["/usr/bin/clang", "-O2", "-arch", "arm64", "-arch", "x86_64",
           f"-DALLOWED_UID={int(allowed_uid)}", f'-DAPP_TAG="{a["exe"]}"',
           f'-DCODE_REL="{a["code_rel"]}"', f'-DENTRY="{a["entry"]}"',
           "-I", f"{PY_FRAMEWORKS}/Python3.framework/Headers",
           "-F", PY_FRAMEWORKS, "-framework", "Python3", f"-Wl,-rpath,{PY_FRAMEWORKS}"]
    cmd += [f"-D{d}" for d in extra_defines]
    cmd += [str(src), "-o", str(exe)]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        raise BuildError("compile failed: " + r.stderr[-400:])
    r = subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", "--options", "runtime",
                        "--identifier", a["bundle_id"], str(app)], capture_output=True, text=True)
    if r.returncode != 0:
        raise BuildError("codesign failed: " + r.stderr[-400:])
    for p in [app] + list(app.rglob("*")):
        os.chmod(p, 0o755 if (p.is_dir() or p == exe) else 0o644)
    return {"app": str(app), **signature(app)}


def signature(app: Path) -> dict:
    """Identifier, hardened-runtime flag and code hash as codesign reports them."""
    r = subprocess.run(["/usr/bin/codesign", "-dvvv", str(app)], capture_output=True, text=True)
    out = r.stderr
    ident = re.search(r"^Identifier=(.+)$", out, re.M)
    cdhash = re.search(r"^CDHash=([0-9a-f]+)$", out, re.M)
    flags = re.search(r"flags=(0x[0-9a-f]+)\(([^)]*)\)", out)
    return {"identifier": ident.group(1) if ident else None,
            "cdhash": cdhash.group(1) if cdhash else None,
            "runtime": bool(flags and "runtime" in flags.group(2)),
            "adhoc": bool(flags and "adhoc" in flags.group(2))}


def verify(app: Path, key: str) -> bool:
    """A valid strict signature, hardened runtime, and this app's bundle id."""
    r = subprocess.run(["/usr/bin/codesign", "--verify", "--strict", str(app)],
                       capture_output=True, text=True)
    sig = signature(app)
    return r.returncode == 0 and sig["identifier"] == APPS[key]["bundle_id"] and sig["runtime"]
