// Going live: the proving runs, and the take-back of a fix that fails them.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { fakes, AIR, PRO, OK, w, okRun, own, start, restart, tick, states, only, put, pushes, cli, health, view, macHealth, broken, writeHealth } from "./helpers/repair-world";
import { ID, SENDER, PLUGIN, main, subjects, tree, upTo, step, airOf, proOf, airInstalls, proInstalls, builds, repairRuns, proofs, passes, fails, canSend, approved, begin, newServer, reloaded, mainMoves } from "./helpers/repair-live-world";

describe("proving and taking back", { timeout: 120_000 }, () => {
  test("a failed install puts the old sender back and takes the fix back", async () => {
    let bad = true;
    w.onTerminal = (t) => {
      if (!t.command.includes("install.py") || !bad) return undefined;
      bad = false;
      return { exitCode: 1, output: "FAILED: x" };
    };
    const before = tree();
    let restores = 0;
    const s = await begin({}, [SENDER]);
    // The first two tries at the restore do not get through: the Air stays held, and the fix is off main meanwhile.
    const own = w.onTerminal;
    w.onTerminal = (t) => (t.command === `test -d lessons-sender-src.prev-repair-${ID}` && ++restores <= 2 ? { exitCode: null, output: "" } : own(t));
    await upTo(() => restores === 2, "the restore");
    expect(only()).toMatchObject({ step: "taking-back", takeBack: { built: true } });
    expect(tree()).toBe(before);
    expect(airOf()).toMatchObject({ installed: false, changing: { what: "restore", why: "install failed on the Mac" } });
    w.macs[PRO].status = { ...OK, locked: true };
    expect(await canSend()).toEqual({ kind: "none", reason: "Updating the sender on the MacBook Air. Try again in a minute." });
    await upTo(() => only().ending !== null, "the end");
    expect(only()).toMatchObject({ step: "not-fixed", ending: { kind: "taken-back", why: "install failed on the Mac" }, merged: { commits: [s.ready!.commit] } });
    expect(airOf().changing).toBeNull();
    expect(tree()).toBe(before);
    // Nothing went on the Pro, so nothing had to come off it.
    expect(proInstalls()).toEqual([]);
    expect(w.terms.filter((t) => t.command.startsWith("diff -r"))).toHaveLength(1);
    expect(await canSend()).toMatchObject({ kind: "send", hostId: AIR });
  });

  test("a new server reads reloading and goes on to proving", async () => {
    await begin({}, [PLUGIN]);
    await reloaded();
    expect(only().step).toBe("proving");
    expect(proofs()).toEqual([]);
    await upTo(() => proofs().length === 1, "the proving run");
    expect(proofs()[0]).toMatchObject({ hostId: AIR, dry: true });
    await upTo(() => repairRuns().length > 0);
    expect(repairRuns()[0]).toMatchObject({ hostId: AIR, why: "repair", outcome: "pass" });
    expect(w.reloads).toHaveLength(1);
  });

  test("a new server does not prove a fix that was reverted meanwhile", async () => {
    const s = await begin({}, [PLUGIN]);
    await upTo(() => w.reloads.length > 0, "the reload");
    main("revert", "--no-edit", s.ready!.commit);
    const head = main("rev-parse", "main");
    await newServer();
    expect(only()).toMatchObject({ step: "taking-back", takeBack: { why: "the plugin did not start after the update" } });
    await upTo(() => w.reloads.length === 2, "the take-back's reload");
    // The revert that was there is the take-back's: no second one.
    expect(main("rev-parse", "main")).toBe(head);
    expect(only().takeBack?.reverted).toBe(head);
    expect(proofs()).toEqual([]);
  });

  test("proving pass on the failing Mac: live, failed mark cleared", async () => {
    await begin({}, [PLUGIN]);
    await reloaded();
    await step("live");
    expect(health().macs[AIR].failed).toBeNull();
    expect((await view()).lines.some((l) => /^Fixed by itself \d\d:\d\d: WhatsApp moved its search box\. Air (proven, Pro not checked yet|and Pro proven)\.$/.test(l.text) && !l.warn)).toBe(true);
    await upTo(() => proOf().proved === "pass", "the Pro's proof");
    expect((await view()).lines.some((l) => l.text.endsWith("Air and Pro proven."))).toBe(true);
    // A quiet fix sends no push.
    for (let i = 0; i < 3; i++) await tick();
    expect(pushes()).toEqual([]);
  });

  test("a fail on the other Mac takes the fix back", async () => {
    w.macs[PRO].result = fails;
    const before = tree();
    const s = await begin();
    await reloaded();
    [w.ran, w.terms] = [[], []];
    await step("taking-back");
    expect(only().takeBack).toMatchObject({ run: { label: "Pro" } });
    await upTo(() => w.reloads.length === 2, "the take-back's reload");
    // New commits after the merged ones, never a rewrite.
    const list = main("log", "--format=%s", `${s.base}..main`).split("\n");
    expect(list).toEqual([`Revert "fix(repair ${ID}): part 0"`, `Revert "fix(repair ${ID}): part 1"`, `fix(repair ${ID}): part 1`, `fix(repair ${ID}): part 0`]);
    expect(tree()).toBe(before);
    expect(builds()).toHaveLength(1);
    expect(w.terms.some((t) => t.command === `rsync -a -c --delete lessons-sender-src.prev-repair-${ID}/ lessons-sender-src/`)).toBe(true);
    expect(proInstalls()).toHaveLength(1);
    const order = w.ran.filter((r) => / revert --no-edit |^bb plugin|install\.py|^reload/.test(r)).map((r) => (r.includes("revert") ? "revert" : r.startsWith("reload") ? "reload" : r.startsWith("bb") ? "build" : "install"));
    // Both commits in one go: main gets both reverts, or none.
    expect(order).toEqual(["revert", "build", "install", "install", "reload"]);
    const proofsBefore = proofs().length;
    await newServer();
    await upTo(() => only().ending !== null, "the end");
    expect(only()).toMatchObject({ step: "not-fixed", ending: { kind: "taken-back" } });
    // One run on the failing Mac to confirm, whatever it says.
    expect(proofs().length).toBe(proofsBefore + 1);
    expect(proofs().sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1)!.hostId).toBe(AIR);
    await upTo(() => pushes().length > 0, "the push");
    // The same failure again before 24 hours starts nothing.
    writeHealth(broken(AIR, "chat_not_found", "open_chat", new Date().toISOString()), macHealth(PRO));
    for (let i = 0; i < 4; i++) await tick();
    expect(states()).toHaveLength(1);
    expect(pushes()).toEqual([{ title: "Lessons: a fix was taken back", body: `The fix for the Air did not work after it went live, so it was undone. Sending from the Air may not work. Ask a build thread to look at repair ${ID}.` }]);
    const lines = (await view()).lines.map((l) => l.text);
    expect(lines).toContain("Repair: a fix for the Air was taken back less than a day ago, so no new repair starts yet.");
  });

  test("the other Mac failing when it was failing before does not take it back", async () => {
    w.macs[PRO].result = fails;
    const s = approved({}, [PLUGIN]);
    put({ ...s, macs: s.macs.map((m) => ({ ...m, passedBefore: false })) });
    writeHealth(broken(AIR), broken(PRO));
    await start();
    await reloaded();
    await upTo(() => proOf().proved === "failed", "the Pro's run");
    await tick();
    expect(only().step).toBe("live");
    expect(subjects()[0]).toBe(`fix(repair ${ID}): part 0`);
  });

  test("a person failure at proving waits and does not take it back", async () => {
    w.macs[PRO].result = { state: "failed", code: "no_accessibility", pressed: false };
    await begin({}, [PLUGIN]);
    await reloaded();
    await upTo(() => repairRuns().some((r) => r.hostId === PRO), "the Pro's run");
    const count = proofs().length;
    for (let i = 0; i < 5; i++) await tick();
    // Not proved, and not asked again each minute.
    expect(proofs()).toHaveLength(count);
    expect([only().step, proOf().proved]).toEqual(["live", null]);
    expect(subjects()[0]).toBe(`fix(repair ${ID}): part 0`);
    w.macs[PRO].result = passes;
    await upTo(() => proOf().proved === "pass", "the next run", 40);
  });

  test("a proving run waits while an app keeps the screen on; one a person came back to is run again, not a failed one", async () => {
    await begin({}, [PLUGIN]);
    for (const m of [AIR, PRO]) w.macs[m].status = { ...OK, screenHeld: true };
    await reloaded();
    for (let i = 0; i < 5; i++) await tick();
    expect([repairRuns(), proofs()]).toEqual([[], []]);
    w.macs[AIR].result = { state: "failed", code: "user_active", pressed: false, fail: { step: "open_chat", code: "ax_blind", detail: null } };
    w.macs[AIR].status = { ...OK };
    await upTo(() => repairRuns().length === 1, "the interrupted run");
    expect(repairRuns()[0]).toMatchObject({ outcome: "interrupted", code: "user_active" });
    for (let i = 0; i < 3; i++) await tick();
    expect([only().step, airOf().proved]).toEqual(["proving", null]);
    w.macs[AIR].result = passes;
    await upTo(() => airOf().proved === "pass", "the next run", 40);
  });

  test("a proving run the plugin itself refuses for an hour is a failed one; a busy or locked Mac is not", async () => {
    await begin({}, [PLUGIN]);
    await reloaded();
    w.macs[PRO].status = { ...OK, locked: true };
    w.onRead = () => {
      w.macs[AIR].status = { ...OK, locked: true };
      throw new Error("the chat could not be read");
    };
    await upTo(() => repairRuns().length === 1, "the refused run");
    expect(repairRuns()[0]).toMatchObject({ outcome: "interrupted", sendId: null });
    expect(only().step).toBe("proving");
    w.onRead = () => {
      throw new Error("the chat could not be read");
    };
    w.macs[AIR].status = { ...OK };
    await step("taking-back", 90);
    expect(airOf().proved).toBe("failed");
  });

  test("reload exit 1 takes the fix back", async () => {
    await begin({}, [PLUGIN]);
    await upTo(() => w.reloads.length === 1, "the reload");
    for (let i = 0; i < 3; i++) await tick();
    expect(only().step).toBe("reloading");
    w.reloadNow = { state: "ended", exitCode: 1 };
    // The take-back's own reload is still at it: it would end at once too, and the repair with it, before it is looked at.
    w.onReload = () => void (w.reloadNow = { state: "running", exitCode: null });
    await upTo(() => w.reloads.length === 2, "the take-back's reload");
    for (let i = 0; i < 2; i++) await tick();
    expect(only()).toMatchObject({ step: "taking-back", takeBack: { why: "the plugin did not start after the update", built: true, reload: { terminalId: w.reloads[1] } } });
    expect(w.reloads[1]).not.toBe(w.reloads[0]);
    expect(builds()).toHaveLength(2);
    expect(subjects()[0]).toBe(`Revert "fix(repair ${ID}): part 0"`);
    // The take-back's reload fails too: stopped, and said.
    w.reloadNow = { state: "ended", exitCode: 1 };
    await step("stuck");
    expect(only().ending).toMatchObject({ kind: "stuck", why: "the plugin did not start after the update" });
  });

  test("a build that fails takes the fix back, and one that fails again stops everything", async () => {
    w.onBuild = () => ({ ...okRun(), code: 1 });
    const before = tree();
    await begin({}, [PLUGIN]);
    await step("stuck");
    expect(only()).toMatchObject({ takeBack: { why: "the build failed", built: false }, ending: { why: "the build failed" } });
    expect(tree()).toBe(before);
    expect(w.reloads).toEqual([]);
  });

  test("a take-back survives its own reload", async () => {
    w.macs[AIR].result = fails;
    await begin();
    await reloaded();
    await upTo(() => w.reloads.length === 2, "the take-back's reload");
    const [head, built] = [main("rev-parse", "main"), builds().length];
    await newServer();
    await upTo(() => only().ending !== null, "the end");
    expect(only().ending?.kind).toBe("taken-back");
    expect([main("rev-parse", "main"), builds().length, w.reloads.length]).toEqual([head, built, 2]);
    expect(proofs()).toHaveLength(2);
  });

  test("a take-back waits for other work on main, and says so after 6 hours by stopping", async () => {
    w.macs[AIR].result = fails;
    await begin({}, [PLUGIN]);
    await reloaded();
    const wip = join(w.repo, "wip.txt");
    writeFileSync(wip, "x");
    const head = main("rev-parse", "main");
    await upTo(() => only().takeBack?.waitSince !== undefined, "the wait");
    for (let i = 0; i < 3; i++) await tick();
    expect([only().step, main("rev-parse", "main"), readFileSync(wip, "utf8")]).toEqual(["taking-back", head, "x"]);
    const s = only();
    put({ ...s, takeBack: { ...s.takeBack!, waitSince: new Date(Date.now() - 6 * 3_600_000).toISOString() } });
    await step("stuck");
    expect(main("rev-parse", "main")).toBe(head);
  });

  /** A take-back that finds a git lock on main, left there by a git that was killed. */
  const locked = async () => {
    const lock = join(w.repo, ".git", "index.lock");
    w.macs[AIR].result = fails;
    await begin({}, [PLUGIN]);
    await reloaded();
    fakes.afterWrite = async (s) => {
      if (s.step !== "taking-back") return;
      fakes.afterWrite = null;
      writeFileSync(lock, "");
    };
    await step("taking-back");
    return lock;
  };

  test("a take-back git keeps refusing stops as stuck after 6 hours, told once; main not clean in between is the same wait (S2)", async () => {
    const lock = await locked();
    const head = main("rev-parse", "main");
    await upTo(() => only().takeBack?.waitSince !== undefined, "the wait", 5);
    const from = only().takeBack!.waitSince;
    const wip = join(w.repo, "wip.txt");
    writeFileSync(wip, "x");
    for (let i = 0; i < 2; i++) await tick();
    rmSync(wip);
    // Nor does a restart start the 6 hours again.
    await restart();
    for (let i = 0; i < 2; i++) await tick();
    expect(only()).toMatchObject({ step: "taking-back", takeBack: { waitSince: from, reverted: null } });
    const s = only();
    put({ ...s, takeBack: { ...s.takeBack!, waitSince: new Date(Date.now() - 6 * 3_600_000).toISOString() } });
    await step("stuck", 3);
    expect(only().ending?.why).toBe("main stayed busy for 6 hours");
    await upTo(() => pushes().length > 0, "the push");
    for (let i = 0; i < 3; i++) await tick();
    expect(pushes()).toEqual([{ title: "Lessons: a repair stopped halfway", body: `Ask a build thread to look at repair ${ID}. No new repair starts until then.` }]);
    expect([main("rev-parse", "main"), existsSync(lock)]).toEqual([head, true]);
  });

  test("the lock gone after some minutes: the take-back goes on (S2)", async () => {
    const lock = await locked();
    await upTo(() => only().takeBack?.waitSince !== undefined, "the wait", 5);
    for (let i = 0; i < 3; i++) await tick();
    expect(only()).toMatchObject({ step: "taking-back", takeBack: { reverted: null } });
    rmSync(lock);
    await upTo(() => only().takeBack!.reverted !== null, "the revert", 3);
    expect(tree()).toBe(tree(only().base));
    expect(only().takeBack!.waitSince).toBeUndefined();
  });

  test("a take-back that fails stops everything as stuck", async () => {
    w.macs[AIR].result = fails;
    await begin({}, [PLUGIN]);
    await reloaded();
    mainMoves(PLUGIN, "export const other = 3;\n");
    main("commit", "-q", "--allow-empty", "-m", "x");
    writeFileSync(join(w.repo, PLUGIN), "export const rewritten = 4;\n");
    main("commit", "-qam", "other: rewritten");
    const head = main("rev-parse", "main");
    await step("stuck");
    await upTo(() => pushes().length > 0, "the push");
    expect(pushes()).toEqual([{ title: "Lessons: a repair stopped halfway", body: `Ask a build thread to look at repair ${ID}. No new repair starts until then.` }]);
    // Main is as the other thread left it, with no half revert.
    expect([main("rev-parse", "main"), main("status", "--porcelain")]).toEqual([head, ""]);
    expect(only().ending?.why).toMatch(/^The take-back did not apply cleanly/);
    writeHealth(broken(AIR, "no_result", "send", new Date().toISOString()), macHealth(PRO));
    for (let i = 0; i < 3; i++) await tick();
    expect(states()).toHaveLength(1);
    expect((await cli(["clear", ID])).stdout).toBe(`Repair ${ID} cleared.`);
    await upTo(() => states().length === 2, "the next repair");
  });

  test("a plugin-only change has no trial; proving is its trial", async () => {
    await begin({}, [PLUGIN]);
    await reloaded();
    await upTo(() => proOf().proved === "pass", "both proofs");
    expect([airInstalls(), proInstalls(), only().trials]).toEqual([[], [], []]);
  });

  test("a take-back puts a Mac back while it is in use, held until it is done", async () => {
    w.macs[AIR].result = fails;
    await begin({}, [SENDER]);
    let tries = 0;
    w.onStatus = () => {
      if (only().step === "taking-back" && tries === 0) w.macs[AIR].status = { ...OK, idleSeconds: 5 };
    };
    w.onTerminal = (t) => (t.command === `test -d lessons-sender-src.prev-repair-${ID}` && ++tries <= 2 ? { exitCode: null, output: "" } : undefined);
    await upTo(() => tries === 2, "the first tries");
    expect(only().takeBack?.restored).toEqual([PRO]);
    w.macs[PRO].status = { ...OK, locked: true };
    w.macs[AIR].status = { ...OK };
    w.onStatus = () => undefined;
    expect(await canSend()).toEqual({ kind: "none", reason: "Updating the sender on the MacBook Air. Try again in a minute." });
    w.macs[AIR].result = passes;
    await upTo(() => only().ending !== null, "the end");
    expect(await canSend()).toMatchObject({ kind: "send", hostId: AIR });
  });
});
