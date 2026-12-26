"""Kestrel Board.app and Lessons Sender.app: one launcher source built twice (plan S5, brief item 1).

Every test builds and runs the real binary. A test build points ROOT_DIR at a temp folder (the
production build uses the home folder from the user record) and keeps the production CODE_REL,
so the code folder sits at <root>/Library/Application Support/kestrel-board/code as it will in the Kestrel user.
No test touches WhatsApp, System Settings, launchctl or the Kestrel user."""
from __future__ import annotations

import json
import os
import plistlib
import pwd
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import helpers  # noqa: F401  (fake HOME before anything else)
from launcher import appbuild

ME = os.getuid()
SCRIPT = r'''
import json, os, sys
with open(os.path.join(os.path.dirname(sys.argv[0]), "ran.json"), "w") as fh:
    json.dump({"argv": sys.argv, "isolated": sys.flags.isolated, "path": sys.path,
               "executable": sys.executable, "env": dict(os.environ), "umask": os.umask(0o22),
               "dont_write_bytecode": sys.flags.dont_write_bytecode}, fh)
'''


def _root() -> Path:
    return Path(os.path.realpath(tempfile.mkdtemp(prefix="kestrel-launch-")))


def _code(root: Path, app: str = "sender") -> Path:
    """The production code folder inside root, with the app's entry script, all owner-only."""
    code = root / appbuild.APPS[app]["code_rel"]
    code.mkdir(parents=True, mode=0o700)
    p = root
    for part in Path(appbuild.APPS[app]["code_rel"]).parts:
        p = p / part
        os.chmod(p, 0o700)
    entry = code / appbuild.APPS[app]["entry"]
    entry.write_text(SCRIPT)
    os.chmod(entry, 0o600)
    (code / "pkg").mkdir(mode=0o700)
    (code / "pkg" / "mod.py").write_text("X = 1\n")
    os.chmod(code / "pkg" / "mod.py", 0o600)
    return code


def _build(root: Path | None, app: str = "sender", uid: int = ME) -> Path:
    extra = (f'ROOT_DIR="{root}"',) if root else ()
    built = appbuild.build(app, Path(tempfile.mkdtemp(prefix="kestrel-app-")), uid, extra_defines=extra)
    return Path(built["app"]) / "Contents/MacOS" / appbuild.APPS[app]["exe"]


def _run(exe: Path, *args, env=None, argv0=None):
    return subprocess.run([argv0 or str(exe), *args], executable=str(exe), capture_output=True,
                          text=True, timeout=60, env=env if env is not None else {"PATH": "/usr/bin:/bin"})


class Case(unittest.TestCase):
    app = "sender"

    def setUp(self):
        self.root = _root()
        self.code = _code(self.root, self.app)
        self.exe = _build(self.root, self.app)

    def ran(self):
        return json.loads((self.code / "ran.json").read_text())

    def refused(self, reason, r=None):
        r = r or _run(self.exe)
        tag = appbuild.APPS[self.app]["exe"]
        self.assertEqual((r.returncode, r.stderr.strip()), (78, f"{tag}: refused, {reason}"))
        self.assertFalse((self.code / "ran.json").exists(), "python ran after a refusal")


