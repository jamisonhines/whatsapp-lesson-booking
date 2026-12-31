// The repair's runners: the local one with real, harmless commands; the terminal one over a fake `bb` answer. No bb
// command, no terminal and no other Mac is ever used here.
import { existsSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, test } from "vitest";
import type { RunOut } from "../src/repair-gate";
import { groupEnded, groupOf, localRunner, RUN_OUTPUT_MAX } from "../src/repair-run";
import { bbTerminals, realRunners } from "../src/repair-runners";

const cwd = realpathSync(mkdtempSync(join(tmpdir(), "lessons-run-")));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const gone = async (pid: number) => {
  for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 20));
  return !alive(pid);
};

describe("the local runner", { timeout: 20_000 }, () => {
  const { run } = localRunner();

  test("gives the exit code and both outputs, starts no shell, and passes only the env given", async () => {
    expect(await run("/bin/echo", ["$HOME; echo x"], { cwd, timeoutMs: 5_000 })).toEqual({ code: 0, stdout: "$HOME; echo x\n", stderr: "", timedOut: false });
    const r = await run("/bin/sh", ["-c", "pwd; echo no >&2; exit 3"], { cwd, timeoutMs: 5_000 });
    expect(r).toEqual({ code: 3, stdout: `${cwd}\n`, stderr: "no\n", timedOut: false });
    expect((await run("/usr/bin/env", [], { cwd, timeoutMs: 5_000, env: { ONLY: "this" } })).stdout).toBe("ONLY=this\n");
    expect((await run("/bin/cat", [], { cwd, timeoutMs: 5_000, input: "typed" })).stdout).toBe("typed");
    expect((await run("/no/such/program", [], { cwd, timeoutMs: 5_000 })).code).toBeNull();
  });

  test("a child left in the background is gone after a normal exit", async () => {
    const r = await run("/bin/sh", ["-c", "sleep 300 & echo $!; exit 0"], { cwd, timeoutMs: 10_000 });
    expect(r).toMatchObject({ code: 0, timedOut: false });
    const pid = Number(r.stdout.trim());
    expect(pid).toBeGreaterThan(1);
    expect(await gone(pid)).toBe(true);
  });

  test("a timeout kills the command and its children", async () => {
    const r = await run("/bin/sh", ["-c", "sleep 300 & echo $!; echo $$; wait"], { cwd, timeoutMs: 500 });
    expect(r).toMatchObject({ code: null, timedOut: true });
    const pids = r.stdout.trim().split("\n").map(Number);
    expect(pids).toHaveLength(2);
    for (const pid of pids) expect(await gone(pid)).toBe(true);
  });

  test("more than 2 MB of output kills the command: no exit code, never half an answer", async () => {
    const r = await run("/usr/bin/yes", [], { cwd, timeoutMs: 10_000 });
    expect(r).toMatchObject({ code: null, timedOut: false });
    expect(r.stdout.length).toBe(RUN_OUTPUT_MAX);
  });

  test("`before` has the group's number before the command runs, and a command whose `before` fails never runs (I1)", async () => {
    const file = join(cwd, "ran");
    let told = 0;
    const r = await run("/bin/sh", ["-c", `touch "$1"; echo $$; cat`, "x", file], {
      cwd,
      timeoutMs: 10_000,
      input: "typed",
      before: async (pid) => {
        told = pid;
        await new Promise((ok) => setTimeout(ok, 200));
        expect(existsSync(file)).toBe(false);
        expect((await groupOf(run, pid)).pid).toBe(pid);
      },
    });
    expect(r).toEqual({ code: 0, stdout: `${told}\ntyped`, stderr: "", timedOut: false });
    const never = join(cwd, "never");
    const no = await run("/usr/bin/touch", [never], { cwd, timeoutMs: 10_000, before: async () => Promise.reject(new Error("disk full")) });
    expect([no.code, existsSync(never)]).toEqual([null, false]);
  });

  test("a group from before is ended, by its number and its start time; another program's is left alone (I1)", async () => {
    const own = localRunner();
    const start = async (script: string) => {
      let group = { pid: 0, start: "" };
      const running = own.run("/bin/sh", ["-c", script], { cwd, timeoutMs: 60_000, before: async (pid) => void (group = await groupOf(run, pid)) });
      for (let i = 0; i < 200 && group.pid === 0; i++) await new Promise((r) => setTimeout(r, 20));
      expect(group.start).toMatch(/\d\d:\d\d:\d\d \d{4}$/);
      return { group, running };
    };
    const a = await start("sleep 300 & sleep 300");
    // The same number with another start time is another program: the group from before is over, nothing is killed.
    expect(await groupEnded(run, { ...a.group, start: "Thu Jan  1 00:00:00 2026" })).toBe(true);
    expect(alive(a.group.pid)).toBe(true);
    expect(await groupEnded(run, a.group)).toBe(true);
    expect(await a.running).toMatchObject({ code: null });
    expect(await groupEnded(run, a.group)).toBe(true);
    // No answer from ps proves nothing.
    expect(await groupEnded(async () => ({ code: null, stdout: "", stderr: "", timedOut: true }), a.group)).toBe(false);
    // Only a child is left: its start time can't tell whose it is, so it is waited for, not killed.
    const row = `${a.group.pid + 1} ${a.group.pid} S Tue Dec 30 06:00:00 2026\n`;
    expect(await groupEnded(async () => ({ code: 0, stdout: row, stderr: "", timedOut: false }), a.group)).toBe(false);
    own.stop();
  });

  test("stop lets a command that must finish run to its end (git on main)", async () => {
    const own = localRunner();
    const [kept, killed] = [join(cwd, "kept"), join(cwd, "killed")];
    const work = (file: string, finish?: true) => own.run("/bin/sh", ["-c", 'sleep 0.5; echo done > "$0"', file], { cwd, timeoutMs: 10_000, ...(finish && { finish }) });
    const both = Promise.all([work(kept, true), work(killed)]);
    await new Promise((r) => setTimeout(r, 100));
    own.stop();
    expect((await both).map((r) => r.code)).toEqual([0, null]);
    expect([existsSync(kept), existsSync(killed)]).toEqual([true, false]);
    expect((await work(kept, true)).stderr).toBe("stopped");
  });

  test("stop kills what runs and starts nothing more", async () => {
    const own = localRunner();
    const running = own.run("/bin/sleep", ["300"], { cwd, timeoutMs: 60_000 });
    await new Promise((r) => setTimeout(r, 100));
    own.stop();
    expect(await running).toMatchObject({ code: null, timedOut: false });
    expect(await own.run("/bin/echo", ["x"], { cwd, timeoutMs: 1_000 })).toMatchObject({ code: null, stdout: "" });
  });
});

