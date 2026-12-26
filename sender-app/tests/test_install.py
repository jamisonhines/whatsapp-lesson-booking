"""sender-app/install.py: code, app, config, LaunchAgent, in a throwaway home. No real launchctl."""
from __future__ import annotations

import json
import os
import plistlib
import tempfile
import unittest
from pathlib import Path

import helpers  # noqa: F401  fake HOME first
import install
from launcher import appbuild

ME = os.getuid()
SRC = Path(__file__).resolve().parent.parent
SNOWBOX = "999555010559@s.whatsapp.net"


class FakeLaunchctl:
    def __init__(self, loaded=False):
        self.calls, self.loaded = [], loaded

    def __call__(self, args):
        self.calls.append(args)
        if args[0] == "print":
            return 0 if self.loaded else 113
        return 0


class Install(unittest.TestCase):
    def setUp(self):
        self.home = Path(os.path.realpath(tempfile.mkdtemp(prefix="ls-home-")))
        os.chmod(self.home, 0o700)
        (self.home / "Library").mkdir(mode=0o700)

    def run_install(self, allow=(SNOWBOX,), launchctl=None):
        lc = launchctl or FakeLaunchctl()
        rep = install.install(SRC, self.home, allow_jids=list(allow), uid=ME, launchctl=lc)
        return rep, lc

    def test_first_install_writes_code_app_config_and_agent(self):
        rep, lc = self.run_install()
        sup = self.home / "Library/Application Support/lessons-sender"
        self.assertTrue((sup / "code/run_sender.py").is_file())
        self.assertTrue((sup / "code/sender/agent.py").is_file())
        self.assertTrue((sup / "code/board/reader.py").is_file())
        self.assertFalse((sup / "code/tests").exists())
        app = self.home / "Applications/Lessons Sender.app"
        self.assertTrue(appbuild.verify(app, "sender"))
        self.assertEqual(json.loads((sup / "config.json").read_text()), {"allow_jids": [SNOWBOX]})
        plist = plistlib.loads((self.home / "Library/LaunchAgents/ge.jamisonhines.lessons-sender.plist").read_bytes())
        self.assertEqual(plist["Label"], "ge.jamisonhines.lessons-sender")
        self.assertEqual(plist["ProgramArguments"], [str(app / "Contents/MacOS/lessons-sender")])
        self.assertTrue(plist["RunAtLoad"])
        self.assertTrue(plist["KeepAlive"])
        self.assertEqual(plist["ProcessType"], "Interactive")
        self.assertEqual(plist["LimitLoadToSessionType"], "Aqua")
        self.assertIn(["bootstrap", f"gui/{ME}", str(self.home / "Library/LaunchAgents/ge.jamisonhines.lessons-sender.plist")], lc.calls)
        self.assertEqual(rep["app"], "installed")
        self.assertIn("Accessibility", install.describe(rep))
        self.assertIn("Full Disk Access", install.describe(rep))

    def test_a_second_install_keeps_the_app_and_the_config(self):
        self.run_install()
        rep, lc = self.run_install(allow=("111111111111@s.whatsapp.net",), launchctl=FakeLaunchctl(loaded=True))
        sup = self.home / "Library/Application Support/lessons-sender"
        self.assertEqual(rep["app"], "kept")
        self.assertEqual(rep["code"], "unchanged")
        self.assertEqual(rep["config"], "kept")
        self.assertEqual(json.loads((sup / "config.json").read_text()), {"allow_jids": [SNOWBOX]})
        self.assertFalse([c for c in lc.calls if c[0] != "print"])

    def test_allow_rewrites_the_list_and_restarts_the_sender(self):
        self.run_install()
        lc = FakeLaunchctl(loaded=True)
        install.set_allow(self.home, None, uid=ME, launchctl=lc)
        sup = self.home / "Library/Application Support/lessons-sender"
        self.assertEqual(json.loads((sup / "config.json").read_text()), {"allow_jids": None})
        self.assertIn(["kickstart", "-k", f"gui/{ME}/ge.jamisonhines.lessons-sender"], lc.calls)

    def cfg(self):
        sup = self.home / "Library/Application Support/lessons-sender"
        return json.loads((sup / "config.json").read_text())

    def test_allow_groups_writes_the_two_keys_and_restarts_the_sender(self):
        self.run_install()
        install.set_allow(self.home, None, uid=ME, launchctl=FakeLaunchctl(loaded=True))
        lc = FakeLaunchctl(loaded=True)
        install.set_groups(self.home, True, uid=ME, launchctl=lc)
        self.assertEqual(self.cfg(), {"allow_jids": None, "groups": True, "allow_groups": "all"})
        self.assertIn(["kickstart", "-k", f"gui/{ME}/ge.jamisonhines.lessons-sender"], lc.calls)

    def test_allow_groups_is_refused_with_a_list_and_changes_nothing(self):
        self.run_install()
        lc = FakeLaunchctl(loaded=True)
        with self.assertRaises(install.InstallError) as e:
            install.set_groups(self.home, True, uid=ME, launchctl=lc)
        self.assertEqual(str(e.exception), "allow-groups needs allow-all first")
        self.assertEqual(self.cfg(), {"allow_jids": [SNOWBOX]})
        self.assertFalse([c for c in lc.calls if c[0] == "kickstart"])

    def test_no_groups_removes_both_keys_and_restarts_the_sender(self):
        self.run_install()
        install.set_allow(self.home, None, uid=ME, launchctl=FakeLaunchctl(loaded=True))
        install.set_groups(self.home, True, uid=ME, launchctl=FakeLaunchctl(loaded=True))
        lc = FakeLaunchctl(loaded=True)
        install.set_groups(self.home, False, uid=ME, launchctl=lc)
        self.assertEqual(self.cfg(), {"allow_jids": None})
        self.assertIn(["kickstart", "-k", f"gui/{ME}/ge.jamisonhines.lessons-sender"], lc.calls)

    def test_the_commands_are_wired(self):
        self.assertIn("allow-groups", install.COMMANDS)
        self.assertIn("no-groups", install.COMMANDS)
        self.assertIn("allow-create", install.COMMANDS)
        self.assertIn("no-create", install.COMMANDS)

    def test_allow_create_sets_true_keeps_allow_jids(self):
        self.run_install()
        lc = FakeLaunchctl(loaded=True)
        install.set_create(self.home, True, uid=ME, launchctl=lc)
        self.assertEqual(self.cfg(), {"allow_jids": [SNOWBOX], "create": True})
        self.assertIn(["kickstart", "-k", f"gui/{ME}/ge.jamisonhines.lessons-sender"], lc.calls)

    def test_no_create_removes_the_key(self):
        self.run_install()
        install.set_create(self.home, True, uid=ME, launchctl=FakeLaunchctl(loaded=True))
        install.set_create(self.home, False, uid=ME, launchctl=FakeLaunchctl(loaded=True))
        self.assertEqual(self.cfg(), {"allow_jids": [SNOWBOX]})

    def test_allow_all_keeps_create(self):
        self.run_install()
        install.set_create(self.home, True, uid=ME, launchctl=FakeLaunchctl(loaded=True))
        install.set_allow(self.home, None, uid=ME, launchctl=FakeLaunchctl(loaded=True))
        self.assertEqual(self.cfg(), {"allow_jids": None, "create": True})

    def test_a_bad_jid_is_refused_before_anything_is_written(self):
        with self.assertRaises(install.InstallError):
            self.run_install(allow=("not a jid",))
        self.assertFalse((self.home / "Library/Application Support/lessons-sender").exists())


if __name__ == "__main__":
    unittest.main()
