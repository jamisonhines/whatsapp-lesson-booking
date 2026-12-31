// The watchdog: what repairs the plugin when it no longer loads. The script runs as the automation runs it, in plain
// node, for the main ways through; the rest calls the same code in this process. Beside this file: watchdog-server (the
// server's repairs), watchdog-cut (a run cut off anywhere) and watchdog-meets-server.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { repairLines } from "../src/repair";
import { pathProblem, PROTECTED_FILES } from "../src/repair-gate";
import { REVIEW_ARGS } from "../src/repair-rules";
import { acts, canSandbox, down, fixed, fresh, git, HERE, HOST, iso, MIN, only, reloadAt, run, sent, serverRepair, t, THREAD, up, working } from "./helpers/watchdog-world";

const script = (env = t.w.env) => spawnSync(process.execPath, ["--no-warnings", join(HERE, "repair-workspace/watchdog.mjs")], { env, encoding: "utf8", cwd: t.w.repo });

describe("the script, as the automation runs it", { timeout: 30_000 }, () => {
  test("no config, or on false: silent", () => {
    t.w.put("watchdog-config.json", { ...t.w.config, on: false });
    expect(script()).toMatchObject({ status: 0, stdout: "", stderr: "" });
    t.w.put("watchdog-config.json", { on: true });
    expect(script()).toMatchObject({ status: 0, stdout: "", stderr: "" });
    expect(t.w.log()).toEqual([]);
    expect(script({ ...t.w.env, LESSONS_DATA: "" }).status).not.toBe(0);
  });

  test("not running: one hidden, muted thread in a fresh copy", () => {
    const r = script();
    expect(r).toMatchObject({ status: 0, stderr: "" });
    const s = only();
    expect(r.stdout).toBe(`Repair ${s.id} started for the plugin. Thread ${THREAD}.\n`);
    expect(s).toMatchObject({ kind: "watchdog", step: "working", threadId: THREAD, base: t.w.main("rev-parse", "main"), failure: { hostId: HOST, mac: "bb server", label: "plugin", code: "plugin_down", step: null, detail: "Cannot find name 'x'" } });
    expect(s.worktree).toBe(join(t.w.home, "Copies", "bb-plugin-lessons", `repair-${s.id}`));
    const log = t.w.log();
    const at = log.findIndex((l) => l.startsWith("thread spawn"));
    for (const part of ["--project prj_1", `--environment ${s.worktree}`, `--machine ${HOST}`, "--provider claude-code", "--model opus", "--title Lessons repair plugin ", "--visibility hidden", "--permission-mode auto", "--json"]) expect(log[at]).toContain(part);
    expect(log[at + 1]).toBe(`push-notifications thread ${THREAD} --level muted`);
    expect(log.filter((l) => l.startsWith("thread"))).toHaveLength(1);
    expect(readFileSync(join(t.w.repairs, `${s.id}.guard.py`), "utf8")).toContain('KIND = "watchdog"');
    const brief = t.w.text("brief");
    expect(readFileSync(join(t.w.repairs, `${s.id}.md`), "utf8")).toContain(brief);
    // No client in it, and no number that could be a phone's.
    expect(brief).toContain("  10:00 failed to load: Cannot find name 'x'\n  (a line with a private name in it was left out)\n  10:02 id #\n");
    expect(brief).not.toMatch(/Zebulon|1798634929017/);
    expect(t.w.json("watchdog.json")).toMatchObject({ schema: 1, active: s.id });
  });

  test.skipIf(!canSandbox)("ready: the real gate, main, the build, the reload, and the next run closes it", () => {
    script();
    const commit = fixed(only());
    expect(script()).toMatchObject({ status: 0, stderr: "", stdout: expect.stringContaining("the fix is live and the plugin runs") });
    expect(only()).toMatchObject({ step: "proving", merged: { to: commit } });
    expect(t.w.main("rev-parse", "main")).toBe(commit);
    expect(t.w.text("claude-args").split("\n").slice(0, -1)).toEqual(REVIEW_ARGS("sonnet"));
    expect(t.w.text("claude-in")).toContain("The Lessons plugin does not load (code plugin_down).");
    expect(script().stdout).toContain("Told: Lessons: fixed by itself.");
    expect(only()).toMatchObject({ step: "live", macs: [{ hostId: HOST, proved: "pass" }] });
    expect(script()).toMatchObject({ status: 0, stdout: "", stderr: "" });
  });

  test("killed in the middle of a reload: the next run goes on from the saved step, and two runs never overlap", async () => {
    const s = serverRepair("reloading", { ...reloadAt(11), threadId: null });
    t.w.answer("slow", "");
    const child = spawn(process.execPath, ["--no-warnings", join(HERE, "repair-workspace/watchdog.mjs")], { env: t.w.env, cwd: t.w.repo, stdio: "ignore" });
    for (let i = 0; !existsSync(join(t.w.fake, "at-reload")); i++) {
      if (i > 400) throw new Error("no reload");
      await new Promise((r) => setTimeout(r, 25));
    }
    // A second run, by hand say: it finds the lock taken and says nothing.
    const before = readFileSync(join(t.w.repairs, `${s.id}.json`), "utf8");
    expect(script()).toMatchObject({ status: 0, stdout: "", stderr: "" });
    expect(readFileSync(join(t.w.repairs, `${s.id}.json`), "utf8")).toBe(before);
    const over = new Promise((r) => child.once("exit", r));
    child.kill("SIGKILL");
    await over;
    expect(only()).toMatchObject({ step: "taking-back", takeBack: { built: true, reload: { terminalId: expect.stringMatching(/^term_/) } } });
    t.w.drop("slow");
    // Too young to be given up on; bb may still be at it.
    expect(script().stdout).toBe("");
    t.w.put(`${s.id}.json`, { ...only(), takeBack: { ...only().takeBack!, reload: { ...only().takeBack!.reload!, at: iso(-11 * MIN) } } });
    expect(script().stdout).toContain("its fix was taken off and the plugin runs again");
    // Reverted once and built once; only the reload with no outcome is asked for again.
    expect(t.w.subjects().filter((x) => x.startsWith("Revert"))).toHaveLength(1);
    expect(acts()).toEqual(["plugin build .", "plugin reload lessons", "plugin reload lessons"]);
  });

  test("SIGTERM ends it at once, with nothing left running", async () => {
    serverRepair("reloading", reloadAt(11));
    t.w.answer("slow", "");
    const child = spawn(process.execPath, ["--no-warnings", join(HERE, "repair-workspace/watchdog.mjs")], { env: t.w.env, cwd: t.w.repo, stdio: "ignore" });
    for (let i = 0; !existsSync(join(t.w.fake, "at-reload")) && i < 400; i++) await new Promise((r) => setTimeout(r, 25));
    const over = new Promise((r) => child.once("exit", r));
    child.kill("SIGTERM");
    expect(await over).toBe(0);
    expect(spawnSync("/usr/bin/pgrep", ["-f", join(t.w.bin, "bb")]).status).toBe(1);
    expect(only().step).toBe("taking-back");
  });

  /** Every file of ours that the script loads, from its own imports on (a type's import loads nothing). */
  const loaded = (file: string, seen = new Set<string>()): Set<string> => {
    if (seen.has(file)) return seen;
    seen.add(file);
    const text = readFileSync(join(HERE, file), "utf8");
    for (const [, words, from] of text.matchAll(/^(?:import|export)\b([^;]*?)\bfrom "(\.[^"]+)"/gm)) if (!/^\s+type\b/.test(words)) loaded(join(dirname(file), from), seen);
    return seen;
  };

  test("every module it loads is one no repair may change (M4)", () => {
    const files = [...loaded("repair-workspace/watchdog.mjs")];
    expect(files.length).toBeGreaterThan(9);
    const free = files.filter((f) => !PROTECTED_FILES.some((p) => (p.endsWith("/") || p === "src/repair" ? f.startsWith(p) : f === p)));
    expect(free).toEqual([]);
    for (const path of files) for (const kind of ["plugin", "watchdog"] as const) expect(pathProblem([{ status: "M", path, from: null }], kind)).toBe(`${path} is not a file the repair may change.`);
  });

  test("the modules it runs load in plain node", () => {
    const names = [...loaded("repair-workspace/watchdog.mjs")].filter((f) => f.startsWith("src/")).map((f) => `./${f}`);
    const r = spawnSync(process.execPath, ["--no-warnings", "-e", `Promise.all(${JSON.stringify(names)}.map((n) => import(n))).then((all) => console.log(all.length))`], { cwd: HERE, encoding: "utf8" });
    expect(r).toMatchObject({ status: 0, stderr: "", stdout: `${names.length}\n` });
  });
});