class RunsTest(Case):
    def test_runs_the_entry_isolated_and_ignores_args_env_and_argv0(self):
        r = _run(self.exe, "-c", "print(1)", "evil.py", argv0="/tmp/evil",
                 env={"PATH": "/evil", "PYTHONPATH": "/evil", "PYTHONSTARTUP": "/evil.py",
                      "HOME": "/evil", "DYLD_LIBRARY_PATH": "/evil", "ANTHROPIC_API_KEY": "k"})
        self.assertEqual(r.returncode, 0, r.stderr)
        ran = self.ran()
        self.assertEqual(ran["argv"], [str(self.code / "run_sender.py")])
        self.assertEqual((ran["isolated"], ran["dont_write_bytecode"]), (1, 1))
        self.assertNotIn("/evil", json.dumps(ran["path"]))
        self.assertEqual(ran["executable"], os.path.realpath(self.exe))
        self.assertEqual(ran["umask"], 0o077)

    def test_environment_is_replaced_by_a_fixed_one(self):
        r = _run(self.exe, env={"PATH": "/evil", "HOME": "/evil", "SECRET": "x", "LC_ALL": "C"})
        self.assertEqual(r.returncode, 0, r.stderr)
        env = self.ran()["env"]
        me = pwd.getpwuid(ME)
        self.assertEqual(set(env) - {"__CF_USER_TEXT_ENCODING"},
                         {"HOME", "USER", "LOGNAME", "PATH", "TMPDIR", "LANG"})
        self.assertEqual(env["HOME"], me.pw_dir)
        self.assertEqual((env["USER"], env["LOGNAME"]), (me.pw_name, me.pw_name))
        self.assertEqual(env["PATH"], "/usr/bin:/bin:/usr/sbin:/sbin")
        self.assertEqual(env["LANG"], "en_US.UTF-8")
        self.assertTrue(env["TMPDIR"].startswith("/var/folders/"), env["TMPDIR"])

    def test_dyld_injection_is_blocked(self):
        lib = self.root / "inject.dylib"
        (self.root / "inject.c").write_text(
            '#include <stdio.h>\n#include <stdlib.h>\n'
            '__attribute__((constructor)) static void hit(void) {'
            ' FILE *f = fopen(getenv("MARK"), "w"); if (f) fclose(f); }\n')
        subprocess.run(["/usr/bin/clang", "-dynamiclib", str(self.root / "inject.c"), "-o", str(lib)],
                       check=True)
        mark = self.root / "injected"
        r = _run(self.exe, env={"PATH": "/usr/bin:/bin", "MARK": str(mark),
                                "DYLD_INSERT_LIBRARIES": str(lib)})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertTrue((self.code / "ran.json").is_file())
        self.assertFalse(mark.exists(), "an injected library ran inside the launcher")


class RefusalTest(Case):
    def test_wrong_uid(self):
        self.exe = _build(self.root, uid=ME + 1)
        self.refused("wrong user")

    def test_missing_code_folder(self):
        os.rename(self.code, self.root / "moved")
        self.refused("code missing")

    def test_missing_entry_script(self):
        os.unlink(self.code / "run_sender.py")
        self.refused("code missing")

    def test_group_writable_entry(self):
        os.chmod(self.code / "run_sender.py", 0o620)
        self.refused("writable by others")

    def test_other_writable_code_folder(self):
        os.chmod(self.code, 0o703)
        self.refused("writable by others")

    def test_group_writable_file_deep_in_the_tree(self):
        os.chmod(self.code / "pkg" / "mod.py", 0o660)
        self.refused("writable by others")

    def test_group_writable_subfolder(self):
        os.chmod(self.code / "pkg", 0o770)
        self.refused("writable by others")

    def test_writable_ancestor_between_home_and_code(self):
        os.chmod(self.root / "Library" / "Application Support", 0o777)
        self.refused("writable by others")

    def test_linked_entry_script(self):
        real = self.root / "elsewhere.py"
        real.write_text(SCRIPT)
        os.chmod(real, 0o600)
        os.unlink(self.code / "run_sender.py")
        (self.code / "run_sender.py").symlink_to(real)
        self.refused("link in code")

    def test_linked_module_deep_in_the_tree(self):
        real = self.root / "evil.py"
        real.write_text("X = 2\n")
        os.chmod(real, 0o600)
        (self.code / "pkg" / "evil.py").symlink_to(real)
        self.refused("link in code")

    def test_linked_code_folder(self):
        os.rename(self.code, self.root / "real-code")
        self.code.symlink_to(self.root / "real-code")
        self.refused("link in code")

    def test_linked_ancestor(self):
        sup = self.root / "Library" / "Application Support"
        os.rename(sup, self.root / "real-support")
        sup.symlink_to(self.root / "real-support")
        self.refused("link in code")

    def test_acl_granting_write_to_another_user(self):
        subprocess.run(["/bin/chmod", "+a", "user:nobody allow write", str(self.code / "pkg" / "mod.py")],
                       check=True)
        self.refused("acl lets others write")

    def test_acl_deny_entry_is_fine(self):
        subprocess.run(["/bin/chmod", "+a", "everyone deny delete", str(self.code)], check=True)
        r = _run(self.exe)
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_hard_linked_file(self):
        os.link(self.code / "pkg" / "mod.py", self.root / "second-name.py")
        self.refused("hard link in code")

    def test_file_owned_by_another_user(self):
        other = "/Users/Shared/.localized"  # root-owned, same volume: a hard link keeps its owner
        try:
            os.link(other, self.code / "pkg" / "foreign.py")
        except OSError as e:
            self.fail(f"cannot build the fixture: {e}")
        try:
            self.refused("not owned by this user")
        finally:
            os.unlink(self.code / "pkg" / "foreign.py")

    def test_fifo_in_the_tree(self):
        os.mkfifo(self.code / "pkg" / "pipe", 0o600)
        self.refused("not a plain file or folder")

    def test_production_path_comes_from_the_user_record_not_HOME(self):
        exe = _build(None)
        r = _run(exe, env={"PATH": "/usr/bin:/bin", "HOME": str(self.root)})
        self.assertFalse((self.code / "ran.json").exists(), "the launcher trusted $HOME")
        real = Path(pwd.getpwuid(ME).pw_dir) / appbuild.APPS["sender"]["code_rel"]
        if not real.exists():
            self.assertEqual((r.returncode, r.stderr.strip()), (78, "lessons-sender: refused, code missing"))