describe("the terminal runner", () => {
  const ID = "term_aaaaaaaaaa";
  /** `answer` gives bb's JSON for each call; the echoed first line is put in front of `output`, as the real shell does. */
  const setup = (answer: (words: string, n: number) => Record<string, unknown> | string) => {
    const calls: { args: string[]; timeoutMs: number }[] = [];
    const logged: string[] = [];
    const t = bbTerminals(
      async (_cmd, args, o): Promise<RunOut> => {
        calls.push({ args, timeoutMs: o.timeoutMs });
        const a = answer(args.slice(0, 2).join(" "), calls.length);
        const mark = /^echo (\S+);/.exec(args.at(-1) ?? "")?.[1];
        const text = typeof a === "string" ? a : JSON.stringify(typeof a.output === "string" ? { ...a, output: a.output.replace("MARK", mark ?? "") } : a);
        return { code: 0, stdout: text, stderr: "", timedOut: false };
      },
      async () => undefined,
      (line) => logged.push(line),
    );
    return { t, calls, logged };
  };
  const exited = (exitCode: number, output: string) => ({ observation: "exited", closeReason: "process-exit", status: "exited", exitCode, output });
  const go = (t: ReturnType<typeof bbTerminals>) => t.terminal("host_air1", "test -d x", { id: ID, cwd: "/home/air", timeoutMs: 90_000 });

  test("one command in a new terminal on that Mac, its own output only", async () => {
    const { t, calls } = setup(() => exited(1, "Welcome back\r\nMARK\r\nabc  x.py\r\nno\r\n"));
    expect(await go(t)).toEqual({ exitCode: 1, output: "abc  x.py\nno\n" });
    expect(calls).toHaveLength(1);
    expect(calls[0].args.slice(0, -1)).toEqual(["terminal", "run", "--machine", "host_air1", "--cwd", "/home/air", "--id", ID, "--timeout", "90s", "--json", "--", "/bin/sh", "-c"]);
    expect(calls[0].args.at(-1)).toMatch(/^echo repair-[0-9a-f-]{36}; test -d x$/);
    expect(calls[0].timeoutMs).toBeGreaterThan(90_000);
  });

  test("an answer whose start is missing has no exit code", async () => {
    expect((await go(setup(() => exited(0, "abc  x.py\n")).t)).exitCode).toBeNull();
  });

  test("a command still running is stopped, and the answer waits until it has ended", async () => {
    let looks = 0;
    const { t, calls } = setup((words) => {
      if (words === "terminal run") return { observation: "timed-out", status: "running", exitCode: null, output: "MARK\nhalf" };
      if (words === "terminal show") return { status: ++looks < 3 ? "running" : "exited", closeReason: "user", exitCode: null };
      return {};
    });
    expect(await go(t)).toEqual({ exitCode: null, output: "half" });
    expect(calls.map((c) => c.args[1])).toEqual(["run", "show", "close", "show", "show"]);
    expect(calls[2].args).toEqual(["terminal", "close", ID, "--json"]);
  });

  test("a terminal whose Mac is away is never closed: bb would only write it off, and its command goes on (A4)", async () => {
    const { t, calls } = setup((words) => (words === "terminal run" ? { observation: "timed-out", status: "disconnected", exitCode: null, output: "" } : { status: "disconnected" }));
    expect(await go(t)).toEqual({ exitCode: null, output: "" });
    await t.stop(ID);
    expect(calls.map((c) => c.args[1])).not.toContain("close");
    expect((await t.show(ID)).state).toBe("unknown");
  });

  test("a command bb refuses is an answer; no answer at all throws, once the terminal was stopped (S1)", async () => {
    const at = (run: Record<string, unknown> | string) => setup((words) => (words === "terminal run" ? run : { ok: false, error: { code: "terminal_not_found", message: "x" } }));
    expect(await go(at({ ok: false, error: { code: "not_connected", message: "x" } }).t)).toEqual({ exitCode: null, output: "" });
    expect(await go(at({ ok: false, error: { code: "http_504", message: "HTTP 504: timed out" } }).t)).toEqual({ exitCode: null, output: "" });
    for (const a of ["", { ok: false, error: { code: "error", message: "fetch failed: other side closed" } }]) {
      const none = at(a);
      await expect(go(none.t)).rejects.toThrow("bb did not answer");
      expect(none.calls.map((c) => c.args[1])).toEqual(["run", "show", "show"]);
    }
  });

  test("what bb said when it ran nothing is logged; a command that ran, or runs on, logs nothing", async () => {
    const message = "HTTP 400: Invalid string:\n must match pattern";
    const refused = setup((words) => (words === "terminal show" ? { ok: false, error: { code: "terminal_not_found", message: "x" } } : { ok: false, error: { code: "invalid_request", message } }));
    await go(refused.t);
    await expect(refused.t.start("host_pro1", "x", { id: ID, cwd: "/home/x" })).rejects.toThrow("bb did not start the terminal");
    expect(refused.logged).toEqual([
      `terminal ${ID} on host_air1 ran nothing: HTTP 400: Invalid string: must match pattern`,
      `terminal ${ID} on host_pro1 did not start: HTTP 400: Invalid string: must match pattern`,
    ]);
    const silent = setup(() => "");
    await expect(go(silent.t)).rejects.toThrow("bb did not answer");
    expect(silent.logged).toEqual([`terminal ${ID} on host_air1 ran nothing: no words`]);
    const failed = setup(() => exited(1, "MARK\nno"));
    await go(failed.t);
    const slow = setup((words) => (words === "terminal run" ? { observation: "timed-out", status: "running", exitCode: null, output: "MARK\n" } : { status: "exited", closeReason: "user" }));
    await go(slow.t);
    expect([...failed.logged, ...slow.logged]).toEqual([]);
  });

  test("start leaves the command running: it is never closed, so the reload outlives the server that asked for it", async () => {
    const { t, calls } = setup(() => ({ observation: "timed-out", status: "running", exitCode: null, output: "" }));
    await t.start("host_pro1", "bb plugin build . && bb plugin reload lessons", { id: ID, cwd: "/home/x/bb-plugin-lessons" });
    expect(calls.map((c) => c.args)).toEqual([["terminal", "run", "--machine", "host_pro1", "--cwd", "/home/x/bb-plugin-lessons", "--id", ID, "--timeout", "5s", "--json", "--", "/bin/sh", "-c", "bb plugin build . && bb plugin reload lessons"]]);
  });

  test("a start that bb refuses, or does not answer, throws", async () => {
    const start = (a: Record<string, unknown> | string) => setup(() => a).t.start("host_pro1", "x", { id: ID, cwd: "/home/x" });
    await expect(start({ ok: false, error: { code: "not_connected", message: "x" } })).rejects.toThrow("bb did not start the terminal");
    await expect(start("")).rejects.toThrow("bb did not start the terminal");
    await expect(start({ observation: "exited", closeReason: "process-exit", status: "exited", exitCode: 1 })).resolves.toBeUndefined();
  });

  test("show tells running, ended, missing and unknown apart", async () => {
    const show = (a: Record<string, unknown> | string) => setup(() => a).t.show(ID);
    expect(await show({ status: "running", exitCode: null })).toEqual({ state: "running", exitCode: null });
    expect(await show({ status: "exited", closeReason: "process-exit", exitCode: 1 })).toEqual({ state: "ended", exitCode: 1 });
    expect(await show({ status: "exited", closeReason: "user", exitCode: null })).toEqual({ state: "ended", exitCode: null });
    expect(await show({ ok: false, error: { code: "terminal_not_found", message: "x" } })).toEqual({ state: "missing", exitCode: null });
    expect(await show({ status: "disconnected" })).toEqual({ state: "unknown", exitCode: null });
    expect(await show("")).toEqual({ state: "unknown", exitCode: null });
  });
});