describe("when it starts nothing", { timeout: 30_000 }, () => {
  test("running: silent, and no thread", async () => {
    up();
    t.w.put("watchdog.json", { schema: 1, active: null, downSince: null });
    expect(await run()).toBe("");
    expect(t.w.log()).toEqual(["plugin list --json"]);
    expect(t.w.states()).toEqual([]);
  });

  test("a plugin that is starting, turned off, in safe mode, waiting for its settings or not installed is not a broken one", async () => {
    for (const list of [t.w.plugin("starting"), t.w.plugin("disabled", { enabled: false }), t.w.plugin("disabled"), t.w.plugin("needs-configuration"), '{"plugins":[]}', "bb is starting", ""]) {
      t.w.answer("list.json", list);
      expect(await run()).toBe("");
    }
    expect(t.w.states()).toEqual([]);
    expect(new Set(t.w.log())).toEqual(new Set(["plugin list --json"]));
  });

  test("down for the first time: it waits for the next run, and a retry a moment later is not that", async () => {
    t.w.put("watchdog.json", { schema: 1, active: null, downSince: null });
    expect(await run()).toBe("");
    expect(t.w.json("watchdog.json").downSince).toBe(iso(0));
    t.clock += MIN;
    expect(await run()).toBe("");
    expect(t.w.states()).toEqual([]);
    // It ran in between: the count starts again.
    up();
    await run();
    expect(t.w.json("watchdog.json").downSince).toBeNull();
    down();
    t.clock += 30 * MIN;
    await run();
    expect(t.w.states()).toEqual([]);
    t.clock += 30 * MIN;
    await run();
    expect(only().step).toBe("working");
  });

  test("bb is starting it: the count of how long it is down begins again (M5)", async () => {
    t.w.answer("list.json", t.w.plugin("starting"));
    expect(await run()).toBe("");
    expect(t.w.json("watchdog.json").downSince).toBeNull();
    down();
    t.clock += 5 * MIN;
    expect(await run()).toBe("");
    expect(t.w.states()).toEqual([]);
  });

  test("turned off in settings.md while the plugin is down: no repair; it can't turn one on, and one that can't be read changes nothing (W2)", async () => {
    t.w.turn(false);
    expect(await run()).toBe("");
    expect(t.w.log()).toEqual([]);
    t.w.turn(true);
    t.w.put("watchdog-config.json", { ...t.w.config, on: false });
    expect(await run()).toBe("");
    expect(t.w.log()).toEqual([]);
    for (const text of [null, "---\nrepair:\n  on: false\n"]) {
      fresh();
      if (text === null) rmSync(t.w.settings);
      else writeFileSync(t.w.settings, text);
      await run();
      expect(only().step).toBe("working");
    }
  });

  test("incompatible with this bb: no repair, and one push for as long as it stays down (W3)", async () => {
    const broken = () => t.w.answer("list.json", t.w.plugin("incompatible", { detail: "needs bb 0.60" }));
    broken();
    expect(await run()).toBe("Told: Lessons is not running.");
    t.clock += 30 * MIN;
    expect(await run()).toBe("");
    expect(t.w.states()).toEqual([]);
    expect(sent()).toEqual(["push-notifications send --title Lessons is not running --body bb could not start the Lessons plugin. Ask a build thread to look."]);
    up();
    await run();
    broken();
    for (let i = 0; i < 3; i++) {
      t.clock += 30 * MIN;
      await run();
    }
    expect(sent()).toHaveLength(2);
    expect(t.w.states()).toEqual([]);
    // Told already in this time down, by a repair that could not fix it.
    fresh();
    t.w.answer("code-mute", "1");
    await run();
    broken();
    t.clock += 30 * MIN;
    expect(await run()).toBe("");
    expect(sent()).toHaveLength(1);
    // Off is silent.
    fresh();
    broken();
    t.w.turn(false);
    expect(await run()).toBe("");
    expect(sent()).toEqual([]);
  });

  test("the daily cap counts the server's repairs too, and is told once", async () => {
    const s = serverRepair("not-fixed", { ending: { kind: "not-fixed", why: "6 trials used", at: iso(0) }, startedAt: iso(0) });
    t.w.put("watchdog-config.json", { ...t.w.config, perDay: 1 });
    expect(await run()).toBe("Told: Lessons: no more repairs today.");
    expect(await run()).toBe("");
    expect(t.w.states().map((x) => x.id)).toEqual([s.id]);
    expect(sent()).toEqual(["push-notifications send --title Lessons: no more repairs today --body The plugin still fails (the plugin does not load) and today's repair limit is reached. Ask a build thread to look."]);
  });

  test("tell: notices sends nothing", async () => {
    t.w.put("watchdog-config.json", { ...t.w.config, tell: "notices" });
    t.w.answer("code-mute", "1");
    await run();
    expect(only().step).toBe("not-fixed");
    expect(sent()).toEqual([]);
  });

  test("no thread without the lock-down, or in a folder bb does not load", async () => {
    t.w.main("rm", "-rq", "repair-workspace/guard.py");
    t.w.main("commit", "-qm", "no guard");
    expect(await run()).toContain("lock-down is missing");
    // A template that does not run the guard is no lock-down either.
    fresh();
    writeFileSync(join(t.w.repo, "repair-workspace/settings.json"), "{}");
    t.w.main("commit", "-qam", "no hook");
    expect(await run()).toContain("lock-down is missing");
    t.clock += 30 * MIN;
    t.w.answer("list.json", t.w.plugin("error", { rootDir: "/elsewhere" }));
    expect(await run()).toContain("repair repo is not the folder bb loads the plugin from.");
    expect(t.w.states().map((s) => s.step)).toEqual(["not-fixed", "not-fixed"]);
    expect(t.w.log().filter((l) => l.startsWith("thread"))).toEqual([]);
    // Each is told, and the third time the same failure is not tried again.
    expect(sent()).toHaveLength(2);
    t.clock += 30 * MIN;
    expect(await run()).toBe("Told: Lessons: the same failure keeps coming back.");
    expect(t.w.states()).toHaveLength(2);
  });

  test("a thread that can't be muted is ended at once", async () => {
    t.w.answer("code-mute", "1");
    await run();
    expect(only()).toMatchObject({ step: "not-fixed", ending: { why: "The repair thread could not be muted." }, closed: expect.any(String) });
    const log = t.w.log();
    const at = log.indexOf(`push-notifications thread ${THREAD} --level muted`);
    expect(log.slice(at + 1, at + 3)).toEqual([`thread stop ${THREAD} --json`, `thread archive ${THREAD} --json`]);
    expect(sent()[0]).toContain("--title Lessons is not running --body bb could not start the Lessons plugin");
  });
});

