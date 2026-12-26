"""S2-fix2 m-e: guards the Reviewer found unpinned (each alone survived the sender suite).

- C08: the same-name check reads every other chat, a row with no JID included (SQL `IS NOT ?`
  keeps NULL rows, `!= ?` drops them);
- m07: a malformed job file that reuses the send_id of a pressed send writes no result over it
  (the marker is the press in flight; its result is the press's own);
- R07: the log lines of the failure paths carry the exception's type and nothing else, never
  its message (which can hold a name, a number or text)."""
from __future__ import annotations

import json
import logging
import os
import unittest

import sender_helpers as ph
from sender import common, status
from test_sender_agent import AgentCase, AgentOps
from test_sender_same_name import DbCase, OTHER_JID

SECRET = "Nika Client +99955500077 Gamarjoba"


class NullJidTest(DbCase):
    def test_a_chat_row_without_a_jid_and_the_same_name_is_a_clash(self):
        self.assertEqual(self.refused({1: (ph.JID, "Nika Client"), 2: (None, "Nika Client")}),
                         "name_not_unique")

    def test_a_null_jid_row_with_the_number_as_its_name_is_a_clash(self):
        self.assertEqual(self.refused({1: (ph.JID, None), 2: (None, "+999 555 000 77")}),
                         "name_not_unique")

    def test_a_null_jid_row_with_another_name_is_not(self):
        r = self.lookup({1: (ph.JID, "Nika Client"), 2: (None, "Taylor"), 3: (OTHER_JID, "Mom")})
        self.assertEqual(r["chat_pk"], 1)

    def test_the_recipients_own_row_is_never_its_own_clash(self):
        self.assertEqual(self.lookup({1: (ph.JID, "Nika Client")})["chat_pk"], 1)


class BadJobOverAPressedSendTest(AgentCase):
    def test_a_malformed_job_with_a_pressed_send_id_writes_no_result(self):
        self.marker().write_text('{"send_id": "41"}')
        path = common.jobs_dir(self.home) / "job-41.json"
        path.write_text("this is not json")
        res = self.handle(path, AgentOps())
        self.assertEqual((res["state"], res["code"]), ("failed", "bad_job"))
        self.assertEqual(sorted(os.listdir(common.results_dir(self.home))), ["pressing-41"])
        self.assertFalse(path.exists())

    def test_without_a_marker_the_malformed_job_does_get_its_result(self):
        path = common.jobs_dir(self.home) / "job-41.json"
        path.write_text("this is not json")
        self.handle(path, AgentOps())
        self.assertEqual(self.result()["code"], "bad_job")


class LogsCarryTypesOnlyTest(AgentCase):
    def logged(self, ops, job=None):
        with self.assertLogs("lessons-sender", logging.DEBUG) as cm:
            self.handle(self.put(job), ops)
        return cm.output

    def test_an_exception_before_the_marker_logs_its_type_only(self):
        class Boom(AgentOps):
            def ax_snapshot(self):
                raise RuntimeError(SECRET)
        out = self.logged(Boom())
        self.assertIn("ERROR:lessons-sender:job 41: run failed: RuntimeError", out)
        self.assertNotIn("Nika", "\n".join(out))
        self.assertNotIn("99955500077", "\n".join(out))
        self.assertNotIn("Gamarjoba", "\n".join(out))

    def test_an_exception_after_the_marker_logs_its_type_only(self):
        class Boom(AgentOps):
            def press_button(self, path, label):
                raise RuntimeError(SECRET)
        out = self.logged(Boom())
        self.assertIn("ERROR:lessons-sender:job 41: run failed: RuntimeError", out)
        self.assertNotIn(SECRET, "\n".join(out))
        self.assertNotIn("Gamarjoba", "\n".join(out))

    def test_a_failed_marker_write_logs_its_type_only(self):
        real = common.write_json_atomic

        def refuse(path, data, mode=0o600, **kw):
            if os.path.basename(str(path)).startswith("pressing-"):
                raise OSError(SECRET)
            return real(path, data, mode, **kw)
        common.write_json_atomic = refuse
        try:
            out = self.logged(AgentOps())
        finally:
            common.write_json_atomic = real
        self.assertIn("ERROR:lessons-sender:job 41: pre-press write failed: OSError", out)
        self.assertNotIn("Gamarjoba", "\n".join(out))

    def test_an_unusable_agent_lock_logs_its_type_only(self):
        # m-f (Reviewer, S2-fix2): the lock refusal line names the error class, never the
        # error itself, whose text carries the lock path and so the home folder.
        os.symlink(self.home / "elsewhere", common.app_support(self.home) / "agent.lock")
        out = self.logged(AgentOps())
        self.assertIn("ERROR:lessons-sender:job 41: agent lock unusable: OSError", out)
        self.assertNotIn(str(self.home), "\n".join(out))
        self.assertNotIn("agent.lock", "\n".join(out))

    def test_recover_with_an_unusable_lock_logs_its_type_only(self):
        from sender import agent
        os.symlink(self.home / "elsewhere", common.app_support(self.home) / "agent.lock")
        with self.assertLogs("lessons-sender", logging.DEBUG) as cm:
            agent.recover(self.home)
        self.assertEqual(cm.output, ["ERROR:lessons-sender:recover: agent lock unusable: OSError"])

    def test_a_good_send_logs_no_text_name_or_number(self):
        out = "\n".join(self.logged(AgentOps()))
        for secret in (ph.TEXT, ph.HEADER, ph.DIGITS, "Gamarjoba"):
            self.assertNotIn(secret, out)
        self.assertIn("job 41: state=sent code=ok", out)

    def test_a_rejected_job_logs_its_code_only(self):
        path = common.jobs_dir(self.home) / "job-41.json"
        path.write_text(json.dumps({"send_id": "41", "text": SECRET}))
        with self.assertLogs("lessons-sender", logging.DEBUG) as cm:
            self.handle(path, AgentOps())
        self.assertNotIn("Gamarjoba", "\n".join(cm.output))


if __name__ == "__main__":
    unittest.main()