describe("the real runners", () => {
  test("the gate's temp folder and the installer's never hold one another, and the pack goes over as text", async () => {
    const fake = createFakePluginHost({ pluginId: "lessons" });
    fake.harness.inspection.sdk.stub("files.write", async () => ({ outcome: "written", sha256: "f".repeat(64) }));
    const r = realRunners(fake.bb, async () => ({ claudePath: "/no/such/claude", reviewModel: "m" }));
    const [gate, install] = [r.gate.tmp + sep, r.install.tmp + sep];
    expect(gate.startsWith(install) || install.startsWith(gate)).toBe(false);
    // Another bb's (or a test's) are other folders: a start there never empties these.
    const other = createFakePluginHost({ pluginId: "lessons", dataDir: cwd });
    expect(realRunners(other.bb, async () => ({ claudePath: "", reviewModel: "" })).gate.tmp).not.toBe(r.gate.tmp);
    await other.harness.lifecycle.dispose();
    expect(await r.install.writeFile("host_air1", "/home/air/.lessons-repair/x.tgz.b64", "H4sI")).toEqual({ sha256: "f".repeat(64) });
    expect(fake.harness.inspection.sdk.callsTo("files.write")).toEqual([[{ hostId: "host_air1", path: "/home/air/.lessons-repair/x.tgz.b64", content: "H4sI", contentEncoding: "utf8", createParents: true, mode: 0o600 }]]);
    await expect(r.gate.review("x")).rejects.toThrow("Couldn't start the AI");
    await fake.harness.lifecycle.dispose();
    // Stopped with the plugin: nothing starts any more.
    expect((await r.gate.run("/bin/echo", ["x"], { cwd, timeoutMs: 1_000 })).code).toBeNull();
  });

  test("the local runner loads in plain node, for the watchdog", async () => {
    const r = await localRunner().run(process.execPath, ["--no-warnings", "-e", 'import("./src/repair-run.ts").then((m) => m.localRunner().run("/bin/echo", ["ok"], { cwd: "/", timeoutMs: 5000 })).then((r) => process.stdout.write(r.stdout))'], { cwd: join(__dirname, ".."), timeoutMs: 15_000 });
    expect(r).toMatchObject({ code: 0, stdout: "ok\n" });
  });
});
