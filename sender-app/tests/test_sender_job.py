"""Sender job files: the only input from the board. Ported from the probe's request rules
(O_NOFOLLOW, regular file, one link, owner, size cap) with the S2 schema
{send_id, chat_jid, text, created_at}, the optional `dry` (S2-fix), and nothing else."""
from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path

import sender_helpers as ph
from sender import job


def code(body, file_id="41", raw=None):
    data = raw if raw is not None else json.dumps(body).encode()
    try:
        job.parse(data, file_id)
    except job.JobError as e:
        return e.code
    return "accepted"


class ParseTest(unittest.TestCase):
    def test_good_job_is_accepted_as_is(self):
        self.assertEqual(job.parse(json.dumps(ph.job()).encode(), "41"), dict(ph.job(), dry=False, test=frozenset(), trial=False))

    def test_keys_are_exactly_the_four(self):
        self.assertEqual(code(dict(ph.job(), header_name="Someone Else")), "unknown_keys")
        self.assertEqual(code(dict(ph.job(), digits="15550001111")), "unknown_keys")
        self.assertEqual(code(dict(ph.job(), dry=True, extra=1)), "unknown_keys")
        for k in ("send_id", "chat_jid", "text", "created_at"):
            body = ph.job()
            del body[k]
            self.assertEqual(code(body), "missing_keys", k)

    def test_not_json_or_not_an_object(self):
        self.assertEqual(code(None, raw=b"\xff\xfe"), "bad_json")
        self.assertEqual(code(None, raw=b"{"), "bad_json")
        self.assertEqual(code(None, raw=b"[1]"), "not_object")

    def test_send_id_must_match_the_file_name(self):
        self.assertEqual(code(ph.job(send_id="42")), "bad_id")
        for bad in ("", "a/b", "../x", "x" * 41, 41, None):
            self.assertEqual(code(ph.job(send_id=bad), file_id=str(bad)), "bad_id", bad)

    def test_one_to_one_jids_only(self):
        self.assertEqual(code(ph.job(jid="99955500077@s.whatsapp.net")), "accepted")
        # @lid chats are 1:1 and sendable since S2-lid (D-2026-10-23-14, test_sender_lid).
        self.assertEqual(code(ph.job(jid="77770001@lid")), "accepted")
        for jid in ("120363000000000000@g.us", "status@broadcast"):
            self.assertEqual(code(ph.job(jid=jid)), "not_one_to_one", jid)
        for jid in ("+99955500077@s.whatsapp.net", "0999550007@s.whatsapp.net", "1234567@s.whatsapp.net",
                    "99955500077@s.whatsapp.net ", "99955500077", "", None, 99955500077):
            self.assertEqual(code(ph.job(jid=jid)), "bad_jid", jid)

    def test_text_is_1_to_4000_characters_with_something_visible(self):
        self.assertEqual(code(ph.job(text="x" * 4000)), "accepted")
        self.assertEqual(code(ph.job(text="x" * 4001)), "text_too_long")
        for blank in ("", " ", "\n\t", "‎"):
            self.assertEqual(code(ph.job(text=blank)), "text_blank", repr(blank))
        for bad in (None, 5, ["x"], "a\x00b"):
            self.assertEqual(code(ph.job(text=bad)), "bad_text", repr(bad))

    def test_georgian_multiline_and_emoji_at_the_limit_fit_the_file_cap(self):
        text = ("გამარჯობა\n\U0001F3BF" * 400)[:4000]
        self.assertEqual(len(text), 4000)
        data = json.dumps(ph.job(text=text)).encode()  # ensure_ascii: 6 or 12 bytes a char
        self.assertLessEqual(len(data), job.MAX_BYTES)
        self.assertEqual(job.parse(data, "41")["text"], text)
        worst = "\U0001F3BF" * 4000  # 12 bytes each once escaped
        self.assertEqual(job.parse(json.dumps(ph.job(text=worst)).encode(), "41")["text"], worst)

    def test_created_at_is_an_iso_time_with_a_zone(self):
        self.assertEqual(code(ph.job(created_at="2026-10-23T10:05:09Z")), "accepted")
        for bad in ("2026-10-23T14:05:09", "yesterday", "", None, 1800000000, "2" * 41):
            self.assertEqual(code(ph.job(created_at=bad)), "bad_created_at", bad)

    def test_size_cap(self):
        self.assertEqual(code(None, raw=b" " * (job.MAX_BYTES + 1)), "too_large")

    def test_error_codes_never_carry_the_text_or_the_number(self):
        for body in (dict(ph.job(), extra="x"), ph.job(text="y" * 5000), ph.job(jid="bad")):
            try:
                job.parse(json.dumps(body).encode(), "41")
            except job.JobError as e:
                self.assertNotIn(ph.DIGITS, str(e))
                self.assertNotIn("yyyy", str(e))


class ReadFileTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.d = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def put(self, body=None, name="job-41.json"):
        p = self.d / name
        p.write_text(json.dumps(body or ph.job()))
        return p

    def code(self, path, uid=None):
        try:
            job.read_file(path, os.getuid() if uid is None else uid)
        except job.JobError as e:
            return e.code
        return "accepted"

    def test_good_file(self):
        self.assertEqual(job.read_file(self.put(), os.getuid()), dict(ph.job(), dry=False, test=frozenset(), trial=False))

    def test_name_must_be_job_id_json(self):
        for name in ("req-41.json", "job-41.txt", "job-.json", "job-a b.json", "41.json"):
            self.assertEqual(self.code(self.put(name=name)), "bad_name", name)

    def test_a_link_is_never_followed(self):
        target = self.put(name="elsewhere.json")
        link = self.d / "job-41.json"
        link.symlink_to(target)
        self.assertEqual(self.code(link), "open_failed")

    def test_a_hard_linked_file_is_refused(self):
        p = self.put()
        os.link(p, self.d / "copy.json")
        self.assertEqual(self.code(p), "linked")

    def test_a_file_of_another_owner_is_refused(self):
        self.assertEqual(self.code(self.put(), uid=os.getuid() + 1), "wrong_owner")

    def test_a_folder_named_like_a_job_is_refused(self):
        d = self.d / "job-42.json"
        d.mkdir()
        self.assertEqual(self.code(d), "not_regular")

    def test_big_file_refused_before_reading(self):
        p = self.d / "job-41.json"
        p.write_bytes(b" " * (job.MAX_BYTES + 1))
        self.assertEqual(self.code(p), "too_large")

    def test_pending_lists_job_files_oldest_first(self):
        a = self.put(ph.job(send_id="9"), "job-9.json")
        b = self.put(ph.job(send_id="10"), "job-10.json")
        os.utime(a, (1_800_000_000, 1_800_000_000))
        os.utime(b, (1_800_000_100, 1_800_000_100))
        (self.d / "notes.txt").write_text("x")
        self.assertEqual(job.pending(self.d), [a, b])
        self.assertEqual(job.pending(self.d / "missing"), [])


GROUP = "120363000000000001@g.us"
REPLY = {"from_me": False, "at": "2026-12-21T10:00:00+04:00", "text": "ok"}


def code2(body, groups=False):
    try:
        job.parse(json.dumps(body).encode(), "41", groups=groups)
    except job.JobError as e:
        return e.code
    return "accepted"


