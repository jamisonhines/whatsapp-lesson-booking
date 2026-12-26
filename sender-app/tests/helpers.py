"""Shared test helpers. Every database here is a synthetic fixture, never the live one."""
from __future__ import annotations

import contextlib
import os
import sys
import tempfile
import time
from datetime import timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent / "fixture"))

import make_fixture  # noqa: E402

# Hard rule: no test may reach a real WhatsApp. HOME points at a throwaway folder before any
# board module computes a home-relative path. Its only WhatsApp container is a fixture.
WA_CONTAINER_REL = "Library/Group Containers/group.net.whatsapp.WhatsApp.shared"
_FAKE_HOME = tempfile.TemporaryDirectory(prefix="lessons-fakehome-")
FAKE_HOME = Path(_FAKE_HOME.name)
os.environ["HOME"] = str(FAKE_HOME)
FAKE_WA = make_fixture.build(FAKE_HOME / WA_CONTAINER_REL)
assert Path.home() == FAKE_HOME

# The sender counts its day cap in the Mac's own time zone. Every test runs in one fixed zone,
# UTC+4 with no summer time and no place name, so no fixture's day moves with the zone of the
# Mac that runs the tests. TEST_TZ is the same zone as a tzinfo, for building fixture times.
TEST_ZONE = "<+04>-4"  # POSIX TZ: the sign is reversed, this is UTC+4
TEST_TZ = timezone(timedelta(hours=4))
os.environ["TZ"] = TEST_ZONE
time.tzset()


@contextlib.contextmanager
def local_zone(posix_tz: str):
    """Run the block as if the Mac were set to another zone, then put TEST_ZONE back."""
    os.environ["TZ"] = posix_tz
    time.tzset()
    try:
        yield
    finally:
        os.environ["TZ"] = TEST_ZONE
        time.tzset()


INJECTION = make_fixture.INJECTION_TEXT
HTML = make_fixture.HTML_TEXT


class FixtureCase:
    """Mixin: builds a fresh fixture container in a temp dir per test."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.fx = make_fixture.build(self.tmp / "container")
        self.db = self.fx["db"]
        self.message_dir = self.fx["message_dir"]

    def tearDown(self):
        self._tmp.cleanup()
