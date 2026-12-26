"""I1 (Reviewer, v1-send-s2): two sender processes can never both press one job, and the
fence never loses a count. Tested with two real processes on one fake HOME:
- the agent holds an exclusive lock (flock on agent.lock) for each job, so a second process
  only gets the job after the first is done, finds it gone, and starts no flow;
- the pressing marker is created with O_EXCL: if it already exists at the press, the run
  stops, presses nothing, and leaves the other process's marker and result alone;
- the fence's check and record run under their own lock (fence.reserve), so two writers
  cannot read the same count and both add one;
- results are created, never overwritten (a link-based exclusive write)."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime
from pathlib import Path

import sender_helpers as ph
from sender import agent, common, fence
from test_sender_agent import AgentCase, AgentOps
from test_sender_flow import keys

PROC = Path(__file__).resolve().parent / "sender_proc.py"


def iso(t):
    return datetime.fromtimestamp(t).astimezone().isoformat()


class TwoProcesses(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self._tmp.name)
        self.home = self.dir / "home"
        for d in (common.jobs_dir(self.home), common.results_dir(self.home)):
            d.mkdir(parents=True)
        ph.prove_version(self.home)  # the fakes' version proven (vguard): the press is under test
        self.go, self.log = self.dir / "go", self.dir / "log"

    def tearDown(self):
        self._tmp.cleanup()

    def both(self, *args):
        procs = [subprocess.Popen([sys.executable, "-B", str(PROC), *args],
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                 for _ in range(2)]
        time.sleep(0.3)  # both imported and waiting
        self.go.write_text("go")
        for p in procs:
            out, err = p.communicate(timeout=60)
            self.assertEqual(p.returncode, 0, err.decode()[-2000:])
        return [line.split()[0] for line in self.log.read_text().splitlines()]

    def test_two_processes_on_one_job_press_once_and_only_one_runs_the_flow(self):
        body = ph.job(created_at=iso(time.time()))
        p = common.jobs_dir(self.home) / "job-41.json"
        p.write_text(json.dumps(body))
        events = self.both("handle", str(self.home), str(p), str(self.go), str(self.log))
        self.assertEqual(events.count("press"), 1, events)
        self.assertEqual(events.count("start"), 1, events)
        res = json.loads((common.results_dir(self.home) / "41.json").read_text())
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"))
        self.assertEqual(len(fence.load(common.state_path(self.home))), 1)

    def test_two_processes_reserving_at_once_lose_no_count(self):
        events = self.both("reserve", str(self.home), "40", str(self.go), str(self.log))
        self.assertEqual(events.count("reserve-ok"), 80)
        self.assertEqual(len(fence.load(common.state_path(self.home))), 80)


class MarkerExclusiveTest(AgentCase):
    def test_a_marker_that_appears_before_the_press_stops_it(self):
        # Another process (no lock shared, e.g. a stale copy) wrote its marker while this run
        # was typing: this run must not press, must not take the marker away, must not write
        # a result over the other process's.
        test = self

        class Other(AgentOps):
            def set_text(self, path, text, before, how):
                m = test.marker()
                if not m.exists():
                    m.write_text('{"send_id": "41", "at": "other"}')
                return super().set_text(path, text, before, how)
        ops = Other()
        res = self.handle(self.put(), ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "marker_exists", False))
        self.assertEqual(keys(ops), [])
        self.assertEqual(self.marker().read_text(), '{"send_id": "41", "at": "other"}')
        self.assertFalse((common.results_dir(self.home) / "41.json").exists())
        self.assertEqual(ops.value, "")  # what it typed was cleared


class PrePressCapTest(AgentCase):
    def test_a_cap_reached_while_typing_refuses_at_the_press(self):
        # m2: the first cap check passed; another process filled the day before the press.
        test = self
        day = [ph.created_ts(ph.job()) - 3 * 3600 + i * 60 for i in range(40)]

        class Other(AgentOps):
            def set_text(self, path, text, before, how):
                if not test.sends():
                    fence.record(common.state_path(test.home), day[:-1], day[-1])
                return super().set_text(path, text, before, how)
        ops = Other()
        res = self.handle(self.put(), ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "rate_day", False))
        self.assertEqual(keys(ops), [])
        self.assertEqual(len(self.sends()), 40)
        self.assertFalse(self.marker().exists())


class ResultNeverOverwrittenTest(AgentCase):
    def test_a_result_written_meanwhile_is_kept(self):
        test = self

        class Other(AgentOps):
            def find_sent(self, after_pk, text, chat_pk):
                r = common.results_dir(test.home) / "41.json"
                if not r.exists():
                    r.write_text('{"state": "theirs"}')
                return super().find_sent(after_pk, text, chat_pk)
        self.handle(self.put(), Other())
        self.assertEqual(self.result(), {"state": "theirs"})

    def test_a_dangling_link_at_the_result_blocks_a_resend(self):
        # m7: exists() follows links, so a dangling link looked like no result.
        os.symlink(self.home / "nowhere.json", common.results_dir(self.home) / "41.json")
        ops = AgentOps()
        self.assertIsNone(self.handle(self.put(), ops))
        self.assertEqual(keys(ops), [])

    def test_recover_never_overwrites(self):
        self.marker().write_text("x")
        os.symlink(self.home / "nowhere.json", common.results_dir(self.home) / "41.json")
        self.assertEqual(agent.recover(self.home), [])
        self.assertTrue(os.path.islink(common.results_dir(self.home) / "41.json"))


class ExclusiveWriteTest(AgentCase):
    def test_an_exclusive_write_never_replaces_a_file(self):
        p = common.results_dir(self.home) / "x.json"
        p.write_text("theirs")
        with self.assertRaises(FileExistsError):
            common.write_json_atomic(p, {"a": 1}, exclusive=True)
        self.assertEqual(p.read_text(), "theirs")
        self.assertEqual([n for n in os.listdir(p.parent) if n.startswith(".tmp-")], [])


class LockFileTest(AgentCase):
    def test_lock_files_by_name_and_mode(self):
        self.handle(self.put(), AgentOps())
        base = common.app_support(self.home)
        self.assertEqual(sorted(n for n in os.listdir(base) if n.endswith(".lock")),
                         ["agent.lock", "state.lock"])
        for name in ("agent.lock", "state.lock"):
            self.assertEqual(os.stat(base / name).st_mode & 0o777, 0o600)

    def test_a_linked_lock_file_is_refused_with_a_result_and_the_job_removed(self):
        # m-d: this used to raise before the try/finally, leaving the job to be retried every
        # 2 s with no result. Now: a refused result, the job gone, nothing typed.
        os.symlink(self.home / "elsewhere", common.app_support(self.home) / "agent.lock")
        ops = AgentOps()
        path = self.put()
        res = self.handle(path, ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("failed", "lock_unavailable", False))
        self.assertEqual(self.result()["code"], "lock_unavailable")
        self.assertFalse(path.exists())
        self.assertEqual(keys(ops), [])
        self.assertEqual(ops.calls, [])
        self.assertFalse((self.home / "elsewhere").exists())

    def test_an_unopenable_lock_file_is_refused_the_same_way(self):
        lock = common.app_support(self.home) / "agent.lock"
        lock.write_text("")
        os.chmod(lock, 0)
        path = self.put()
        try:
            res = self.handle(path, AgentOps())
        finally:
            os.chmod(lock, 0o600)
        self.assertEqual((res["state"], res["code"]), ("failed", "lock_unavailable"))
        self.assertEqual(self.result()["code"], "lock_unavailable")
        self.assertFalse(path.exists())

    def test_serve_does_not_retry_a_job_whose_lock_is_unusable(self):
        os.symlink(self.home / "elsewhere", common.app_support(self.home) / "agent.lock")
        path = self.put()
        ops = AgentOps()
        agent.serve(self.cfg, ops, home=self.home, native=_NoNative(), snap=lambda h: {},
                    now=lambda: self.clock[0], sleep=self.sleep, rng=self.rng, loops=3,
                    was_trusted=True)
        self.assertFalse(path.exists())
        self.assertEqual(ops.calls, [])
        self.assertEqual(self.result()["code"], "lock_unavailable")

    def test_a_refusal_never_overwrites_a_result_or_touches_a_marker(self):
        os.symlink(self.home / "elsewhere", common.app_support(self.home) / "agent.lock")
        (common.results_dir(self.home) / "41.json").write_text('{"state": "sent"}')
        self.handle(self.put(), AgentOps())
        self.assertEqual((common.results_dir(self.home) / "41.json").read_text(),
                         '{"state": "sent"}')
        (common.results_dir(self.home) / "41.json").unlink()
        self.marker().write_text("x")
        self.handle(self.put(), AgentOps())
        self.assertEqual(sorted(os.listdir(common.results_dir(self.home))), ["pressing-41"])

    def test_a_job_with_a_bad_name_goes_to_last_rejected(self):
        os.symlink(self.home / "elsewhere", common.app_support(self.home) / "agent.lock")
        path = self.put(name="not-a-job.json")
        res = self.handle(path, AgentOps())
        self.assertEqual(res["code"], "lock_unavailable")
        self.assertFalse(path.exists())
        self.assertEqual(os.listdir(common.results_dir(self.home)), ["last-rejected.json"])


class _NoNative:
    def trusted(self):
        return True


class RecoverLockTest(AgentCase):
    """m-a (Reviewer, v1-send-s2-fix): recover() runs under the same agent lock as a job, so a
    second process starting up cannot turn a live press (marker, no result yet) into unknown."""

    def test_recover_waits_while_another_process_holds_the_agent_lock(self):
        self.marker().write_text('{"send_id": "41"}')
        out = []
        t = threading.Thread(target=lambda: out.append(agent.recover(self.home)))
        with common.exclusive(common.agent_lock_path(self.home)):
            t.start()
            t.join(0.5)
            self.assertTrue(t.is_alive(), "recover ran while a job held the agent lock")
            self.assertEqual(os.listdir(common.results_dir(self.home)), ["pressing-41"])
        t.join(10)
        self.assertFalse(t.is_alive())
        self.assertEqual(out, [["41"]])
        self.assertEqual(self.result()["code"], "restart_after_press")

    def test_a_live_press_is_not_marked_unknown_by_a_second_process_starting(self):
        # Process A is between its marker and its result; B starts and runs recover(). A's real
        # result stands; the marker is A's to remove.
        test = self
        seen = []

        class Press(AgentOps):
            def press_button(self, path, label):
                t = threading.Thread(target=lambda: seen.append(agent.recover(test.home)))
                t.start()
                t.join(0.3)  # B is blocked on the lock while A is mid-press
                seen.append(t.is_alive())
                self.second = t
                return super().press_button(path, label)
        ops = Press()
        res = self.handle(self.put(), ops)
        ops.second.join(10)
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"))
        self.assertEqual(self.result()["state"], "sent")
        self.assertEqual(seen, [True, []])  # B waited, then found nothing to mark

    def test_recover_with_an_unusable_lock_marks_nothing_and_does_not_raise(self):
        self.marker().write_text("x")
        os.symlink(self.home / "elsewhere", common.app_support(self.home) / "agent.lock")
        self.assertEqual(agent.recover(self.home), [])
        self.assertEqual(os.listdir(common.results_dir(self.home)), ["pressing-41"])
        self.assertFalse((self.home / "elsewhere").exists())


if __name__ == "__main__":
    unittest.main()
