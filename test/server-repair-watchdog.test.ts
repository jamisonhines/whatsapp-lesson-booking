// A repair the watchdog left unfinished, while the plugin's server runs: it blocks every other repair, so the server
// ends an early one after 2 hours, and `bb lessons repair clear` takes any (I1).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { repairLines } from "../src/repair";
import { fileLock, lockPath } from "../src/repair-lock";
import type { RepairState } from "../src/repair-rules";
import { AIR, PRO, broken, cli, failure, git, json, macHealth, old, only, own, pushes, putOld, repairsFolder, start, states, tick, ticksUntil, until, w, writeHealth } from "./helpers/repair-world";
import { approved, ID, main, PLUGIN, subjects } from "./helpers/repair-live-world";

const DOG = "rdddddddddddd";
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
/** One of the watchdog's, as an earlier run of it left it. */
const dog = (step: RepairState["step"], minutes: number, over: Partial<RepairState> = {}) =>
  old(DOG, { kind: "watchdog", step, startedAt: ago(minutes), stepAt: ago(minutes), ending: null, threadId: "thr_dog", failure: { ...failure(PRO), mac: "bb server", label: "plugin", code: "plugin_down", step: null }, macs: [{ hostId: PRO, label: "plugin", failing: true, passedBefore: false, installed: false, proved: null, provingSendId: null }], ...over });
const ends = () => w.threadCalls.filter((c) => !c.startsWith("tell"));
const record = () => readFileSync(join(repairsFolder(), `${DOG}.md`), "utf8");

describe("a watchdog repair left unfinished", { timeout: 60_000 }, () => {
  test("after 2 hours in an early step the server ends it, with its thread, untold; then its own repairs start", async () => {
    const put = dog("working", 118);
    putOld(put);
    writeHealth(broken(AIR, "no_result", "wake"), macHealth(PRO));
    await start();
    await tick();
    expect(only()).toEqual(put);
    await ticksUntil(() => json(`${DOG}.json`).step === "not-fixed", "the end", 4);
    await ticksUntil(() => json(`${DOG}.json`).closed !== undefined, "the thread's end", 2);
    expect(json(`${DOG}.json`)).toMatchObject({ ending: { kind: "not-fixed", why: "the plugin runs again" } });
    expect(ends().slice(0, 2)).toEqual(["stop thr_dog", "archive thr_dog"]);
    expect(record()).toBe("\nThe watchdog did not finish this repair in 2 hours and the plugin runs, so the server ended it.\n");
    await ticksUntil(() => states().some((s) => s.kind === "plugin" && s.step === "working"), "the server's own");
    expect(pushes()).toEqual([]);
    // The page says nothing of it either: the plugin runs.
    expect(repairLines([json(`${DOG}.json`)], [], [], {}, { on: true, perDay: 3 }, new Date(), "Asia/Dubai")).toEqual([]);
  });

  test("one that was starting: the threads in its copy are ended too; one that can't be archived is tried again", async () => {
    putOld(dog("starting", 121, { threadId: null }));
    w.threadList = () => [{ id: "thr_a", environmentPath: join(w.dir, "gone"), archivedAt: null }, { id: "thr_b", environmentPath: "/elsewhere", archivedAt: null }];
    let fail = true;
    w.onArchive = () => {
      if (fail) throw new Error("bb is busy");
    };
    await start();
    await ticksUntil(() => json(`${DOG}.json`).step === "not-fixed", "the end", 2);
    expect(json(`${DOG}.json`)).toMatchObject({ threadId: "thr_a" });
    await tick();
    expect(json(`${DOG}.json`).closed).toBeUndefined();
    fail = false;
    await ticksUntil(() => json(`${DOG}.json`).closed !== undefined, "the thread's end", 3);
    expect(ends().some((c) => c.includes("thr_b"))).toBe(false);
  });

  test("not while the watchdog is at work, and never in a later step", async () => {
    putOld(dog("checking", 121));
    const watchdog = fileLock(lockPath(own(), "drive"));
    watchdog.enter();
    await start();
    for (let i = 0; i < 2; i++) await tick();
    expect(json(`${DOG}.json`).step).toBe("checking");
    watchdog.leave();
    await ticksUntil(() => json(`${DOG}.json`).step === "not-fixed", "the end", 2);
    for (const step of ["merging", "building", "reloading", "proving", "taking-back"] as const) {
      putOld(dog(step, 600));
      await tick();
      expect(json(`${DOG}.json`).step).toBe(step);
    }
  });

  test("clear: older than 2 hours, under the lock, never from the thread, and it says what main holds", async () => {
    await start();
    const clear = (threadId?: string) => cli(["clear", DOG], threadId);
    putOld(dog("reloading", 110));
    expect(await clear()).toMatchObject({ exitCode: 1, stderr: `Repair ${DOG} is the watchdog's and began less than 2 hours ago. Try again later.` });
    putOld(dog("reloading", 125));
    const watchdog = fileLock(lockPath(own(), "drive"));
    watchdog.enter();
    expect(await clear()).toMatchObject({ exitCode: 1, stderr: "The watchdog is repairing the plugin. Try again in a few minutes." });
    watchdog.leave();
    expect((await clear("thr_dog")).stderr).toBe("bb lessons repair clear can't be run by the repair itself.");
    expect(json(`${DOG}.json`).step).toBe("reloading");
    // No fix yet.
    expect((await clear()).stdout).toBe(`Repair ${DOG} cleared. Main does not have its fix.`);
    expect(json(`${DOG}.json`)).toMatchObject({ step: "not-fixed", ending: { kind: "not-fixed", why: "cleared by hand" } });
    await until(() => json(`${DOG}.json`).closed !== undefined);
    expect((await clear()).stderr).toBe(`Repair ${DOG} is not stopped halfway.`);
    expect(pushes()).toEqual([]);
  });

  test("clear says that main has the fix, a part of it, or had it", async () => {
    const s = approved({}, [PLUGIN, PLUGIN]);
    const fix = s.ready!.commit;
    const commits = main("rev-list", "--reverse", `${s.base}..${fix}`).split("\n");
    await start();
    const at = (step: RepairState["step"], merged: boolean) =>
      putOld(dog(step, 125, { base: s.base, worktree: s.worktree, branch: `repair/${ID}`, ready: s.ready, changes: s.changes, threadId: null, ...(merged ? { merged: { from: s.base, to: fix, commits }, mergedAt: ago(100) } : {}) }));
    const clear = async () => (await cli(["clear", DOG])).stdout;
    main("branch", "-f", "keep", fix);
    // On main, and cut off before that was written down.
    putOld({ ...s, step: "not-fixed", ending: { kind: "not-fixed", why: "x", at: ago(1) }, closed: ago(1) });
    main("merge", "-q", "--ff-only", fix);
    at("merging", false);
    expect(await clear()).toBe(`Repair ${DOG} cleared. Main has its fix (${fix.slice(0, 7)}).`);
    git(w.repo, "revert", "--no-edit", commits[1]);
    at("taking-back", true);
    expect(await clear()).toBe(`Repair ${DOG} cleared. Main has only a part of its fix.`);
    git(w.repo, "revert", "--no-edit", commits[0]);
    at("taking-back", true);
    expect(await clear()).toBe(`Repair ${DOG} cleared. Main had its fix, and it was taken off again.`);
    expect(subjects()).toHaveLength(5);
    expect(existsSync(s.worktree)).toBe(true);
  });
});