class ReplyNewChatProbeTest(unittest.TestCase):
    def test_each_new_key_is_accepted_and_returned(self):
        j = job.parse(json.dumps(dict(ph.job(), reply=REPLY, new_chat=True)).encode(), "41")
        self.assertEqual(j["reply"], REPLY)
        self.assertIs(j["new_chat"], True)
        j = job.parse(json.dumps(dict(ph.job(), dry=True, probe="reply")).encode(), "41")
        self.assertEqual(j["probe"], "reply")
        plain = job.parse(json.dumps(ph.job()).encode(), "41")
        for k in ("reply", "new_chat", "probe"):
            self.assertNotIn(k, plain)

    def test_bad_reply(self):
        for r in ("x", None, [], dict(REPLY, extra=1), {"from_me": False, "at": REPLY["at"]},
                  dict(REPLY, from_me=0), dict(REPLY, from_me="false"),
                  dict(REPLY, at="2026-12-21T10:00:00"), dict(REPLY, at="yesterday"), dict(REPLY, at=5),
                  dict(REPLY, text=""), dict(REPLY, text="a" * 201), dict(REPLY, text="a\x00b"), dict(REPLY, text=5)):
            self.assertEqual(code2(dict(ph.job(), reply=r)), "bad_reply", r)
        self.assertEqual(code2(dict(ph.job(), reply=dict(REPLY, text="a" * 200))), "accepted")
        self.assertEqual(code2(dict(ph.job(), reply=dict(REPLY, from_me=True, at="2026-12-21T10:00:00Z"))), "accepted")

    def test_bad_new_chat(self):
        for v in (False, 1, "true", None):
            self.assertEqual(code2(dict(ph.job(), new_chat=v)), "bad_new_chat", v)
        self.assertEqual(code2(dict(ph.job(jid=GROUP), new_chat=True), groups=True), "bad_new_chat")
        self.assertEqual(code2(dict(ph.job(jid="123456789012@lid"), new_chat=True)), "bad_new_chat")
        self.assertEqual(code2(dict(ph.job(), new_chat=True)), "accepted")

    def test_bad_probe(self):
        for v in ("send", "", True, None):
            self.assertEqual(code2(dict(ph.job(), dry=True, probe=v)), "bad_probe", v)
        self.assertEqual(code2(dict(ph.job(), probe="reply")), "bad_probe")
        self.assertEqual(code2(dict(ph.job(), dry=False, probe="reply")), "bad_probe")

    def test_probe_search_accepted_on_dry(self):
        j = job.parse(json.dumps(dict(ph.job(), dry=True, probe="search")).encode(), "41")
        self.assertEqual(j["probe"], "search")
        self.assertEqual(code2(dict(ph.job(), probe="search")), "bad_probe")
        self.assertEqual(code2(dict(ph.job(), dry=False, probe="search")), "bad_probe")


SWITCHES = ("no_search", "no_scroll", "close_window", "hard_recovery")


class TestSwitchTest(unittest.TestCase):
    def parsed(self, **over):
        return job.parse(json.dumps(dict(ph.job(), **over)).encode(), "41")

    def test_switches_reach_the_parsed_job_as_a_frozenset(self):
        for k in SWITCHES:
            self.assertEqual(self.parsed(dry=True, test={k: True})["test"], frozenset({k}), k)
        j = self.parsed(dry=True, test={k: True for k in SWITCHES})
        self.assertIsInstance(j["test"], frozenset)
        self.assertEqual(j["test"], frozenset(SWITCHES))

    def test_a_job_without_the_key_has_no_switches(self):
        for j in (self.parsed(), self.parsed(dry=True)):
            self.assertEqual(j["test"], frozenset())
            self.assertIsInstance(j["test"], frozenset)

    def test_test_switches_need_dry(self):
        for body in ({"test": {"no_search": True}}, {"dry": False, "test": {"no_search": True}},
                     {"dry": False, "test": {}}):
            self.assertEqual(code2(dict(ph.job(), **body)), "bad_test", body)

    def test_unknown_switch_refused(self):
        for t in ({"no_send": True}, {"no_search": True, "extra": True}, ["no_search"], "no_search", True, None):
            self.assertEqual(code2(dict(ph.job(), dry=True, test=t)), "bad_test", t)

    def test_switch_must_be_true(self):
        for v in (False, 1, "true", None, {}):
            self.assertEqual(code2(dict(ph.job(), dry=True, test={"no_scroll": v})), "bad_test", v)


class TrialTest(unittest.TestCase):
    def parsed(self, **over):
        return job.parse(json.dumps(dict(ph.job(), **over)).encode(), "41")

    def test_trial_true_with_dry_is_kept(self):
        self.assertIs(self.parsed(dry=True, trial=True)["trial"], True)

    def test_trial_absent_is_false(self):
        for j in (self.parsed(), self.parsed(dry=True)):
            self.assertIs(j["trial"], False)

    def test_trial_needs_dry(self):
        self.assertEqual(code2(dict(ph.job(), dry=False, trial=True)), "bad_trial")
        body = dict(ph.job(), trial=True)
        body.pop("dry", None)
        self.assertEqual(code2(body), "bad_trial")

    def test_trial_is_true_or_nothing(self):
        for v in (1, "true", False, None, {}):
            self.assertEqual(code2(dict(ph.job(), dry=True, trial=v)), "bad_trial", v)


if __name__ == "__main__":
    unittest.main()
