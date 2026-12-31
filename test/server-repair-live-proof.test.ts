// Going live: whose word a proving run is, and what one that never reached its Mac comes to.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { fakes, AIR, PRO, OK, w, settingsMd, tick, until, only, health, rows, openPastGuest, phonesRead, tagPhoto, changeTestBooking, changeNumber, otherClient } from "./helpers/repair-world";
import { PLUGIN, upTo, step, airOf, proOf, proofs, repairRuns, passes, fails, begin, newServer, reloaded } from "./helpers/repair-live-world";

const settings = (change: (md: string) => string) => {
  const path = join(w.root, "settings.md");
  writeFileSync(path, change(readFileSync(path, "utf8")));
};

describe("a proving run that never reached its Mac", { timeout: 120_000 }, () => {
  test("is not that Mac's own: tried again every 15 minutes, and a failed proof only after a full hour of them (R9)", async () => {
    const tries = () => repairRuns().length;
    w.macs[PRO].status = { ...OK, locked: true };
    w.onRead = () => {
      throw new Error("the chat could not be read");
    };
    await begin({}, [PLUGIN]);
    await reloaded();
    await upTo(() => tries() === 1, "the first try");
    const first = Date.now();
    await upTo(() => tries() === 4, "the fourth try", 60);
    expect(Date.now() - first).toBeGreaterThanOrEqual(45 * 60_000);
    expect([only().step, airOf().proved]).toEqual(["proving", null]);
    await step("taking-back", 16);
    expect(airOf().proved).toBe("failed");
    expect(only().takeBack?.why).toMatch(/^the test run on the Air failed \(Could/);
  });

  test("one that gets through within the hour proves the fix (R9)", async () => {
    w.macs[PRO].status = { ...OK, locked: true };
    w.onRead = () => {
      throw new Error("the chat could not be read");
    };
    await begin({}, [PLUGIN]);
    await reloaded();
    await upTo(() => repairRuns().length === 2, "the second try", 30);
    w.onRead = () => undefined;
    await step("live");
    expect(airOf().proved).toBe("pass");
  });

  test("refusals far apart do not add up to an hour (R9)", async () => {
    w.macs[PRO].status = { ...OK, locked: true };
    w.onRead = () => {
      throw new Error("the chat could not be read");
    };
    await begin({}, [PLUGIN]);
    await reloaded();
    await upTo(() => repairRuns().length === 1, "the first try");
    w.macs[AIR].status = { ...OK, locked: true };
    for (let i = 0; i < 70; i++) await tick(10);
    w.macs[AIR].status = { ...OK };
    await upTo(() => repairRuns().filter((r) => r.code === "refused").length === 2, "the next try");
    for (let i = 0; i < 3; i++) await tick();
    expect(only().step).toBe("proving");
  });

  test.each<[string, (md: string) => string]>([
    ["names no test booking", (md) => md.replace(/^ {2}booking: .*\n/m, "")],
    ["can't be read", (md) => md.replace("macs: [air, pro]", "macs: [air, pro")],
  ])("a settings.md that %s says nothing about the fix: it waits past the hour, and is proved once that is right (R11)", async (_, spoil) => {
    await begin({}, [PLUGIN]);
    await reloaded();
    const good = readFileSync(join(w.root, "settings.md"), "utf8");
    settings(spoil);
    const from = Date.now();
    await upTo(() => Date.now() - from > 80 * 60_000, "over an hour", 100);
    expect([only().step, airOf().proved, proofs()]).toEqual(["proving", null, []]);
    settings(() => good);
    await step("live", 60);
    expect(airOf().proved).toBe("pass");
  });
});

describe("a proving run refused because of the test booking", { timeout: 120_000 }, () => {
  test("does not take the fix back after an hour, only after the 3 days any proof has, and proves it once the booking is right", async () => {
    await begin({}, [PLUGIN]);
    tagPhoto();
    await reloaded();
    // Two hours of refusals: an hour of any other kind would take the fix back.
    const from = Date.now();
    await upTo(() => Date.now() - from > 2 * 60 * 60_000, "two hours", 150);
    expect(repairRuns().length).toBeGreaterThan(4);
    expect(repairRuns().every((r) => r.code === "refused")).toBe(true);
    expect([only().step, airOf().proved, only().takeBack]).toEqual(["proving", null, null]);
    changeTestBooking((md) => md.replace(/^reply_to: .*\n/m, ""));
    await step("live", 60);
    expect(airOf().proved).toBe("pass");
  });
});

describe("a proving run and the test number", { timeout: 120_000 }, () => {
  test.each<[string, () => void]>([
    ["the client is another person", otherClient],
    ["the number is another one", () => changeNumber('  number: "+999 599 000 002"\n')],
    ["there is no number any more", () => changeNumber("")],
  ])("opens no chat and does not take the fix back after an hour, only after the 3 days any proof has, when %s", async (_, spoil) => {
    await begin({}, [PLUGIN]);
    await upTo(() => w.reloads.length > 0, "the reload");
    spoil();
    await newServer();
    const from = Date.now();
    await upTo(() => Date.now() - from > 80 * 60_000, "over an hour", 100);
    expect([only().step, airOf().proved, proofs(), phonesRead()]).toEqual(["proving", null, [], []]);
  });
});

describe("a fix is proved on the repair's own Macs", { timeout: 120_000 }, () => {
  test("with the daily check off (R11)", async () => {
    await begin({}, [PLUGIN]);
    await upTo(() => w.reloads.length > 0, "the reload");
    writeFileSync(join(w.root, "settings.md"), settingsMd("on: true", false));
    await newServer();
    await upTo(() => proOf().proved === "pass", "both proofs");
    expect(only().step).toBe("live");
    expect(proofs().map((r) => r.hostId).sort()).toEqual([AIR, PRO]);
  });

  test("on the test booking's own number, never a past guest whose chat is open", async () => {
    openPastGuest();
    await begin({}, [PLUGIN]);
    await reloaded();
    await upTo(() => proOf().proved === "pass", "both proofs");
    expect(proofs().map((r) => r.chat)).toEqual(["g1", "g1"]);
    expect(phonesRead()).toEqual(["999555010559"]);
  });

  test("with a Mac that is no longer in the daily check (R11)", async () => {
    await begin({}, [PLUGIN]);
    await upTo(() => w.reloads.length > 0, "the reload");
    settings((md) => md.replace("macs: [air, pro]", "macs: [pro]"));
    w.macs[AIR].result = { state: "pending", code: null, pressed: null };
    await newServer();
    await upTo(() => proofs().length === 1, "the Air's run");
    // The check's own minutes go by, and its record of that run stays.
    for (let i = 0; i < 3; i++) await tick();
    expect(health().macs[AIR]?.running?.why).toBe("repair");
    w.macs[AIR].result = passes;
    await upTo(() => airOf().proved === "pass" && proOf().proved === "pass", "both proofs");
    expect(proofs()).toHaveLength(2);
    // The daily check itself forgets that Mac again.
    await tick();
    await tick();
    expect(Object.keys(health().macs)).toEqual([PRO]);
  });
});

describe("cut off between a proving run's start and saving its id", { timeout: 120_000 }, () => {
  test.each<[string, boolean, boolean]>([
    ["while it runs", false, false],
    ["after it ended", true, false],
    ["after it failed", true, true],
  ])("a new server takes that run up, and starts no second one: %s", async (_, done, bad) => {
    if (bad) w.macs[AIR].result = fails;
    let cut = false;
    await begin({}, [PLUGIN]);
    await reloaded();
    fakes.beforeWrite = async (s) => {
      if (airOf(s).provingSendId === null || cut) return;
      cut = true;
      await new Promise(() => undefined);
    };
    await upTo(() => cut, "the cut");
    fakes.beforeWrite = null;
    expect(airOf().provingSendId).toBeNull();
    if (done) await until(() => repairRuns().length === 1, "the run's end");
    await newServer();
    await upTo(() => airOf().proved !== null, "the Air's proof");
    expect(airOf().proved).toBe(bad ? "failed" : "pass");
    expect(only().step).toBe(bad ? "taking-back" : "live");
    if (!bad) await upTo(() => proOf().proved === "pass", "the Pro's proof");
    expect(rows().filter((r) => r.health && r.hostId === AIR)).toHaveLength(1);
  });
});
