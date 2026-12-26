"""Run as a separate process by test_sender_single_press: one sender process on a shared
fake HOME. Waits for a go file so two processes overlap, then does one thing and records
events by appending single lines to a shared log (O_APPEND, so lines never interleave).

  sender_proc.py handle <home> <job path> <go file> <log>
  sender_proc.py reserve <home> <n> <go file> <log>
"""
from __future__ import annotations

import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sender_helpers as ph  # noqa: E402,F401  sets a fake HOME of its own; ours is passed
from sender import agent, common, fence  # noqa: E402
from test_sender_agent import AgentOps  # noqa: E402


def note(log, what):
    fd = os.open(log, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    try:
        os.write(fd, f"{what} {os.getpid()}\n".encode())
    finally:
        os.close(fd)


def wait_go(go):
    deadline = time.time() + 20
    while not os.path.exists(go):
        if time.time() > deadline:
            sys.exit(3)
        time.sleep(0.005)


class Slow(AgentOps):
    """A fake WhatsApp whose typing takes real time, so two processes are inside the flow
    together unless something keeps them apart."""

    def __init__(self, log, **kw):
        super().__init__(**kw)
        self.log = log

    def app_running(self):
        note(self.log, "start")
        return super().app_running()

    def set_text(self, path, text, before, how):
        time.sleep(0.4)
        return super().set_text(path, text, before, how)

    def press_button(self, path, label):
        note(self.log, "press")
        return super().press_button(path, label)


def main():
    cmd, home = sys.argv[1], Path(sys.argv[2])
    if cmd == "handle":
        job, go, log = Path(sys.argv[3]), sys.argv[4], sys.argv[5]
        wait_go(go)
        res = agent.handle(job, {"allow_jids": None}, Slow(log), home=home,
                           now=time.time, sleep=lambda s: None)
        note(log, "result-" + str((res or {}).get("code")))
    elif cmd == "reserve":
        n, go, log = int(sys.argv[3]), sys.argv[4], sys.argv[5]
        fence.DAY_CAP = fence.PER_HOUR = 10 ** 6
        sp = common.state_path(home)
        wait_go(go)
        base = time.time()
        for i in range(n):
            code = fence.reserve(sp, base + i * 0.001 + os.getpid() * 1e-7)
            note(log, "reserve-" + code)


if __name__ == "__main__":
    main()
