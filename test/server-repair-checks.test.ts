// The repair's thread: its test runs, the checks when it says ready, its limits and its end.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { RepairRunners } from "../src/repair-runners";
import { fakes, AIR, THREAD, NO, YES, OK, GIT_ENV, git, w, settingsMd, repairsFolder, start, sleep, tick, ticksUntil, only, put, pushes, told, ai, sends, view, working, fix, lastTrial, trialDone, say, old } from "./helpers/repair-world";

describe("the thread's checks and limits", { timeout: 60_000 }, () => {
  test("test returns a run id at once, runs the sandboxed suite and counts no strike", async () => {
    const s = await working();
    const commit = fix(s);
    w.ran = [];
    w.failing = ["opens the box", "types"];
    const out = await ai("test", "test/x.test.ts");
    const { id } = only().tests[0];
    expect(out.stdout).toBe(`Test run ${id} started on ${commit.slice(0, 7)}. Read it with: bb lessons repair result ${id}`);
    expect(w.ran).not.toContain("sandbox");
    expect((await ai("result", id)).stdout).toBe("running");
    expect((await ai("test", "../x")).exitCode).toBe(1);
    await ticksUntil(() => only().tests[0].state === "done");
    expect((await ai("result", id)).stdout).toBe(`Tests on ${commit.slice(0, 7)}: 2 failing.\ntest/x.test.ts > opens the box\ntest/x.test.ts > types`);
    w.failing = [];
    await ai("test");
    await ticksUntil(() => only().tests[1]?.state === "done");
    expect((await ai("result", only().tests[1].id)).stdout).toBe(`Tests on ${commit.slice(0, 7)}: all passed (and tsc, the sender's tests and the build).`);
    // Another commit before it ran: the answer is about the commit it was asked for.
    await ai("test");
    const later = fix(s);
    let head = "";
    w.onSandbox = (copy) => (head = git(copy, "rev-parse", "HEAD"));
    await ticksUntil(() => only().tests[2]?.state === "done");
    expect([head, later === commit]).toEqual([commit, false]);
    expect((await ai("result", only().tests[2].id)).stdout).toBe(`Tests on ${commit.slice(0, 7)}: all passed (and tsc, the sender's tests and the build).`);
    expect(only()).toMatchObject({ strikes: 0, step: "working" });
    expect(w.reviews).toEqual([]);
  });

  test("the checks and the test runs keep the lessons folder from every sandboxed test, and know bb's version (BM4, A7)", async () => {
    const s = await working();
    const commit = fix(s, { file: "src/x.ts", text: "export const y = 2;\n" });
    const seen = new Set<string | undefined>();
    w.onSandbox = (_copy, args) => seen.add(args.find((a) => a.startsWith("LESSONS=")));
    await ai("test");
    await ticksUntil(() => only().tests[0]?.state === "done");
    expect([...seen]).toEqual([`LESSONS=${w.root}`]);
    await ai("ready", "The search box is found by its place.");
    await ticksUntil(() => only().ready !== null && !["working", "checking"].includes(only().step), "the checks");
    expect([...seen]).toEqual([`LESSONS=${w.root}`]);
    expect(only().reviewed[commit]).toBeDefined();
    expect(existsSync(join(repairsFolder(), "cache", `baseline-${s.base}-0.52.0.json`))).toBe(true);
  });

  test("a test run that check 1 refuses says so, runs nothing and is no strike", async () => {
    const s = await working();
    const commit = fix(s, { file: "sender-app/install.py", text: "# x\n" });
    w.ran = [];
    await ai("test");
    await ticksUntil(() => only().tests[0]?.state === "done");
    expect((await ai("result", only().tests[0].id)).stdout).toBe(`Tests on ${commit.slice(0, 7)}: sender-app/install.py is not a file the repair may change.`);
    expect(w.ran).not.toContain("sandbox");
    expect(only()).toMatchObject({ strikes: 0, step: "working" });
  });

  test("no sandboxed test ever gets the live copy: a planted .git runs nothing outside (C1)", async () => {
    const s = await working();
    fix(s, { file: "src/x.ts", text: "export const y = 2;\n" });
    const [evil, marker] = [join(w.dir, "evil"), join(w.dir, "filter-ran")];
    const got: string[] = [];
    w.onSandbox = (copy) => {
      got.push(copy);
      if (!existsSync(evil)) {
        git(w.dir, "init", "-q", evil);
        execFileSync("git", [`--git-dir=${evil}/.git`, `--work-tree=${copy}`, "add", "src/x.ts"], { cwd: copy, env: GIT_ENV });
        git(evil, "config", "filter.x.clean", `touch ${marker}; cat`);
        mkdirSync(join(evil, ".git", "info"), { recursive: true });
        writeFileSync(join(evil, ".git", "info", "attributes"), "* filter=x\n");
      }
      writeFileSync(join(copy, ".git"), `gitdir: ${evil}/.git\n`);
      writeFileSync(join(copy, "src/x.ts"), readFileSync(join(copy, "src/x.ts"), "utf8").replace("2", "3"));
    };
    await ai("test");
    await ticksUntil(() => only().tests[0].state === "done");
    await ai("ready", "The search box has a new name.");
    for (let i = 0; i < 3; i++) await tick();
    expect(existsSync(marker)).toBe(false);
    expect(got.length).toBeGreaterThan(0);
    expect(got).not.toContain(s.worktree);
  });

  test("ready runs the checks and tells the thread", async () => {
    const s = await working();
    const commit = fix(s, { file: "src/x.ts", text: "export const y = 2;\n" });
    // Other work on main: nothing goes live yet.
    writeFileSync(join(w.repo, "wip.txt"), "x");
    expect((await ai("ready", "short")).stderr).toBe("Say what you fixed and why, in quotes.");
    const out = await ai("ready", "The search box has a new name. The sender now finds it by its place.");
    expect(out.stdout).toBe(`Ready noted for ${commit.slice(0, 7)}. The checks run now; the answer comes to this thread.`);
    expect((await ai("try", "air")).stderr).toContain("checking the fix");
    await ticksUntil(() => told().length === 1);
    // A plugin-only change has no trial: its proving run is one.
    expect(told()).toEqual([`The checks passed for ${commit.slice(0, 7)}. The fix goes live now by the plugin; you are done.`]);
    expect(only()).toMatchObject({ step: "merging", changes: { sender: false, plugin: true, page: false, tests: [] } });
    await tick();
    expect(git(w.repo, "log", "-1", "--format=%s", "main")).toBe("start");
  });

  test("an ended repair's thread gets its last message, is stopped, then archived; a failure is tried again (I6)", async () => {
    const s = await working();
    fix(s, { file: "src/x.ts", text: "export const y = 2;\n" });
    w.answer = YES;
    await ai("ready", "The search box has a new name.");
    await ticksUntil(() => told().length === 1);
    expect(w.threadCalls.filter((c) => !c.startsWith("tell"))).toEqual([]);
    let refusals = 2;
    w.onArchive = () => {
      if (refusals-- > 0) throw new Error("bb is busy");
    };
    await ai("ready", "The search box has a new name.");
    await ticksUntil(() => w.threadCalls.includes(`archive ${THREAD}`), "the archive");
    expect(only().step).toBe("not-fixed");
    const last = w.threadCalls.slice(1);
    expect(last[0]).toBe("tell The checks failed again: It loosens the header proof. The repair ends here as not fixed.");
    expect(last.slice(1)).toEqual([`stop ${THREAD}`, `stop ${THREAD}`, `stop ${THREAD}`, `archive ${THREAD}`]);
    const count = w.threadCalls.length;
    for (let i = 0; i < 3; i++) await tick();
    expect(w.threadCalls).toHaveLength(count);
  });

  test("the thread also ends once its fix is merged, when it gives up and at a limit (I6)", async () => {
    const s = await working();
    fix(s, { file: "src/x.ts", text: "export const y = 2;\n" });
    // Other work on main: the fix waits, and so does its thread, which may still be needed.
    const wip = join(w.repo, "wip.txt");
    writeFileSync(wip, "x");
    await ai("ready", "The search box has a new name.");
    await ticksUntil(() => w.threadCalls.length === 1 && only().mergeWaitSince !== null, "the wait");
    for (let i = 0; i < 3; i++) await tick();
    expect([only().step, w.threadCalls.length]).toEqual(["merging", 1]);
    rmSync(wip);
    await ticksUntil(() => w.threadCalls.length === 3, "the end");
    expect(only().merged).not.toBeNull();
    expect(w.threadCalls[0]).toMatch(/^tell The checks passed for/);
    expect(w.threadCalls.slice(1)).toEqual([`stop ${THREAD}`, `archive ${THREAD}`]);
    for (const end of [() => ai("give-up", "it needs the header check changed"), async () => put({ ...only(), workMs: 90 * 60_000 })]) {
      await w.fake.harness.lifecycle.dispose();
      // A write that server had begun is let finish, or it would put its repair back.
      await sleep(200);
      rmSync(repairsFolder(), { recursive: true });
      w.threadCalls = [];
      await working();
      await end();
      await ticksUntil(() => w.threadCalls.length === 2, "the end");
      expect(only().step).toBe("not-fixed");
      expect(w.threadCalls).toEqual([`stop ${THREAD}`, `archive ${THREAD}`]);
    }
  });

  test("a check failing twice ends the repair", async () => {
    const s = await working();
    const commit = fix(s, { file: "src/x.ts", text: "export const y = 2;\n" });
    w.answer = YES;
    await ai("ready", "The search box has a new name.");
    await ticksUntil(() => told().length === 1);
    expect(told()[0]).toBe(`The checks failed for ${commit.slice(0, 7)}: check 4: It loosens the header proof. You have one more go: fix it and say ready again.`);
    await ai("ready", "The search box has a new name.");
    await ticksUntil(() => only().step === "not-fixed" && pushes().length === 1);
    expect(told()[1]).toBe("The checks failed again: It loosens the header proof. The repair ends here as not fixed.");
    await tick();
    expect(pushes()).toHaveLength(1);
  });

  test("a sender change needs a passed trial of that commit in the last hour", async () => {
    const s = await working();
    fix(s);
    await ai("try", "air");
    await trialDone();
    const commit = fix(s);
    await ai("ready", "The search box has a new name.");
    await ticksUntil(() => told().length === 1);
    expect(told()[0]).toBe(`The checks failed for ${commit.slice(0, 7)}: check 5: no trial of ${commit.slice(0, 7)} passed on the Air in the last hour. You have one more go: fix it and say ready again.`);
    await ai("try", "air");
    await trialDone();
    await ai("ready", "The search box has a new name.");
    await ticksUntil(() => told().length === 2);
    expect(told()[1]).toMatch(/^The checks passed for/);
    expect(only()).toMatchObject({ step: "merging", strikes: 1, changes: { sender: true } });
  });

  test("the check-3 word list comes from the bookings", async () => {
    const s = await working();
    fix(s, { message: `fix(repair ${s.id}): the chat of quist opens` });
    await ai("try", "air");
    await trialDone();
    expect(await say()).toBe(`Trial ${lastTrial().id} on the Air: refused at check 3: a commit message has a private name in it.`);
    expect(w.reviews).toEqual([]);
    // Written like an ordinary word: the record says so, without the word.
    await ai("give-up", "the scan refuses my message");
    expect(only().ending).toMatchObject({ kind: "not-fixed", why: "the scan refuses my message", note: "Check 3 refused a name that may be an ordinary word" });
    expect(JSON.stringify(only()).toLowerCase()).not.toContain("quist");
  });

  test("90 minutes of work ends the repair", async () => {
    await working();
    put({ ...only(), workMs: 88 * 60_000 });
    await ticksUntil(() => only().step === "not-fixed", "the end", 4);
    expect(only()).toMatchObject({ workMs: 90 * 60_000, ending: { why: "90 minutes of work used" } });
  });

  test("a ready that comes while the limits are looked at is not ended by them", async () => {
    const s = await working();
    fix(s, { file: "src/x.ts", text: "export const y = 2;\n" });
    put({ ...only(), workMs: 89 * 60_000 });
    const { gate } = fakes.runners as RepairRunners;
    const { run } = gate;
    let asked = false;
    gate.run = async (cmd, args, o) => {
      const r = await run(cmd, args, o);
      if (!asked && only().workMs >= 90 * 60_000 && args.includes("rev-parse")) {
        asked = true;
        expect((await ai("ready", "The search box has a new name.")).exitCode).toBe(0);
      }
      return r;
    };
    await ticksUntil(() => only().step === "merging" || only().step === "not-fixed", "the end");
    expect(asked).toBe(true);
    expect(only().step).toBe("merging");
  });

  test("turned off in settings.md: a working repair ends without a push, its trial still puts the old sender back; a fix going live goes on", async () => {
    const s = await working();
    fix(s);
    w.macs[AIR].result = { state: "pending", code: null, pressed: null };
    await ai("try", "air");
    await ticksUntil(() => lastTrial().state === "running" && lastTrial().sendId !== null, "the trial's send");
    writeFileSync(join(w.root, "settings.md"), settingsMd("on: false"));
    await ticksUntil(() => only().step === "not-fixed", "the end", 2);
    expect(only().ending).toMatchObject({ kind: "not-fixed", why: "repair was turned off in settings.md" });
    w.macs[AIR].result = { state: "dry", code: "dry_stop", pressed: false };
    await trialDone();
    expect(lastTrial()).toMatchObject({ installed: false });
    expect(w.terms.some((t) => t.command.startsWith("diff -r"))).toBe(true);
    for (let i = 0; i < 3; i++) await tick();
    expect(pushes()).toEqual([]);
    expect(w.threadCalls).toEqual([`stop ${THREAD}`, `archive ${THREAD}`]);
    put({ ...only(), step: "merging", ending: null });
    await tick();
    writeFileSync(join(w.root, "settings.md"), settingsMd("on: true", false));
    await tick();
    expect(only().step).toBe("merging");
    put({ ...only(), step: "checking", ready: null });
    await ticksUntil(() => only().step === "not-fixed", "the end", 2);
  });

  test("a settings.md that can't be read is not off for 30 minutes, then the repair ends", async () => {
    await working();
    writeFileSync(join(w.root, "settings.md"), "---\nformat: [\n---\n");
    for (let i = 0; i < 29; i++) await tick(10);
    expect(only().step).toBe("working");
    await ticksUntil(() => only().step === "not-fixed", "the end", 3);
    expect(only().ending?.why).toBe("settings.md could not be read");
    await tick();
    expect(pushes()).toEqual([]);
  });

  test("an idle thread is reminded once, then ended", async () => {
    await working();
    w.thread.status = "idle";
    await ticksUntil(() => told().length === 1);
    expect(told()).toEqual(["Finish with bb lessons repair ready '...' or bb lessons repair give-up '...'."]);
    // It works again, then stops again: no second reminder, 10 minutes.
    w.thread.status = "active";
    await ticksUntil(() => only().idleSince === null);
    w.thread.status = "idle";
    for (let i = 0; i < 10; i++) await tick();
    expect(only().step).toBe("working");
    await ticksUntil(() => only().step === "not-fixed", "the end", 4);
    expect(only().ending?.why).toBe("the repair stopped without an answer");
    expect(told()).toHaveLength(1);
  });

  test("give-up ends it as not fixed and keeps the branch", async () => {
    const s = await working();
    fix(s);
    // A trial that only waits ends with it.
    w.macs[AIR].status = { ...OK, locked: true };
    await ai("try", "air");
    expect((await ai("give-up", "")).exitCode).toBe(1);
    expect((await ai("give-up", "WhatsApp on the Air is logged out")).stdout).toBe(`Given up. Repair ${s.id} ends as not fixed; your branch is kept for a build thread.`);
    expect(only()).toMatchObject({ step: "not-fixed", ending: { why: "WhatsApp on the Air is logged out" } });
    await trialDone();
    expect(existsSync(s.worktree)).toBe(true);
    expect(git(w.repo, "branch", "--list", `repair/${s.id}`)).toContain(`repair/${s.id}`);
    expect([sends(), w.written]).toEqual([[], ""]);
  });

  test("a long check never stops the answers, and never runs twice", async () => {
    const s = await working();
    fix(s);
    let finish: (v: string) => void = () => undefined;
    w.answer = () => new Promise((r) => (finish = r));
    await ai("try", "air");
    await ticksUntil(() => w.reviews.length === 1);
    for (let i = 0; i < 4; i++) await tick();
    expect(w.reviews).toHaveLength(1);
    expect(await say()).toContain("checking the change");
    expect((await view()).lines.at(-1)).toEqual({ text: "Repairing the Air's sender: testing a fix on the Air. Started 10:01.", warn: false });
    expect(only().workMs).toBeGreaterThanOrEqual(4 * 60_000);
    finish(NO);
    await trialDone();
    expect(await say()).toContain("pass");
  });
});