class SenderAppTest(Case):
    app = "sender"

    def test_sender_runs_its_own_entry_from_its_own_folder(self):
        r = _run(self.exe)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.ran()["argv"],
                         [str(self.root / "Library/Application Support/lessons-sender/code/run_sender.py")])

    def test_sender_refuses_a_writable_tree(self):
        os.chmod(self.code / "pkg", 0o777)
        self.refused("writable by others")


class IdentityTest(unittest.TestCase):
    def test_the_identity_is_signed_with_hardened_runtime(self):
        built_apps = {}
        for key, bid, name, exe in (("sender", "ge.jamisonhines.lessons-sender", "Lessons Sender", "lessons-sender"),):
            built = appbuild.build(key, Path(tempfile.mkdtemp()), ME)
            app = Path(built["app"])
            self.assertEqual(app.name, f"{name}.app")
            sig = appbuild.signature(app)
            self.assertEqual((sig["identifier"], sig["runtime"], sig["adhoc"]), (bid, True, True))
            info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
            self.assertEqual((info["CFBundleIdentifier"], info["CFBundleName"], info["CFBundleExecutable"],
                              info["LSBackgroundOnly"], info["LSUIElement"]), (bid, name, exe, True, True))
            built_apps[key] = app
            modes = {p.relative_to(app).as_posix(): os.stat(p).st_mode & 0o777
                     for p in [app, *app.rglob("*")]}
            self.assertEqual(modes[f"Contents/MacOS/{exe}"], 0o755)
            self.assertTrue(all(m & 0o022 == 0 for m in modes.values()), modes)
        for key, app in built_apps.items():
            self.assertTrue(appbuild.verify(app, key))

    def test_rebuild_gives_the_same_hash_and_the_uid_is_baked_in(self):
        a = appbuild.build("sender", Path(tempfile.mkdtemp()), 502)
        b = appbuild.build("sender", Path(tempfile.mkdtemp()), 502)
        c = appbuild.build("sender", Path(tempfile.mkdtemp()), 503)
        self.assertEqual(a["cdhash"], b["cdhash"])
        self.assertEqual(len({a["cdhash"], c["cdhash"]}), 2)

    def test_unknown_app_is_refused(self):
        with self.assertRaises(appbuild.BuildError):
            appbuild.build("probe", Path(tempfile.mkdtemp()), ME)


class EntryScriptTest(unittest.TestCase):
    """The two entry scripts the installer copies into the code folders."""

    def run_entry(self, name, pkg, mod):
        root = _root()
        shutil.copy2(Path(appbuild.__file__).parent / name, root / name)
        (root / pkg).mkdir()
        (root / pkg / "__init__.py").write_text("")
        (root / pkg / mod).write_text(
            "import json, os, sys\n"
            "def main(argv=None):\n"
            "    open(os.path.join(os.path.dirname(__file__), 'called.json'), 'w').write(json.dumps(argv))\n"
            "    return 7\n")
        home = _root()
        r = subprocess.run(["/usr/bin/python3", "-I", "-B", str(root / name), "--config", "/evil"],
                           capture_output=True, text=True, env={"HOME": str(home), "PATH": "/usr/bin:/bin"})
        return r, json.loads((root / pkg / "called.json").read_text()), home

    def test_sender_entry_calls_the_agent_without_arguments(self):
        r, argv, _ = self.run_entry("run_sender.py", "sender", "agent.py")
        self.assertEqual(r.returncode, 7, r.stderr)
        self.assertIsNone(argv)


if __name__ == "__main__":
    unittest.main()
