// Which Macs a repair holds, what a restart does to that, and Notices.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { RepairState } from "../src/repair";
import { newSendId, textHash, type SendRow } from "../src/sends";
import { fakes, AIR, PRO, TESTING, INSTALLED, OK, w, okRun, own, repairsFolder, start, restart, until, tick, ticksUntil, only, json, ai, health, sends, rows, view, macHealth, broken, writeHealth, working, fix, lastTrial, trialDone, say, failure, old, putOld, trialOf } from "./helpers/repair-world";

describe("holds and Notices", { timeout: 60_000 }, () => {
  /** A repair whose trial has the Air, its result still to come. */
  async function held(): Promise<RepairState> {
    const s = await working();
    fix(s);
    w.macs[AIR].result = { state: "pending", code: null, pressed: null };
    await ai("try", "air");
    await ticksUntil(() => lastTrial().state === "running" && lastTrial().sendId !== null, "the trial's send");
    return s;
  }
  const release = async () => {
    w.macs[AIR].result = { state: "dry", code: "dry_stop", pressed: false };
    await trialDone();
  };

  test("a real Send skips a Mac in a trial", async () => {
    await held();
    const check = async () => ((await w.fake.harness.behavior.callRpc("send_check", { id: "van-2026-12" })) as { available: { kind: string; reason?: string; hostId?: string } }).available;
    expect(await check()).toMatchObject({ kind: "send", hostId: PRO });
    w.macs[PRO].status = { ...OK, locked: true };
    expect(await check()).toEqual({ kind: "none", reason: TESTING });
    await release();
    expect(await check()).toMatchObject({ kind: "send", hostId: AIR });
  });

  test("send-test, a health run and a group make refuse a held Mac", async () => {
    await held();
    const run = (...argv: string[]) => w.fake.harness.behavior.runCli(argv);
    const before = readFileSync(join(own(), "health.json"), "utf8");
    expect(await run("send-test", "van-2026-12", "air")).toMatchObject({ exitCode: 1, stderr: TESTING });
    expect(await run("health", "run", "air")).toMatchObject({ exitCode: 1, stderr: TESTING });
    expect(await run("group", "make-test", "van-2026-12", "air")).toMatchObject({ exitCode: 1, stderr: TESTING });
    expect(readFileSync(join(own(), "health.json"), "utf8")).toBe(before);
    w.macs[PRO].status = { ...OK, locked: true };
    await expect(w.fake.harness.behavior.callRpc("create_start", { booking: "van-2026-12", name: "Test", guests: ["g1"] })).rejects.toThrow(TESTING);
    expect(w.calls.filter((c) => c.method === "create")).toEqual([]);
    // The repair's own trial went through.
    expect(sends()).toHaveLength(1);
    w.macs[PRO].status = { ...OK };
    expect((await run("group", "make-test", "van-2026-12", "pro")).exitCode).toBe(0);
    await release();
  });

  test("the daily check waits while a repair holds the Mac", async () => {
    await held();
    writeHealth({ ...macHealth(AIR), passAt: null, last: null }, macHealth(PRO));
    await ticksUntil(() => health().macs[AIR].waiting !== null);
    expect(health().macs[AIR].waiting?.why).toBe("a repair is testing it");
    expect(sends()).toHaveLength(1);
  });

  test("a hold survives a restart, and a trial cut off is put back", async () => {
    const s = await held();
    await w.fake.harness.lifecycle.dispose();
    const before = w.terms.length;
    // The run on the Mac has not ended: nothing goes back under it.
    await start();
    expect((await w.fake.harness.behavior.runCli(["send-test", "van-2026-12", "air"])).stderr).toBe(TESTING);
    await tick();
    expect(w.terms).toHaveLength(before);
    expect(lastTrial().state).toBe("running");
    await release();
    expect(w.terms.slice(before).some((t) => t.command === `rsync -a -c --delete lessons-sender-src.prev-repair-${s.id}/ lessons-sender-src/`)).toBe(true);
    expect(await say()).toBe(`Trial ${lastTrial().id} on the Air: interrupted (bb restarted).`);
    expect(sends()).toHaveLength(1);
    expect(only()).toMatchObject({ step: "working", strikes: 0 });
  });

  test("a trial cut off on the server's own Mac is put back only once the old install.py is proved ended (I1, I7)", async () => {
    const pro = { ...failure(PRO) };
    putOld(old("raaaaaaaaaaaa", { failure: pro, trials: [trialOf({ hostId: PRO, label: "Pro", state: "installing", installed: false })] }));
    const group = { pid: 4242, start: "Tue Dec 30 05:59:30 2026", at: "2026-12-30T05:59:30.000Z" };
    writeFileSync(join(repairsFolder(), "local-install.json"), JSON.stringify(group));
    w.groupOver = false;
    writeHealth(macHealth(AIR), macHealth(PRO));
    await start();
    await tick();
    await tick();
    expect(w.ran).not.toContain("install.py");
    expect(lastTrial().state).toBe("restoring");
    expect(json("local-install.json")).toEqual(group);
    expect((await w.fake.harness.behavior.runCli(["send-test", "van-2026-12", "pro"])).stderr).toContain("The repair is testing the MacBook Pro.");
    w.groupOver = true;
    await ticksUntil(() => lastTrial().state === "done", "the restore");
    expect(w.ran.filter((r) => r === "install.py")).toHaveLength(1);
    expect(json("local-install.json")).toBeNull();
    expect(w.terms).toEqual([]);
  });

  test("a restore that fails on the server's own Mac keeps it held and is tried again; each install.py is on disk before it runs (I1, I7)", async () => {
    writeHealth(broken(PRO), macHealth(AIR));
    await start();
    await ticksUntil(() => only()?.step === "working", "the thread");
    fix(only());
    const groups: unknown[] = [];
    let n = 0;
    w.onInstall = () => {
      groups.push(json("local-install.json"));
      return ++n >= 2 && n <= 4 ? { ...okRun("FAILED: x"), code: 1 } : okRun(INSTALLED);
    };
    await ai("try", "pro");
    await ticksUntil(() => n >= 4, "three failed restores");
    expect(lastTrial()).toMatchObject({ state: "restoring", installed: true });
    expect((await w.fake.harness.behavior.runCli(["send-test", "van-2026-12", "pro"])).stderr).toContain("The repair is testing the MacBook Pro.");
    await trialDone();
    expect(n).toBe(5);
    expect(await say()).toContain("pass");
    expect(groups).toHaveLength(5);
    for (const g of groups) expect(g).toMatchObject({ pid: 4242, start: "Tue Dec 30 06:00:00 2026" });
    expect(json("local-install.json")).toBeNull();
  });

  test("a write that an earlier test's server still makes never fires this test's hooks (T3)", async () => {
    const { writeRepair } = await import("../src/repair-file");
    await start();
    let fired = 0;
    fakes.beforeWrite = async () => void fired++;
    fakes.afterWrite = async () => void fired++;
    await writeRepair(join(w.dir, "an-earlier-test"), old("raaaaaaaaaaaa", {}));
    expect(fired).toBe(0);
    await writeRepair(own(), old("raaaaaaaaaaaa", {}));
    expect(fired).toBe(2);
  });

  test("what a stopped check left in the gate's temp folder is gone after a restart", async () => {
    await working();
    mkdirSync(join(w.dir, "gate-tmp", "lessons-branch-x"), { recursive: true });
    mkdirSync(join(w.dir, "install-tmp"), { recursive: true });
    await restart();
    expect([existsSync(join(w.dir, "gate-tmp")), existsSync(join(w.dir, "install-tmp"))]).toEqual([false, true]);
    expect(only().step).toBe("working");
  });

  test("a restore still owed is taken up by a new server, also when its repair has ended", async () => {
    putOld(old("raaaaaaaaaaaa", { trials: [trialOf({ state: "restoring", restoreSince: "2026-12-30T05:00:00.000Z", end: { outcome: "pass", code: "dry_stop", step: null, detail: null } })] }));
    writeHealth(macHealth(AIR), macHealth(PRO));
    await start();
    // At once, before the first minute.
    await until(() => only().trials[0].state === "done");
    expect(only().trials[0]).toMatchObject({ installed: false, end: { outcome: "pass" } });
    expect(w.terms.some((t) => t.command.startsWith("diff -r"))).toBe(true);
  });

  test("a failed real send makes its Mac due at once", async () => {
    writeHealth(macHealth(AIR), macHealth(PRO));
    const now = new Date().toISOString();
    const row = (over: Partial<SendRow>): SendRow => ({ send_id: newSendId(), bookingId: "other-2026-12", hostId: AIR, mac: "MacBook Air", chatJid: "999000111@s.whatsapp.net", text: "Hi", textHash: textHash("Hi"), dry: false, createdAt: now, handedAt: now, state: "handed", code: null, finishedAt: null, ...over });
    mkdirSync(join(own(), "sends"), { recursive: true });
    const place = (r: SendRow) => writeFileSync(join(own(), "sends", `${r.send_id}.json`), JSON.stringify(r));
    place(row({}));
    // Over long before this server started: it says nothing new.
    place(row({ hostId: PRO, mac: "MacBook Pro", state: "unknown", code: "no_reply", createdAt: "2026-12-20T06:00:00.000Z" }));
    w.macs[AIR].result = { state: "failed", code: "chat_not_found", pressed: false };
    await start();
    await until(() => health().macs[AIR].dueSoon !== null, "the mark");
    expect(health().macs[PRO].dueSoon).toBeNull();
    w.macs[AIR].result = { state: "dry", code: "dry_stop", pressed: false };
    await ticksUntil(() => sends().length === 1, "the check");
    expect(sends()[0]).toMatchObject({ hostId: AIR, input: { dry: true } });
    await until(() => rows().some((r) => r.health === true));
    expect(health().macs[AIR].dueSoon).toBeNull();
  });

  test("bookings_list counts a repair that could not fix; a running repair is a quiet line at the end", async () => {
    await working();
    let v = await view();
    const base = v.count;
    expect(v.lines.at(-1)).toEqual({ text: "Repairing the Air's sender: chat did not open. Started 10:01.", warn: false });
    await ai("give-up", "it needs the header check changed");
    v = await view();
    expect(v.count).toBe(base + 1);
    expect(v.lines.filter((l) => l.warn).at(-1)!.text).toMatch(/^Repair: the Air's sender could not be fixed by itself/);
    // The check's own lines still show when a repair file can't be read as one.
    writeFileSync(join(repairsFolder(), "seen.json"), "{");
    expect((await view()).lines.length).toBeGreaterThan(0);
  });
});