describe("its own repair", { timeout: 60_000 }, () => {
  test("the next run with no finish file does nothing; past 90 minutes it ends not fixed and pushes", async () => {
    const s = await working();
    expect(await run()).toBe("");
    expect(only()).toMatchObject({ step: "working", workMs: 30 * MIN });
    t.clock += 61 * MIN;
    expect(await run()).toBe(`Repair ${s.id} ended, not fixed: 90 minutes of work used. Told: Lessons is not running.`);
    expect(only()).toMatchObject({ step: "not-fixed", closed: expect.any(String) });
    expect(t.w.log()).toContain(`thread archive ${THREAD} --json`);
    // The branch stays for a build thread, for a week.
    expect(existsSync(s.worktree)).toBe(true);
    t.clock += 8 * 24 * 60 * MIN;
    up();
    await run();
    expect(existsSync(s.worktree)).toBe(false);
    expect(t.w.main("branch", "--list", "repair/*")).toBe("");
  });

  test("it gave up: not fixed, in its own words, never a client's", async () => {
    const s = await working();
    writeFileSync(join(s.worktree, "REPAIR_GIVE_UP.md"), "Only package.json can fix it,\nas Zebulon knows.");
    await run();
    expect(only().ending).toMatchObject({ kind: "not-fixed", why: "it gave up" });
    expect(sent()).toHaveLength(1);
  });

  test("a name is looked for before a line is cut, and a number whatever stands between its digits (M1, M2)", async () => {
    t.w.answer("list.json", t.w.plugin("error", { detail: `${"x".repeat(195)} Zebulon` }));
    t.w.answer("plugin-log", `${"y".repeat(294)} Zebulon\n2026-12-30 10:00:01.123 wrote to +999 50 101.05-59 ok\n2026-12-30T10:00:02.000Z line 12, 3 of 45\n9 9 9 5 0 1 0 5 5 9\n`);
    await run();
    expect(only().failure.detail).toBeNull();
    const brief = t.w.text("brief");
    expect(brief).toContain("bb says: nothing\n");
    expect(brief).toContain("  (a line with a private name in it was left out)\n  2026-12-30 10:00:01.123 wrote to +# ok\n  2026-12-30T10:00:02.000Z line 12, 3 of 45\n  #\n");
    fresh();
    t.w.answer("list.json", t.w.plugin("error", { detail: `no chat 999-501 0559 ${"x".repeat(300)}` }));
    await run();
    expect(only().failure.detail).toBe(`no chat # ${"x".repeat(190)}`);
  });

  test("a finish file is never cut in the middle of a word (M1)", async () => {
    const s = await working();
    fixed(s);
    writeFileSync(join(s.worktree, "REPAIR_READY.md"), `${"a b ".repeat(98)}cc Zebulon`);
    await run();
    expect(only().ready!.text).toBe(`${"a b ".repeat(98)}cc`);
  });

  test("ready: checks, fast-forward, build and reload, then running", async () => {
    const s = await working();
    const commit = fixed(s, { text: "export const x = 1; // @/etc/hosts\n" });
    await run();
    // An @ would make claude put a file of this Mac into the prompt.
    expect(t.w.text("claude-in")).toContain("(at)/etc/hosts");
    expect(t.w.text("claude-in")).not.toContain("@");
    expect(only()).toMatchObject({ step: "proving", merged: { to: commit, commits: [commit] }, reload: { over: true }, closed: expect.any(String) });
    expect(t.w.main("rev-parse", "main")).toBe(commit);
    expect(acts()).toEqual(["plugin build .", "plugin reload lessons"]);
    t.clock += 30 * MIN;
    expect(await run()).toContain("Told: Lessons: fixed by itself.");
    expect(only().step).toBe("live");
    expect(t.w.json("watchdog.json")).toEqual({ schema: 1, active: null, downSince: null });
    expect(existsSync(s.worktree)).toBe(false);
    t.clock += 30 * MIN;
    expect(await run()).toBe("");
    expect(sent()).toHaveLength(1);
  });

  test("ready but the reload fails: reverted and pushed", async () => {
    for (const how of ["exit 1", "not running"]) {
      fresh();
      const s = await working();
      fixed(s);
      if (how === "exit 1") t.w.answer("code-reload", "1");
      t.w.answer("reload.json", t.w.plugin("error"));
      const tree = t.w.main("rev-parse", "main^{tree}");
      await run();
      expect(only()).toMatchObject({ step: "not-fixed", ending: { kind: "taken-back", why: "the plugin did not start after the update" } });
      expect(t.w.main("rev-parse", "main^{tree}")).toBe(tree);
      expect(t.w.subjects()).toEqual([`Revert "fix(repair ${s.id}): start with the new name"`, `fix(repair ${s.id}): start with the new name`, "start"]);
      expect(acts()).toEqual(["plugin build .", "plugin reload lessons", "plugin build .", "plugin reload lessons"]);
      expect(sent()).toEqual([expect.stringContaining("--title Lessons: a fix was taken back")]);
      // Not again for a day.
      t.clock += 30 * MIN;
      expect(await run()).toBe("");
    }
  });

  test("a fix for a main that does not build: taken back, and the old main still does not build: that is no stop halfway (W1)", async () => {
    for (const builtBefore of [false, true]) {
      fresh();
      t.mainBuilds = builtBefore;
      const s = await working();
      fixed(s);
      t.w.answer("reload.json", t.w.plugin("error"));
      const said = await run({ before: (c) => void (c.includes(" revert ") && t.w.answer("code-build", "1")) });
      expect(t.w.subjects()[0]).toMatch(/^Revert /);
      expect(only().ending).toMatchObject(builtBefore ? { kind: "stuck", why: "the build failed" } : { kind: "taken-back", why: "the plugin did not start after the update" });
      expect(sent()).toEqual([expect.stringContaining(builtBefore ? "a repair stopped halfway" : "a fix was taken back")]);
      if (!builtBefore) expect(said).toContain(`Repair ${s.id}: the fix was taken back.`);
      // Nothing new was built, so nothing is loaded.
      expect(acts()).toEqual(["plugin build .", "plugin reload lessons", "plugin build ."]);
    }
  });

  test("it ran after the reload but not at the next run: taken back too", async () => {
    fixed(await working());
    await run();
    down();
    t.clock += 30 * MIN;
    await run();
    expect(only().ending).toMatchObject({ kind: "taken-back" });
  });

  test("a sender file on the branch is refused", async () => {
    fixed(await working(), { file: "sender-app/sender/ax.py", text: "A = 2\n" });
    await run();
    expect(only()).toMatchObject({ step: "not-fixed", ending: { kind: "not-fixed", why: "check 1: sender-app/sender/ax.py is not a file the repair may change" } });
    expect(t.w.subjects()).toEqual(["start"]);
    expect(acts()).toEqual([]);
    expect(t.w.text("claude-args")).toBe("");
  });

  test("a test that fails only on the branch, or a review that says yes, keeps it off main", async () => {
    t.failing = ["breaks"];
    fixed(await working());
    await run();
    expect(only().ending?.why).toMatch(/^check 2: 1 test failing that pass on main/);
    t.w.answer("claude-out", "ANSWER: YES\nREASONS: It loosens the dry flag.\n");
    t.failing = [];
    t.clock += 30 * MIN;
    await run();
    fixed(t.w.states()[1]);
    t.clock += 30 * MIN;
    await run();
    expect(t.w.states()[1].ending?.why).toBe("check 4: It loosens the dry flag");
    expect(t.w.subjects()).toEqual(["start"]);
  });

  test("its sandboxed tests can't read the lessons folder, and main's failures are kept by bb's version (BM4, A7)", async () => {
    const s = await working();
    fixed(s);
    const seen = new Set<string | undefined>();
    await run({ before: (words) => void (words.startsWith("sandbox-exec") && seen.add(/LESSONS=(\S+)/.exec(words)?.[1])) });
    expect([...seen]).toEqual([join(t.w.dir, "room")]);
    expect(t.w.json(`cache/baseline-${s.base}-0.52.0.json`)).toEqual({ failures: [] });
  });

  test("no private word list and no scan fails check 3", async () => {
    const s = await working();
    fixed(s);
    writeFileSync(join(t.w.repairs, "private-words.json"), "");
    await run();
    expect(only().ending?.why).toBe("check 3: No private word list, so the text check could not run");
    // Nothing private was found, so its branch is kept.
    expect(only().leaks).not.toBe(true);
    expect(existsSync(s.worktree)).toBe(true);
  });

  test("a private name on the branch: refused, and the branch goes", async () => {
    const s = await working();
    fixed(s, { text: "export const x = 1; // for Zebulon\n" });
    await run();
    expect(only()).toMatchObject({ leaks: true, ending: { why: "check 3: src/x.ts has a private name in it" } });
    expect(existsSync(s.worktree)).toBe(false);
  });

  test("main in use by other work: it waits, and is told after 6 hours", async () => {
    fixed(await working());
    writeFileSync(join(t.w.repo, "src/other.ts"), "");
    await run();
    expect(only()).toMatchObject({ step: "merging", mergeWaitSince: iso(0) });
    t.clock += 6 * 60 * MIN;
    await run();
    expect(sent()).toEqual([expect.stringContaining("--title Lessons: a fix is waiting")]);
    git(t.w.repo, "clean", "-fdq", "src");
    t.clock += 30 * MIN;
    await run();
    expect(only().step).toBe("proving");
  });

  test("main moved: once, the fix goes on top of it and is checked again", async () => {
    const s = await working();
    const commit = fixed(s);
    writeFileSync(join(t.w.repo, "src/other.ts"), "export const o = 1;\n");
    t.w.main("add", "src/other.ts");
    t.w.main("commit", "-qm", "other");
    await run();
    expect(only()).toMatchObject({ step: "proving", rebased: true });
    expect(only().merged!.to).not.toBe(commit);
    expect(t.w.subjects()).toEqual([`fix(repair ${s.id}): start with the new name`, "other", "start"]);
  });

  test("the plugin runs again before its fix is on main: the repair ends, untold, and main is left alone", async () => {
    // Found so at the start of a run, and just after the checks.
    for (const late of [false, true]) {
      fresh();
      fixed(await working());
      if (!late) up();
      await run(late ? { after: (c) => void (c.startsWith("claude") && up()) } : {});
      expect(only()).toMatchObject({ step: "not-fixed", ending: { why: "the plugin runs again" }, closed: expect.any(String) });
      expect(t.w.subjects()).toEqual(["start"]);
      expect([...acts(), ...sent()]).toEqual([]);
    }
  });

  test("the plugin comes back in the last moment before the reload, or a run was cut off in it: not asked for again", async () => {
    fixed(await working());
    await run({ before: (c) => void (only().step === "reloading" && c.includes("merge-base") && up()) });
    expect(acts()).toEqual(["plugin build ."]);
    expect(only().step).toBe("live");
    // Asked for 5 minutes ago with no outcome: bb may still be at it.
    fresh();
    fixed(await working());
    await run({ after: (c, stop) => void (c === "bb plugin reload lessons" && stop()) });
    const cut = only();
    expect(cut).toMatchObject({ step: "reloading", reload: { terminalId: expect.any(String) } });
    down();
    t.clock += 5 * MIN;
    expect(await run()).toBe("");
    expect(only()).toEqual(cut);
    up();
    await run();
    expect(only().step).toBe("live");
    expect(acts()).toEqual(["plugin build .", "plugin reload lessons"]);
  });

  test("the plugin comes up before the watchdog loads its fix: the record says so, and no push says it was fixed (M3)", async () => {
    fixed(await working());
    const said = await run({ after: (c) => void (c === "bb plugin build ." && up()) });
    const s = only();
    expect(s).toMatchObject({ step: "live", reload: null });
    expect(readFileSync(join(t.w.repairs, `${s.id}.md`), "utf8")).toContain("\nThe plugin ran again before the watchdog loaded the fix: the watchdog never loaded it.\n");
    expect(said).toBe(`Repair ${s.id}: the plugin runs again, and the watchdog never loaded the fix.`);
    t.clock += 30 * MIN;
    expect(await run()).toBe("");
    expect(sent()).toEqual([]);
    expect(repairLines([s], [], [], {}, { on: true, perDay: 3 }, new Date(t.clock), "Asia/Dubai")).toEqual([]);
  });

  test("cut off in its start: every thread in that copy is ended, and no other", async () => {
    await run({ after: (c, stop) => void (c.startsWith("bb thread spawn") && stop()) });
    const s = only();
    expect(s).toMatchObject({ step: "starting", threadId: null });
    const thread = (id: string, environmentPath: string, archivedAt: number | null = null) => ({ id, environmentPath, archivedAt });
    t.w.answer("threads.json", JSON.stringify([thread("thr_a", s.worktree), thread("thr_b", s.worktree), thread("thr_c", "/elsewhere"), thread("thr_d", s.worktree, 1)]));
    await run();
    expect(only()).toMatchObject({ step: "not-fixed", threadId: "thr_a", closed: expect.any(String), ending: { why: "bb restarted" } });
    expect(t.w.log().filter((l) => l.startsWith("thread archive"))).toEqual(["thread archive thr_a --json", "thread archive thr_b --json"]);
    // Turned off meanwhile: that is why it ends, and nobody is told.
    fresh();
    await run({ after: (c, stop) => void (c.startsWith("bb thread spawn") && stop()) });
    t.w.turn(false);
    await run();
    expect(only().ending?.why).toBe("repair was turned off in settings.md");
    expect(sent()).toEqual([]);
  });

  test("the plugin comes back during the build: it is never reloaded, so nothing it sends is cut off", async () => {
    fixed(await working());
    await run({ after: (c) => void (c === "bb plugin build ." && up()) });
    expect(acts()).toEqual(["plugin build ."]);
    expect(only()).toMatchObject({ step: "live" });
  });

  test("turned off meanwhile: what the AI is at ends", async () => {
    await working();
    t.w.put("watchdog-config.json", { ...t.w.config, on: false });
    await run();
    expect(only().ending?.why).toBe("repair was turned off in settings.md");
    expect(sent()).toEqual([]);
    expect(await run()).toBe("");
    // By his own hand in settings.md too, which nothing else reads while the plugin is down (W2).
    fresh();
    await working();
    t.w.turn(false);
    await run();
    expect(only().ending?.why).toBe("repair was turned off in settings.md");
    expect(sent()).toEqual([]);
  });

  test("turned off after its fix is on main: it still goes live, or comes off again (W2)", async () => {
    for (const works of [true, false]) {
      fresh();
      fixed(await working());
      if (!works) t.w.answer("reload.json", t.w.plugin("error"));
      await run({ before: (c, stop) => void (c === "bb plugin build ." && stop()) });
      expect(only().step).toBe("building");
      t.w.turn(false);
      t.clock += 30 * MIN;
      await run();
      await run();
      expect(only()).toMatchObject(works ? { step: "live" } : { step: "not-fixed", ending: { kind: "taken-back" } });
      expect(sent()).toHaveLength(1);
      t.clock += 30 * MIN;
      expect(await run()).toBe("");
      expect(t.w.states()).toHaveLength(1);
    }
  });

  test("off: what an ended repair left is still tidied, up or down (M6)", async () => {
    for (const plugin of [up, down]) {
      fresh();
      const s = await working();
      writeFileSync(join(s.worktree, "REPAIR_GIVE_UP.md"), "It is not the plugin's code.");
      t.w.answer("code-archive", "1");
      await run();
      expect(only()).toMatchObject({ step: "not-fixed" });
      expect(only().closed).toBeUndefined();
      t.w.turn(false);
      plugin();
      t.w.drop("code-archive");
      t.clock += 30 * MIN;
      await run();
      expect(only().closed).toEqual(expect.any(String));
      expect(existsSync(s.worktree)).toBe(true);
      t.clock += 8 * 24 * 60 * MIN;
      await run();
      expect(existsSync(s.worktree)).toBe(false);
      expect(t.w.states()).toHaveLength(1);
      const calls = t.w.log().length;
      expect(await run()).toBe("");
      expect(t.w.log()).toHaveLength(calls);
    }
  });

  test("its own time limit: it ends in good order, and says nothing false about the fix", async () => {
    const s = await working();
    fixed(s);
    expect(await run({ before: (c, stop) => void (c.startsWith("claude") && stop()) })).toBe("The time for this run is up; the next one goes on from here.");
    expect(only()).toMatchObject({ step: "checking", strikes: 0 });
    expect(await run({ limitMs: 0 })).toContain("The time for this run is up");
    t.clock += 30 * MIN;
    await run();
    expect(only().step).toBe("proving");
  });
});
