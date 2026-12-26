"""The Lessons Sender's names: its own label, folder and app, so it never reads the original board's jobs."""
import unittest
from pathlib import Path


class Names(unittest.TestCase):
    def test_label(self):
        from sender import common
        self.assertEqual(common.LABEL, "ge.jamisonhines.lessons-sender")

    def test_folder(self):
        from sender import common
        self.assertEqual(common.app_support(Path("/h")), Path("/h/Library/Application Support/lessons-sender"))

    def test_app(self):
        from launcher import appbuild
        self.assertEqual(list(appbuild.APPS), ["sender"])
        a = appbuild.APPS["sender"]
        self.assertEqual(a["bundle_id"], "ge.jamisonhines.lessons-sender")
        self.assertEqual(a["name"], "Lessons Sender")
        self.assertEqual(a["exe"], "lessons-sender")
        self.assertEqual(a["code_rel"], "Library/Application Support/lessons-sender/code")


if __name__ == "__main__":
    unittest.main()
