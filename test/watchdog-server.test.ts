// The watchdog and the repairs of the plugin's server, while that is down.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { fileLock, lockPath } from "../src/repair-lock";
import type { RepairState } from "../src/repair-rules";
import { acts, fresh, iso, MIN, only, reloadAt, run, sent, serverRepair, t } from "./helpers/watchdog-world";

describe("the server's repairs", { timeout: 60_000 }, () => {
  test("a server repair still working is ended before the watchdog starts its own", async () => {
    for (const step of ["starting", "working", "checking", "merging"] as const) {
      fresh();
      const s = serverRepair(step, step === "starting" ? { threadId: null } : {});
      await run();
      const [theirs, mine] = t.w.states();
      expect(theirs).toMatchObject({ id: s.id, step: "not-fixed", ending: { kind: "not-fixed", why: "the plugin stopped loading" } });
      expect(existsSync(s.worktree)).toBe(true);
      expect(mine).toMatchObject({ kind: "watchdog", step: "working" });
      expect(t.w.subjects()).toEqual(["start"]);
    }
  });

  test("not on the first sight of a plugin that is down", async () => {
    t.w.put("watchdog.json", { schema: 1, active: null, downSince: null });
    const s = serverRepair("working");
    await run();
    expect(only()).toEqual(s);
  });

  test("the watchdog leaves a fresh reload alone", async () => {
    const s = serverRepair("reloading", reloadAt(5));
    expect(await run()).toBe("");
    expect(only()).toEqual(s);
    expect(t.w.subjects()).toHaveLength(2);
    // 11 minutes ago: on disk before the revert, then off main, and the plugin runs.
    t.clock += 6 * MIN;
    let atRevert: RepairState | null = null;
    await run({ before: (c) => void (c.includes(" revert ") && (atRevert = only())) });
    expect(atRevert).toMatchObject({ step: "taking-back", takeBack: { why: "the plugin did not start after the update", reverted: null } });
    expect(t.w.subjects()).toHaveLength(3);
    expect(t.w.log()).toContain("terminal close term_old --json");
    expect(acts()).toEqual(["plugin build .", "plugin reload lessons"]);
    expect(sent()).toEqual([expect.stringContaining("--title Lessons: a fix was taken back --body The fix for the Air")]);
    // The plugin runs: the rest is the server's, from this step on.
    expect(only()).toMatchObject({ step: "taking-back", takeBack: { reverted: t.w.main("rev-parse", "main"), built: true, reload: { terminalId: expect.stringMatching(/^term_/) } } });
    const after = only();
    t.clock += 30 * MIN;
    expect(await run()).toBe("");
    expect(only()).toEqual(after);
  });

  test("a take-back that does not help: stopped halfway, and told", async () => {
    t.w.answer("reload.json", t.w.plugin("error"));
    const s = serverRepair("reloading", reloadAt(11));
    await run();
    expect(only()).toMatchObject({ step: "stuck", ending: { kind: "stuck", why: "the plugin did not start after the update" } });
    expect(sent()).toEqual([expect.stringContaining(`--title Lessons: a repair stopped halfway --body Ask a build thread to look at repair ${s.id}.`)]);
    t.clock += 30 * MIN;
    expect(await run()).toBe("");
    expect(t.w.states()).toHaveLength(1);
  });

  test("a build that fails, and main in use for 6 hours, stop it halfway too", async () => {
    t.w.answer("code-build", "1");
    serverRepair("reloading", reloadAt(11));
    await run();
    expect(only().ending?.why).toBe("the build failed");
    fresh();
    serverRepair("reloading", reloadAt(11));
    writeFileSync(join(t.w.repo, "src/other.ts"), "");
    await run();
    expect(only()).toMatchObject({ step: "taking-back", takeBack: { reverted: null, waitSince: iso(0) } });
    t.clock += 6 * 60 * MIN;
    await run();
    expect(only().ending?.why).toBe("main stayed busy for 6 hours");
    expect(acts()).toEqual([]);
  });

  test("a build of the old main that fails: taken back when it did not build before the fix either, else stopped halfway (W1)", async () => {
    for (const failures of [["build"], []]) {
      fresh();
      t.w.answer("code-build", "1");
      const s = serverRepair("reloading", reloadAt(11));
      mkdirSync(join(t.w.repairs, "cache"));
      t.w.put(`cache/baseline-${s.base}-0.52.0.json`, { failures });
      await run();
      expect(only().ending).toMatchObject(failures.length === 0 ? { kind: "stuck", why: "the build failed" } : { kind: "taken-back", why: "the plugin did not start after the update" });
      expect(t.w.subjects()).toHaveLength(3);
      expect(acts()).toEqual(["plugin build ."]);
      expect(sent()).toEqual([expect.stringContaining(failures.length === 0 ? "a repair stopped halfway" : "a fix was taken back")]);
    }
  });

  test("turned off in settings.md: a fix the server was loading or taking off still comes off; the rest waits for the server (W2)", async () => {
    for (const step of ["reloading", "taking-back"] as const) {
      fresh();
      const s = serverRepair(step, reloadAt(11));
      if (step === "taking-back") t.w.put(`${s.id}.json`, { ...s, takeBack: { why: "the test run on the Air failed", reverted: null, built: false, restored: [], reload: null, confirmed: false } });
      t.w.turn(false);
      expect(await run()).toContain("its fix was taken off and the plugin runs again");
      expect(t.w.subjects()).toHaveLength(3);
      expect(sent()).toHaveLength(1);
      t.clock += 30 * MIN;
      expect(await run()).toBe("");
    }
    for (const step of ["working", "building"] as const) {
      fresh();
      const s = serverRepair(step);
      t.w.turn(false);
      expect(await run()).toBe("");
      expect(only()).toEqual(s);
      expect(t.w.states()).toHaveLength(1);
    }
  });

  test("a take-back the server began goes on from its saved step", async () => {
    const s = serverRepair("reloading", reloadAt(40));
    t.w.main("revert", "--no-edit", s.merged!.to);
    const reverted = t.w.main("rev-parse", "main");
    t.w.put(`${s.id}.json`, { ...s, step: "taking-back", takeBack: { why: "the test run on the Air failed", reverted, built: true, restored: [], reload: { terminalId: "term_back", at: iso(-12 * MIN) }, confirmed: false } });
    await run();
    // No second revert, no second build: only the reload that did not take.
    expect(t.w.main("rev-parse", "main")).toBe(reverted);
    expect(acts()).toEqual(["plugin reload lessons"]);
    expect(only()).toMatchObject({ step: "taking-back", takeBack: { why: "the test run on the Air failed", reverted } });
  });

  test("a fix merged but never loaded comes off; the plugin still down is then the watchdog's to repair", async () => {
    t.w.answer("reload.json", t.w.plugin("error"));
    serverRepair("building");
    await run();
    expect(only().ending).toMatchObject({ kind: "taken-back" });
    t.clock += 30 * MIN;
    await run();
    expect(t.w.states()[1]).toMatchObject({ kind: "watchdog", step: "working" });
    // Merged, and cut off before it could be written down.
    fresh();
    const s = serverRepair("merging");
    t.w.main("merge", "-q", "--ff-only", s.ready!.commit);
    await run();
    expect(only()).toMatchObject({ step: "taking-back", merged: { commits: [s.ready!.commit] }, takeBack: { built: true } });
    expect(t.w.subjects()).toHaveLength(3);
  });

  test("a fix the plugin has run with waits for the server, and does not keep the watchdog from its own", async () => {
    const s = serverRepair("proving", { ...reloadAt(100), stepAt: iso(-90 * MIN) });
    t.w.put(`${s.id}.json`, { ...s, reload: { ...s.reload!, over: true } });
    const before = t.w.states().find((x) => x.id === s.id);
    await run();
    expect(t.w.states().find((x) => x.id === s.id)).toEqual(before);
    expect(t.w.states().find((x) => x.kind === "watchdog")?.step).toBe("working");
    // One it never ran with, by the server's own clock, is taken off.
    fresh();
    const other = serverRepair("proving", { ...reloadAt(30) });
    t.w.put(`${other.id}.json`, { ...other, reload: { ...other.reload!, over: true } });
    await run();
    expect(only().step).toBe("taking-back");
    expect(t.w.subjects()).toHaveLength(3);
  });

  test("the server at work holds it off", async () => {
    serverRepair("reloading", reloadAt(11));
    const server = fileLock(lockPath(t.w.ownData, "drive"));
    server.enter();
    const before = only();
    expect(await run()).toBe("");
    expect(only()).toEqual(before);
    server.leave();
    expect(readdirSync(t.w.repairs)).toContain("drive.lock");
  });
});
