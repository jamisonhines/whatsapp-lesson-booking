// What a repair waits for: a run's end is told to the thread, a Mac that never comes free has a day, and an old sender
// that can't go back can be let go of by hand.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { AIR, PRO, OK, THREAD, TESTING, repairsFolder, w, start, restart, macHealth, writeHealth, tick, until, ticksUntil, only, put, old, putOld, pushes, told, news, cli, ai, view, working, fix, trialOf, trialDone, lastTrial } from "./helpers/repair-world";
import { ID, SENDER, PLUGIN, upTo, step, airOf, fails, canSend, begin } from "./helpers/repair-live-world";

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const locked = { ...OK, locked: true };
/** Each `rsync` that puts an old tree back on the Air fails, while `away.now`. */
const away = { now: true };
const noWayBack = () => {
  away.now = true;
  w.onTerminal = (t) => (away.now && t.command.startsWith("rsync -a -c --delete lessons-sender-src.prev-repair-") ? { exitCode: 1, output: "" } : undefined);
};
const restoreTries = () => w.terms.filter((t) => t.command.startsWith("rsync -a -c --delete lessons-sender-src.prev-repair-")).length;

describe("the end of a run is told to the thread (A2)", { timeout: 60_000 }, () => {
  test("a trial's and a test run's, once each, and its reminder starts again", async () => {
    await working();
    put({ ...only(), reminded: true, idleSince: ago(1000) });
    await ai("try", "air");
    await trialDone();
    await until(() => news().length === 1, "the message");
    expect(news()).toEqual([`Trial ${lastTrial().id} is done. Read it with: bb lessons repair result ${lastTrial().id}`]);
    await until(() => only().toTell?.length === 0, "told");
    expect(only().reminded).toBe(false);
    await ai("test");
    await ticksUntil(() => only().tests[0].state === "done", "the test run");
    await until(() => news().length === 2, "the message");
    expect(news()[1]).toBe(`Test run ${only().tests[0].id} is done. Read it with: bb lessons repair result ${only().tests[0].id}`);
    for (let i = 0; i < 3; i++) await tick();
    expect(news()).toHaveLength(2);
    expect(told()).toEqual([]);
  });

  test("one not told yet is told after a restart, and one that did not get through is tried again; the thread is not idle meanwhile", async () => {
    await working();
    w.thread.status = "idle";
    put({ ...only(), trials: [trialOf({ state: "done", installed: false, end: { outcome: "pass", code: "dry_stop", step: null, detail: null } })], toTell: ["taaaaaaaaaaaa"] });
    let tries = 0;
    await w.fake.harness.lifecycle.dispose();
    await start();
    const { stub } = w.fake.harness.inspection.sdk;
    stub("threads.send", async () => {
      tries++;
      throw new Error("bb is busy");
    });
    await ticksUntil(() => tries >= 2, "two tries");
    expect(only()).toMatchObject({ toTell: ["taaaaaaaaaaaa"], reminded: false });
    const said: string[] = [];
    stub("threads.send", async (a: { input: { text: string }[] }) => {
      said.push(a.input[0].text);
      w.thread.status = "active";
      return { ok: true };
    });
    await ticksUntil(() => only().toTell?.length === 0, "told");
    expect(said).toEqual(["Trial taaaaaaaaaaaa is done. Read it with: bb lessons repair result taaaaaaaaaaaa"]);
  });
});

describe("a Mac that never comes free (A3)", { timeout: 60_000 }, () => {
  const notReady = (i: number) => trialOf({ id: `taaaaaaaaaaa${"abcdefg"[i]}`, state: "done", installed: false, end: { outcome: "interrupted", code: "not_ready", step: null, detail: null }, endedAt: ago(0) });
  test("its trials are not counted; a day after the start the repair ends, and says why", async () => {
    await working();
    put({ ...only(), trials: Array.from({ length: 7 }, (_, i) => notReady(i)) });
    await tick();
    expect(only().step).toBe("working");
    expect((await cli([])).stdout).toContain("Trials 0 of 6.");
    w.macs[AIR].status = locked;
    expect((await ai("try", "air")).exitCode).toBe(0);
    await ticksUntil(() => lastTrial().waitWhy !== null, "the wait");
    expect(only().step).toBe("working");
    put({ ...only(), startedAt: ago(24 * HOUR) });
    await ticksUntil(() => only().step === "not-fixed", "the end", 3);
    expect(only().ending).toMatchObject({ kind: "not-fixed", why: "the Air was not free", notFree: true });
    expect((await cli([])).stdout).toContain(": the Air was not free.");
  });
});

