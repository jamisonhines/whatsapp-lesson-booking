"""Create jobs (make-groups Task 1): `jobs/create-<id>.json`, exactly {create_id, name, members,
created_at} plus an optional strict boolean `dry`. Same file rules as send jobs."""
from __future__ import annotations

import json
import os
import tempfile
import time
import unittest
from pathlib import Path

import helpers  # noqa: F401  fake HOME first
from sender import common, create_job

SNOWBOX = "+999555010559"


def body(**kw):
    b = {"create_id": "gABC", "name": "Anna, Zermatt lessons", "members": [SNOWBOX],
         "created_at": "2026-12-22T09:00:00+04:00"}
    b.update(kw)
    return b


def code(b, file_id="gABC"):
    try:
        create_job.parse(json.dumps(b).encode(), file_id)
    except create_job.JobError as e:
        return e.code
    return "accepted"


class Parse(unittest.TestCase):
    def test_reads_good_job(self):
        self.assertEqual(create_job.parse(json.dumps(body()).encode(), "gABC"), dict(body(), dry=False))
        self.assertEqual(create_job.parse(json.dumps(body(dry=True)).encode(), "gABC")["dry"], True)

    def test_refuses_extra_key(self):
        self.assertEqual(code(body(text="hi")), "unknown_keys")

    def test_refuses_missing_key(self):
        b = body()
        del b["members"]
        self.assertEqual(code(b), "missing_keys")

    def test_refuses_id_not_matching_file_or_without_g(self):
        self.assertEqual(code(body(), file_id="gXYZ"), "bad_id")
        self.assertEqual(code(body(create_id="sABC"), file_id="sABC"), "bad_id")

    def test_refuses_member_without_plus(self):
        self.assertEqual(code(body(members=["999555010559"])), "bad_members")
        self.assertEqual(code(body(members=["00999555010559"])), "bad_members")

    def test_refuses_no_members_and_ten_members(self):
        self.assertEqual(code(body(members=[])), "bad_members")
        ten = [f"+99955501{n:04d}" for n in range(10)]
        self.assertEqual(code(body(members=ten)), "bad_members")
        self.assertEqual(code(body(members=ten[:9])), "accepted")

    def test_refuses_duplicate_member(self):
        self.assertEqual(code(body(members=[SNOWBOX, SNOWBOX])), "bad_members")

    def test_refuses_name_101_chars(self):
        self.assertEqual(code(body(name="a" * 101)), "bad_name")
        self.assertEqual(code(body(name="a" * 100)), "accepted")

    def test_refuses_blank_name_or_name_with_newline(self):
        self.assertEqual(code(body(name="   ")), "bad_name")
        self.assertEqual(code(body(name="Anna\nlessons")), "bad_name")
        self.assertEqual(code(body(name=" Anna ")), "bad_name")

    def test_refuses_non_bool_dry(self):
        self.assertEqual(code(body(dry="yes")), "bad_dry")

    def test_refuses_bad_created_at(self):
        self.assertEqual(code(body(created_at="2026-12-22T09:00:00")), "bad_created_at")

    def test_stale_after_300_seconds(self):
        j = create_job.parse(json.dumps(body()).encode(), "gABC")
        t = create_job.created_ts(j)
        self.assertFalse(create_job.is_stale(j, t + 300))
        self.assertTrue(create_job.is_stale(j, t + 301))
        self.assertTrue(create_job.is_stale(j, t - 1))


class Files(unittest.TestCase):
    def setUp(self):
        self.d = Path(tempfile.mkdtemp(prefix="cj-"))

    def put(self, name="create-gABC.json", b=None):
        p = self.d / name
        p.write_text(json.dumps(b or body()))
        return p

    def test_read_file_accepts_own_regular_file(self):
        self.assertEqual(create_job.read_file(self.put(), os.getuid()), dict(body(), dry=False))

    def test_read_file_refuses_wrong_name_and_link(self):
        with self.assertRaises(create_job.JobError) as e:
            create_job.read_file(self.put("job-gABC.json"), os.getuid())
        self.assertEqual(e.exception.code, "bad_name")
        target = self.put()
        link = self.d / "create-gLNK.json"
        os.symlink(target, link)
        with self.assertRaises(create_job.JobError) as e:
            create_job.read_file(link, os.getuid())
        self.assertEqual(e.exception.code, "open_failed")

    def test_pending_lists_only_create_names(self):
        a = self.put("create-gA.json", body(create_id="gA"))
        time.sleep(0.01)
        self.put("job-sX.json")
        b = self.put("create-gB.json", body(create_id="gB"))
        self.assertEqual(create_job.pending(self.d), [a, b])
        self.assertEqual(create_job.pending(self.d / "missing"), [])


class Config(unittest.TestCase):
    def test_validate_config_accepts_create_bool(self):
        self.assertEqual(common.validate_config({"allow_jids": None, "create": True}),
                         {"allow_jids": None, "create": True})

    def test_validate_config_refuses_create_string(self):
        with self.assertRaises(common.ConfigError):
            common.validate_config({"allow_jids": None, "create": "yes"})


if __name__ == "__main__":
    unittest.main()