describe("`clear` for an old sender that can't go back (A5, BI5)", { timeout: 120_000 }, () => {
  test("a trial's: refused until it is overdue and from its own thread; then the Mac can send, and the restore is still tried", async () => {
    const s = await working();
    fix(s);
    noWayBack();
    await ai("try", "air");
    await ticksUntil(() => lastTrial()?.restoreSince != null, "a failed restore");
    expect((await cli(["clear", s.id])).stderr).toBe(`Repair ${s.id} is not stopped halfway.`);
    put({ ...only(), trials: [{ ...lastTrial(), restoreSince: ago(31 * 60_000) }] });
    expect((await cli(["clear", s.id], THREAD)).stderr).toBe("bb lessons repair clear can't be run by the repair itself.");
    await ticksUntil(() => pushes().some((p) => p.title.includes("test sender")), "the push");
    const answer = await cli(["clear", s.id]);
    expect(answer.stdout).toBe(`Repair ${s.id} cleared. The test sender may still be on the Air. The old one is still put back as soon as that works.`);
    expect(only()).toMatchObject({ step: "not-fixed", ending: { why: "cleared by hand" }, trials: [{ state: "restoring", cleared: true }] });
    // Held only while a try is under way.
    await until(() => lastTrial().now !== true, "the end of a try");
    expect(await canSend()).toMatchObject({ kind: "send", hostId: AIR });
    const [tries, told1] = [restoreTries(), pushes().length];
    await ticksUntil(() => restoreTries() > tries, "the next try");
    expect((await view()).lines.filter((l) => l.text.includes("test version of the sender"))).toEqual([]);
    expect(pushes()).toHaveLength(told1);
    expect((await cli(["clear", s.id])).stderr).toBe(`Repair ${s.id} is not stopped halfway.`);
    away.now = false;
    await ticksUntil(() => lastTrial().state === "done", "the old sender back");
    expect(await canSend()).toMatchObject({ kind: "send", hostId: AIR });
  });

  test("a trial's of a repair that ended before keeps its ending", async () => {
    noWayBack();
    putOld(old("raaaaaaaaaaaa", { trials: [trialOf({ state: "restoring", restoreSince: "2026-12-30T05:00:00.000Z" })] }));
    writeHealth(macHealth(AIR), macHealth(PRO));
    await start();
    await ticksUntil(() => restoreTries() > 0, "a try");
    expect((await cli(["clear", "raaaaaaaaaaaa"])).stdout).toContain("The test sender may still be on the Air.");
    expect(only()).toMatchObject({ ending: { why: "6 trials used" }, trials: [{ cleared: true }] });
  });

  test("a trial's with a command there that may still run: held until that is over (N1)", async () => {
    noWayBack();
    putOld(old("raaaaaaaaaaaa", { trials: [trialOf({ state: "restoring", restoreSince: ago(HOUR) })] }));
    writeFileSync(join(repairsFolder(), "terminals.json"), JSON.stringify([{ hostId: AIR, id: "term_aaaaaaaaaa", at: ago(20 * 60_000) }]));
    w.macs[PRO].status = locked;
    // It does not stop when it is told to.
    w.terminalState = "running";
    writeHealth(macHealth(AIR), macHealth(PRO));
    await start();
    expect((await cli(["clear", "raaaaaaaaaaaa"])).stdout).toContain("The test sender may still be on the Air.");
    expect(await canSend()).toEqual({ kind: "none", reason: TESTING });
    for (let i = 0; i < 3; i++) await tick();
    expect(await canSend()).toEqual({ kind: "none", reason: TESTING });
    expect(restoreTries()).toBe(0);
    w.terminalState = "ended";
    await ticksUntil(() => restoreTries() > 0 && lastTrial().now === false, "the end of the hold");
    expect(await canSend()).toMatchObject({ kind: "send", hostId: AIR });
  });

  test("a take-back's: once main is right the repair ends, and a new one may start", async () => {
    w.macs[AIR].result = fails;
    noWayBack();
    await begin({}, [SENDER]);
    await step("taking-back");
    await upTo(() => only().takeBack!.built, "main's part");
    expect((await cli(["clear", ID])).stderr).toBe(`Repair ${ID} is not stopped halfway.`);
    put({ ...only(), macs: only().macs.map((m) => (m.hostId === AIR ? { ...m, changing: { ...m.changing!, at: ago(31 * 60_000) } } : m)) });
    expect((await cli(["clear", ID])).stdout).toBe(`Repair ${ID} cleared. The fix's sender may still be on the Air. The old one is still put back as soon as that works.`);
    expect(only()).toMatchObject({ step: "not-fixed", ending: { kind: "not-fixed", why: "cleared by hand" } });
    await until(() => airOf().changing?.now !== true, "the end of a try");
    expect(await canSend()).toMatchObject({ kind: "send" });
    away.now = false;
    await upTo(() => airOf().changing === null, "the old sender back");
  });

  test("a take-back's whose main is not right yet: the Mac is let go of, and the repair ends when main is", async () => {
    w.macs[AIR].result = fails;
    noWayBack();
    await begin({}, [SENDER, PLUGIN]);
    await upTo(() => w.reloads.length > 0, "the reload");
    w.reloadNow = { state: "ended", exitCode: 0 };
    await restart();
    await step("taking-back");
    await upTo(() => airOf().changing?.what === "restore" && restoreTries() > 0, "a try");
    put({ ...only(), takeBack: { ...only().takeBack!, reloaded: false }, macs: only().macs.map((m) => (m.hostId === AIR ? { ...m, changing: { ...m.changing!, at: ago(31 * 60_000) } } : m)) });
    expect((await cli(["clear", ID])).stdout).toBe(`The Air can send again as soon as nothing of repair ${ID} runs there. The fix's sender may still be on the Air. The old one is still put back as soon as that works. The fix is still being taken off main; the repair ends after that.`);
    expect(only()).toMatchObject({ step: "taking-back", takeBack: { cleared: true } });
    await upTo(() => w.reloads.length > 1, "the second reload");
    await restart();
    await step("not-fixed");
    expect(only().ending).toMatchObject({ kind: "not-fixed", why: "cleared by hand" });
    expect(airOf().changing).toMatchObject({ what: "restore", cleared: true });
  });
});
