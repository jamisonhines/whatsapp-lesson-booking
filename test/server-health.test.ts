// The daily health check through the plugin: the minute tick, the dry run on the test booking,
// health.json, with a fake host entry on each Mac. Date and the intervals are fake; the tick is
// driven by hand, a minute at a time. setTimeout stays real (the send polls).
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import plugin from "../server";
import type { ChatRead } from "../src/chat";
import type { HealthState, HealthView, MacHealth } from "../src/health";
import { sortFailure } from "../src/repair";
import type { MacState, SendResult } from "../src/send-contract";
import { TEST_NUMBER_OTHER } from "../src/send-words";
import { newSendId, textHash, type SendRow } from "../src/sends";
import { testSettings } from "./helpers/rules";

vi.mock("../src/bb-version", () => ({ bbVersion: async () => "0.52.0" }));
/** When `fail` says yes to a state, its health.json write throws (a full disk, say). */
const writes = vi.hoisted(() => ({ fail: null as ((s: HealthState) => boolean) | null }));
vi.mock("../src/health-file", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/health-file")>();
  return {
    ...real,
    writeHealthFile: async (ownData: string, s: HealthState) => {
      if (writes.fail?.(s)) throw new Error("disk full");
      await real.writeHealthFile(ownData, s);
    },
  };
});

const AIR = "host_air1";
const PRO = "host_pro1";
const JID = "999555010559@s.whatsapp.net";
const OK: MacState = {
  idleSeconds: 600, locked: false, displayAsleep: false, onPower: true, whatsappRunning: true, whatsappVersion: "27.1.19",
  versionProven: true, senderInstalled: true, senderFresh: true, senderBusy: false, axTrusted: true, allowJids: [JID], groups: false, allowGroups: null, create: false, createProven: false,
};
const read = (jid: string | null, newestAt = "2026-12-20T10:00:00.000Z"): ChatRead => ({
  chats: [{ jid: JID, name: "SNOWBOX" }],
  messages: [{ id: 1, fromMe: false, at: newestAt, kind: "text", text: "Ok" }],
  total: 1,
  newestAt,
  newestJid: jid,
  readAt: "2026-12-20T12:00:00.000Z",
});
const HEALTH_SETTINGS = (on = true) => testSettings(`time_zone: Asia/Dubai\nhealth_check:\n  on: ${on}\n  booking: van-2026-12\n  macs: [air, pro]\n`);

// status may be a function: a Mac that changes between two reads.
type Mac = { status?: MacState | Error | (() => MacState); chat?: ChatRead | Error; send?: Error | "hang"; result?: SendResult | Error };
let root: string;
let data: string;
let fake: ReturnType<typeof createFakePluginHost>;
let macs: Record<string, Mac>;
/** Every host call, kept across restarts. */
let calls: { method: string; hostId: string; input: unknown }[];

const READ_MACS = `${AIR}=MacBook Air,${PRO}=MacBook Pro`;
async function start(readMacs = READ_MACS): Promise<void> {
  fake = createFakePluginHost({
    pluginId: "lessons",
    dataDir: data,
    settings: { lessonsPath: root, readMacs },
    experimental_callHostRpc: async (c: { method: string; hostId: string; input: unknown }) => {
      calls.push(c);
      const m = macs[c.hostId];
      if (m === undefined) throw new Error("not connected");
      const status = typeof m.status === "function" ? m.status() : m.status;
      const v = c.method === "status" ? status : c.method === "readChat" ? m.chat : c.method === "sendResult" ? (m.result ?? { state: "dry", code: "dry_stop", pressed: false }) : c.method === "send" ? m.send : undefined;
      if (v === "hang") return new Promise(() => undefined);
      if (v instanceof Error) throw v;
      if (c.method === "send") return { handed: true };
      if (v === undefined) throw new Error(`no fake for ${c.method}`);
      return v;
    },
  } as unknown as Parameters<typeof createFakePluginHost>[0]);
  fake.harness.inspection.sdk.stub("hosts.list", async () => [
    { id: AIR, status: "connected", os: { version: "14.5" } },
    { id: PRO, status: "connected", os: { version: "26.7.3" } },
  ]);
  await plugin(fake.bb);
}
const restart = async () => {
  await fake.harness.lifecycle.dispose();
  await start();
};

const own = () => join(data, "plugins", "lessons", "data");
const healthFile = () => join(own(), "health.json");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lessons-health-"));
  data = mkdtempSync(join(tmpdir(), "lessons-health-data-"));
  mkdirSync(join(root, "bookings"));
  writeFileSync(join(root, "settings.md"), HEALTH_SETTINGS());
  writeFileSync(join(root, "CONTEXT.md"), "# Room\n\n## Price list (locked)\n\n| 1 | $110 | $100 |\n");
  writeFileSync(
    join(root, "bookings", "van-2026-12.md"),
    `---\nformat: 2\nclient: "SNOWBOX.CO"\nwhatsapp: "+999 555 010 559"\nsport: "ski"\nguests: [{"id":"g1","name":"SNOWBOX.CO","whatsapp":"+999 555 010 559","level":null}]\nslots: []\ndraft: null\nemail: null\nsample: false\ncreated: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
  );
  macs = { [AIR]: { status: OK, chat: read(JID) }, [PRO]: { status: OK, chat: read(JID) } };
  calls = [];
  writes.fail = null;
  // 10:00 in Dubai.
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: new Date("2026-12-30T06:00:00Z") });
});

afterEach(async () => {
  await fake.harness.lifecycle.dispose();
  vi.useRealTimers();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Date is fake, so the wait is counted in tries (20 ms each, real). */
const until = async (check: () => boolean, tries = 500) => {
  for (let i = 0; !check(); i++) {
    if (i > tries) throw new Error("timed out");
    await sleep(20);
  }
};
/** One minute; then a short real wait so the tick's file reads finish before the next one (a tick still running skips the next). */
const tick = async () => {
  await vi.advanceTimersByTimeAsync(60_000);
  await sleep(40);
};
const health = (): HealthState => JSON.parse(readFileSync(healthFile(), "utf8")) as HealthState;
const hasHealth = () => {
  try {
    health();
    return true;
  } catch {
    return false;
  }
};
const sends = (hostId?: string) => calls.filter((c) => c.method === "send" && (hostId === undefined || c.hostId === hostId));
const statusCalls = () => calls.filter((c) => c.method === "status").length;
const rows = (): SendRow[] => {
  try {
    return readdirSync(join(own(), "sends"))
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(readFileSync(join(own(), "sends", f), "utf8")) as SendRow);
  } catch {
    return [];
  }
};

const versions = { whatsapp: "27.1.19", macos: "14.5", bb: "0.52.0" };
/** A Mac that passed at `at` (today), as health.json keeps it. */
const passed = (hostId: string, mac: string, label: string, at: string): MacHealth => ({
  hostId,
  mac,
  label,
  day: "2026-12-30",
  autoRuns: 1,
  fails: 0,
  passAt: at,
  failed: null,
  running: null,
  waiting: null,
  dueSoon: null,
  notChecked: null,
  closedDay: null,
  seen: null,
  last: { at, hostId, mac, why: "daily", sendId: null, outcome: "pass", code: "dry_stop", step: null, detail: null, versions },
});
const writeHealth = (s: Partial<HealthState>) => {
  mkdirSync(own(), { recursive: true });
  writeFileSync(healthFile(), JSON.stringify({ schema: 1, versionReadAt: null, macs: {}, runs: [], ...s }));
};

describe("the daily health check", { timeout: 30_000 }, () => {
  test("a due and ready Mac gets one dry run on the test booking, marked health", async () => {
    await start();
    await tick();
    await until(() => sends().length === 1);
    await sleep(100);
    expect(sends()).toHaveLength(1);
    const [send] = sends();
    expect(send.hostId).toBe(AIR);
    expect((send.input as { dry: boolean }).dry).toBe(true);
    expect((send.input as { text: string }).text).toBe("Lessons Sender test run. Nothing is sent.");
    await until(() => rows().length === 1);
    expect(rows()[0]).toMatchObject({ health: true, dry: true, bookingId: "van-2026-12", hostId: AIR });
    await until(() => health().macs[AIR].last !== null);
    const air = health().macs[AIR];
    expect(air.last).toMatchObject({ outcome: "pass", versions: { whatsapp: "27.1.19", macos: "14.5", bb: "0.52.0" } });
    expect(air.autoRuns).toBe(1);
  });

  // 2026-12-30: the test booking's open chat had become a past guest, a real person.
  test.each([["a past guest", "g3"], ["a group", "c1"], ["another person", "g2"]])("the check, its retry and health run go to the booking's own number when %s is open", async (_, open) => {
    const path = join(root, "bookings", "van-2026-12.md");
    const more = `past_guests: [{"id":"g3","name":"Ana","whatsapp":"+999 555 000 003"}]\ngroups: [{"id":"c1","jid":"120363000000000001@g.us","name":"Zermatt Jan"}]\nchat: "${open}"\n`;
    writeFileSync(path, readFileSync(path, "utf8").replace('"level":null}]\n', `"level":null},{"id":"g2","name":"Luka","whatsapp":"+999 599 000 002","level":null}]\n${more}`));
    macs[AIR].result = { state: "failed", code: "chat_not_found", pressed: false };
    macs[PRO].status = { ...OK, locked: true };
    await start();
    await tick();
    await until(() => hasHealth() && health().runs.length === 1);
    for (let i = 0; i < 16 && sends(AIR).length < 2; i++) await tick();
    await until(() => health().runs.length === 2);
    expect((await fake.harness.behavior.runCli(["health", "run", "air"])).exitCode).toBe(0);
    await until(() => health().runs.length === 3);
    expect(health().runs.map((r) => r.why).sort()).toEqual(["asked", "daily", "retry"]);
    expect(rows().map((r) => [r.chat, r.chatJid, r.dry])).toEqual([["g1", JID, true], ["g1", JID, true], ["g1", JID, true]]);
    expect(new Set(calls.filter((c) => c.method === "readChat").map((c) => (c.input as { phone: string }).phone))).toEqual(new Set(["999555010559"]));
    expect(calls.filter((c) => c.method === "readGroup")).toEqual([]);
  });

  const withNumber = (n: string) => writeFileSync(join(root, "settings.md"), HEALTH_SETTINGS().replace("  macs:", `  number: "${n}"\n  macs:`));
  test.each(["+999 555 010 559", "+999555010559", "00999 555-010-559"])("with the test number named, the check goes to it: %s", async (n) => {
    withNumber(n);
    await start();
    await tick();
    await until(() => rows().length === 1);
    expect(rows()[0]).toMatchObject({ chatJid: JID, health: true });
  });

  test("health run on a sender that may not send there names the chat id; the record and the daily check keep the short words", async () => {
    macs[AIR] = { status: { ...OK, allowJids: [] }, chat: read("88880000111@lid") };
    await start();
    const out = await fake.harness.behavior.runCli(["health", "run", "air"]);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toMatch(/not allowed to send to this chat yet\.\nChat id: 88880000111@lid\n/);
    expect(JSON.stringify(health())).toContain("not allowed to send to this chat yet");
    expect(JSON.stringify(health())).not.toContain("@lid");
    expect((await fake.harness.behavior.runCli(["health"])).stdout).not.toContain("@lid");
  });
  test("a client who is not the test number is never opened by the check or health run; send-test by hand still is", async () => {
    withNumber("+999 599 000 002");
    macs[PRO].status = { ...OK, locked: true };
    await start();
    await tick();
    await until(() => hasHealth() && health().runs.length === 1);
    expect((await fake.harness.behavior.runCli(["health", "run", "air"])).stderr).toContain(TEST_NUMBER_OTHER);
    expect(health().runs.map((r) => [r.outcome, r.code, r.detail])).toEqual([["failed", "refused", TEST_NUMBER_OTHER], ["failed", "refused", TEST_NUMBER_OTHER]]);
    expect(calls.filter((c) => c.method === "readChat" || c.method === "send")).toEqual([]);
    // The number is in no output.
    const json = (await fake.harness.behavior.runCli(["health", "--json"])).stdout!;
    expect(json).not.toMatch(/599/);
    expect(JSON.parse(json).config.number).toBe("set");
    expect((await fake.harness.behavior.runCli(["send-test", "van-2026-12", "air"])).exitCode).toBe(0);
    expect(sends()).toHaveLength(1);
  });

  test("what startSend really says about a test booking that is not right is a person's to clear, but for a chat read as empty", async () => {
    const path = join(root, "bookings", "van-2026-12.md");
    const good = readFileSync(path, "utf8");
    const tag = (kind: string, text: string | null) => `draft: null\nreply_to: ${JSON.stringify({ from_me: false, at: "2026-12-20T10:00:00.000Z", kind, text, chat: "g1" })}\n`;
    const none: ChatRead = { chats: [], messages: [], total: 0, newestAt: null, newestJid: null, readAt: "2026-12-20T12:00:00.000Z" };
    const settings = readFileSync(join(root, "settings.md"), "utf8");
    // The tag shows the chat had messages, so reading it may be what broke: not a person's.
    const EMPTY = "a tag in a chat with no messages";
    const cases: [string, () => void][] = [
      ["no number", () => writeFileSync(path, good.replaceAll('"+999 555 010 559"', "null"))],
      ["another person first", () => writeFileSync(path, good.replace('whatsapp: "+999 555 010 559"', 'whatsapp: "+999 599 000 002"'))],
      ["a group with the client's id", () => writeFileSync(path, good.replace('"id":"g1"', '"id":"c1"').replace("draft: null\n", 'draft: null\ngroups: [{"id":"c1","jid":"120363000000000001@g.us","name":"Zermatt Jan"}]\n'))],
      ["a photo tagged", () => writeFileSync(path, good.replace("draft: null\n", tag("image", null)))],
      [EMPTY, () => {
        writeFileSync(path, good.replace("draft: null\n", tag("text", "Ok")));
        for (const m of [macs[AIR], macs[PRO]]) m.chat = none;
      }],
      ["a sample", () => writeFileSync(path, good.replace("sample: false", "sample: true"))],
      ["the old format", () => writeFileSync(path, '---\nclient: "SNOWBOX.CO"\nwhatsapp: "+999 555 010 559"\n---\n')],
      ["a file that can't be read", () => writeFileSync(path, "---\nclient: [\n---\n")],
      ["no such booking", () => rmSync(path)],
      ["no prices", () => writeFileSync(join(root, "settings.md"), settings.replace(/^prices:/m, "prizes:"))],
      ["a send that may have gone out", () => {
        const id = newSendId();
        mkdirSync(join(own(), "sends"), { recursive: true });
        const now = new Date().toISOString();
        writeFileSync(join(own(), "sends", `${id}.json`), JSON.stringify({ send_id: id, bookingId: "other-2026-12", hostId: AIR, mac: "MacBook Air", chatJid: JID, text: "Hi", textHash: textHash("Hi"), dry: false, createdAt: now, handedAt: now, state: "unknown", code: "no_result", finishedAt: now }));
      }],
    ];
    await start();
    for (const [i, [name, spoil]] of cases.entries()) {
      spoil();
      expect([name, (await fake.harness.behavior.runCli(["health", "run", "air"])).exitCode]).toEqual([name, 1]);
      await until(() => hasHealth() && health().runs.length === i + 1);
      const { last } = health().macs[AIR];
      expect([name, last?.code, last?.detail, sortFailure(last!)]).toEqual([name, "refused", last?.detail, name === EMPTY ? "repairable" : "person"]);
      writeFileSync(path, good);
      writeFileSync(join(root, "settings.md"), settings);
      for (const m of [macs[AIR], macs[PRO]]) m.chat = read(JID);
    }
    expect(sends()).toEqual([]);
  });

  test("one Mac at a time", async () => {
    // The Air's result is slow to come: its run is still going at the next tick.
    macs[AIR].result = { state: "pending", code: null, pressed: null };
    await start();
    await tick();
    await until(() => sends().length === 1);
    await until(() => health().macs[AIR].running?.sendId != null);
    await tick();
    await sleep(100);
    expect(sends().map((s) => s.hostId)).toEqual([AIR]);
    expect(health().macs[PRO].waiting?.why).toBe("another Mac's check is running");
    macs[AIR].result = { state: "dry", code: "dry_stop", pressed: false };
    await until(() => health().macs[AIR].last !== null);
    await tick();
    await until(() => sends().length === 2);
    expect(sends().map((s) => s.hostId)).toEqual([AIR, PRO]);
  });

  test("health.json is written before the run starts", async () => {
    macs[AIR].send = "hang";
    await start();
    await tick();
    await until(() => sends().length === 1);
    expect(health().macs[AIR].running).toMatchObject({ sendId: null, why: "daily" });
    expect(health().macs[AIR].autoRuns).toBe(1);
  });

  test("a run cut off by a restart is counted and never loops", async () => {
    macs[AIR].send = "hang";
    // The Pro stays out of the way.
    macs[PRO].status = { ...OK, locked: true };
    await start();
    await tick();
    await until(() => sends(AIR).length === 1);
    await restart();
    for (let i = 0; i < 3; i++) await tick();
    await until(() => health().macs[AIR].last !== null);
    expect(health().macs[AIR].last).toMatchObject({ outcome: "interrupted", code: "not_started" });
    while (health().macs[AIR].autoRuns < 4) {
      const before = sends(AIR).length;
      for (let i = 0; i < 16 && sends(AIR).length === before; i++) await tick();
      await until(() => sends(AIR).length === before + 1);
      await until(() => health().macs[AIR].running !== null);
      await restart();
      for (let i = 0; i < 3; i++) await tick();
      await until(() => health().macs[AIR].running === null);
      expect(health().macs[AIR].last).toMatchObject({ outcome: "interrupted", code: "not_started" });
    }
    expect(sends(AIR)).toHaveLength(4);
    for (let i = 0; i < 15; i++) await tick();
    await sleep(100);
    expect(sends(AIR)).toHaveLength(4);
    expect(health().macs[AIR].autoRuns).toBe(4);
  });

  test("nothing is read when no Mac is due", async () => {
    writeHealth({
      versionReadAt: "2026-12-30T06:00:00.000Z",
      macs: { [AIR]: passed(AIR, "MacBook Air", "Air", "2026-12-30T05:00:00.000Z"), [PRO]: passed(PRO, "MacBook Pro", "Pro", "2026-12-30T05:30:00.000Z") },
    });
    await start();
    for (let i = 0; i < 14; i++) await tick();
    expect(statusCalls()).toBe(0);
    await tick();
    await until(() => statusCalls() === 2);
    await sleep(100);
    expect(statusCalls()).toBe(2);
    expect(sends()).toHaveLength(0);
  });

  test("outside the window nothing is read", async () => {
    // 05:00 in Dubai.
    vi.setSystemTime(new Date("2026-12-30T01:00:00Z"));
    await start();
    await tick();
    await sleep(100);
    expect(statusCalls()).toBe(0);
  });

  test("a running send holds the check", async () => {
    const id = newSendId();
    const now = new Date().toISOString();
    const other: SendRow = {
      send_id: id, bookingId: "other-2026-12", hostId: AIR, mac: "MacBook Air", chatJid: "999000111@s.whatsapp.net", text: "Hi", textHash: textHash("Hi"),
      dry: false, createdAt: now, handedAt: now, state: "handed", code: null, finishedAt: null,
    };
    mkdirSync(join(own(), "sends"), { recursive: true });
    writeFileSync(join(own(), "sends", `${id}.json`), JSON.stringify(other));
    // Its result has not come yet.
    macs[AIR].result = { state: "pending", code: null, pressed: null };
    await start();
    await tick();
    await until(() => hasHealth() && health().macs[AIR].waiting !== null);
    expect(health().macs[AIR].waiting?.why).toBe("a send is running");
    expect(sends()).toHaveLength(0);
  });

  test("the Pro waits until it is untouched for 4 minutes", async () => {
    writeHealth({ macs: { [AIR]: passed(AIR, "MacBook Air", "Air", "2026-12-30T05:00:00.000Z") } });
    macs[PRO].status = { ...OK, idleSeconds: 200 };
    await start();
    await tick();
    await until(() => health().macs[PRO]?.waiting !== null && health().macs[PRO]?.waiting !== undefined);
    expect(health().macs[PRO].waiting?.why).toBe("in use");
    expect(sends()).toHaveLength(0);
    macs[PRO].status = { ...OK, idleSeconds: 300 };
    await tick();
    await until(() => sends().length === 1);
    expect(sends()[0].hostId).toBe(PRO);
  });

  test.each(["daily", "retry", "version"] as const)("a Mac whose screen an app keeps on is in use: its %s run waits", async (why) => {
    const air = passed(AIR, "MacBook Air", "Air", "2026-12-30T05:00:00.000Z");
    const pro = passed(PRO, "MacBook Pro", "Pro", "2026-12-30T05:00:00.000Z");
    const due = { daily: { passAt: null, last: null }, retry: { fails: 1 }, version: { seen: { ...versions, macos: "26.7.2" } } }[why];
    writeHealth({ macs: { [AIR]: air, [PRO]: { ...pro, ...due } } });
    macs[PRO].status = { ...OK, screenHeld: true, idleSeconds: 90_000 };
    await start();
    await tick();
    await until(() => health().macs[PRO].waiting !== null);
    expect(health().macs[PRO].waiting?.why).toBe("in use: an app keeps its screen on, like a video or a call");
    expect([sends().length, health().macs[PRO].autoRuns, health().macs[PRO].fails]).toEqual([0, 1, why === "retry" ? 1 : 0]);
    // Not read: no reason to wait.
    macs[PRO].status = { ...OK, screenHeld: null };
    // A version change is looked for every 15 minutes.
    for (let i = 0; i < 16 && sends().length === 0; i++) await tick();
    await until(() => sends().length === 1);
    await until(() => health().macs[PRO].last?.why === why);
    expect(sends()[0].hostId).toBe(PRO);
  });

  test("a video seen in the last 4 minutes still counts: its hold comes and goes", async () => {
    // Counted from the last look that saw it; a gap, or a look that could not tell, does not end it.
    writeHealth({ macs: { [AIR]: passed(AIR, "MacBook Air", "Air", "2026-12-30T05:00:00.000Z") } });
    macs[PRO].status = { ...OK, screenHeld: true };
    await start();
    await tick();
    macs[PRO].status = { ...OK, screenHeld: false };
    await tick();
    macs[PRO].status = { ...OK, screenHeld: true };
    await tick();
    for (const screenHeld of [false, null, false]) {
      macs[PRO].status = { ...OK, screenHeld };
      await tick();
      expect(health().macs[PRO].waiting?.why).toBe("in use: an app keeps its screen on, like a video or a call");
    }
    expect((await fake.harness.behavior.runCli(["health", "run", "pro"])).stderr).toContain("in use: an app keeps its screen on");
    // The other Mac is not in use for it.
    expect((await fake.harness.behavior.runCli(["health", "run", "air"])).exitCode).toBe(0);
    await until(() => health().macs[AIR].running === null);
    expect(sends(PRO)).toEqual([]);
    // 4 minutes after the last look that saw it.
    await tick();
    await until(() => sends(PRO).length === 1);
  });

  test("a run refused for a real reason stays failed while an app keeps the screen on", async () => {
    // Free for the tick's read, a video from the next one on (startSend's).
    let reads = 0;
    macs[AIR].status = () => (++reads === 1 ? OK : { ...OK, screenHeld: true });
    macs[PRO].status = { ...OK, locked: true };
    macs[AIR].chat = new Error("the chat could not be read");
    await start();
    await tick();
    await until(() => hasHealth() && health().macs[AIR].last != null);
    expect(health().macs[AIR].last).toMatchObject({ outcome: "failed", code: "refused" });
  });

  test("a locked Mac waits and is not a failure", async () => {
    macs[AIR].status = { ...OK, locked: true };
    await start();
    await tick();
    await until(() => hasHealth() && health().macs[AIR].waiting !== null);
    const air = health().macs[AIR];
    expect(air.waiting?.why).toBe("locked");
    expect(air.fails).toBe(0);
    // The Pro may run; the Air has no run.
    expect(health().runs.filter((r) => r.hostId === AIR)).toEqual([]);
    expect(sends(AIR)).toHaveLength(0);
  });

  test("a failure stores the failing step and detail", async () => {
    macs[AIR].result = { state: "failed", code: "chat_not_found", pressed: false, fail: { step: "open_chat", code: "chat_not_found", detail: "tries=2" } };
    // The Pro stays out of the way.
    macs[PRO].status = { ...OK, locked: true };
    await start();
    await tick();
    await until(() => hasHealth() && health().macs[AIR].last !== null);
    const air = health().macs[AIR];
    expect(air.last).toMatchObject({ outcome: "failed", code: "chat_not_found", step: "open_chat", detail: "tries=2" });
    expect(air.fails).toBe(1);
    for (let i = 0; i < 14; i++) await tick();
    await sleep(100);
    expect(sends(AIR)).toHaveLength(1);
    await tick();
    await until(() => sends(AIR).length === 2);
    // The retry fails as fast: read its why from the runs.
    const airRuns = () => health().runs.filter((r) => r.hostId === AIR);
    await until(() => airRuns().length === 2);
    expect(airRuns()[1].why).toBe("retry");
  });

  test("someone at the Mac mid-run is interrupted, not failed", async () => {
    macs[AIR].result = { state: "failed", code: "user_active", pressed: false };
    await start();
    await tick();
    await until(() => hasHealth() && health().macs[AIR].last !== null);
    const air = health().macs[AIR];
    expect(air.last?.outcome).toBe("interrupted");
    expect(air.fails).toBe(0);
    expect(air.waiting?.why).toBe("in use");
  });

  test("a refusal because the Mac locked meanwhile is interrupted", async () => {
    // OK for the tick's read, locked from the next one on (startSend's).
    let reads = 0;
    macs[AIR].status = () => (++reads === 1 ? OK : { ...OK, locked: true });
    await start();
    await tick();
    await until(() => hasHealth() && health().macs[AIR].last !== null);
    expect(health().macs[AIR].last).toMatchObject({ outcome: "interrupted", code: "not_ready", detail: "locked" });
    expect(sends(AIR)).toHaveLength(0);
  });

  test("the day closes at 22:00 in Dubai", async () => {
    vi.setSystemTime(new Date("2026-12-30T17:58:00Z"));
    macs[AIR].status = { ...OK, locked: true };
    macs[PRO].status = { ...OK, locked: true };
    await start();
    // 21:59: waiting, locked.
    await tick();
    await until(() => hasHealth() && health().macs[AIR].waiting !== null);
    expect(health().macs[AIR].notChecked).toBeNull();
    // 22:00.
    await tick();
    await until(() => health().macs[AIR].notChecked !== null);
    expect(health().macs[AIR].notChecked).toEqual({ days: 1, lastDay: "2026-12-30", why: "locked" });
  });

  test("a broken settings.md for one tick never wipes what is known about a Mac", async () => {
    const air = passed(AIR, "MacBook Air", "Air", "2026-12-30T05:00:00.000Z");
    writeHealth({ macs: { [AIR]: air } });
    // The Pro stays out of the way.
    macs[PRO].status = { ...OK, locked: true };
    await start();
    writeFileSync(join(root, "settings.md"), "---\nhealth_check: [on: true\n---\n");
    await tick();
    await sleep(100);
    expect(health().macs[AIR]).toMatchObject({ autoRuns: 1, passAt: air.passAt });
    writeFileSync(join(root, "settings.md"), HEALTH_SETTINGS());
    await tick();
    await until(() => health().macs[PRO] !== undefined);
    expect(health().macs[AIR]).toMatchObject({ autoRuns: 1, passAt: air.passAt });
  });

  test("a running check survives a broken settings.md and its result is still recorded", async () => {
    macs[AIR].result = { state: "pending", code: null, pressed: null };
    macs[PRO].status = { ...OK, locked: true };
    await start();
    await tick();
    await until(() => health().macs[AIR].running?.sendId != null);
    writeFileSync(join(root, "settings.md"), "---\nhealth_check: [on: true\n---\n");
    await tick();
    await sleep(100);
    expect(health().macs[AIR].running?.sendId).not.toBeNull();
    // The block gone altogether is no reason to forget the Mac either.
    writeFileSync(join(root, "settings.md"), testSettings("time_zone: Asia/Dubai\n"));
    await tick();
    await sleep(100);
    expect(health().macs[AIR].running?.sendId).not.toBeNull();
    writeFileSync(join(root, "settings.md"), HEALTH_SETTINGS());
    macs[AIR].result = { state: "dry", code: "dry_stop", pressed: false };
    await until(() => health().macs[AIR].last !== null);
    expect(health().macs[AIR].last?.outcome).toBe("pass");
    expect(health().macs[AIR].autoRuns).toBe(1);
  });

  test("a block whose macs list is bad or missing never wipes what is known about a Mac", async () => {
    const air = passed(AIR, "MacBook Air", "Air", "2026-12-30T05:00:00.000Z");
    writeHealth({ macs: { [AIR]: air } });
    writeFileSync(join(root, "settings.md"), testSettings("time_zone: Asia/Dubai\nhealth_check:\n  on: true\n  booking: van-2026-12\n  macs: air\n"));
    await start();
    await tick();
    await sleep(100);
    expect(health().macs[AIR]).toMatchObject({ autoRuns: 1, passAt: air.passAt });
    // A half-saved block: only its first line.
    writeFileSync(join(root, "settings.md"), testSettings("time_zone: Asia/Dubai\nhealth_check:\n  on: true\n"));
    await tick();
    await sleep(100);
    expect(health().macs[AIR]).toMatchObject({ autoRuns: 1, passAt: air.passAt });
    expect(sends()).toHaveLength(0);
  });

  test("a settings.md with no frontmatter is no block: no warning on a tick", async () => {
    writeFileSync(join(root, "settings.md"), "Just my notes.\n");
    await start();
    await tick();
    await sleep(100);
    expect(JSON.stringify(fake.harness.inspection.logEntries)).not.toContain("Daily check");
    expect(statusCalls()).toBe(0);
  });

  test("an off check closes no day", async () => {
    writeFileSync(join(root, "settings.md"), HEALTH_SETTINGS(false));
    // An off check looks up no Mac, so the Macs are there from when it was on.
    const known = (hostId: string, mac: string, label: string): MacHealth => ({ ...passed(hostId, mac, label, "2026-12-30T05:00:00.000Z"), autoRuns: 0, passAt: null, last: null });
    writeHealth({ macs: { [AIR]: known(AIR, "MacBook Air", "Air"), [PRO]: known(PRO, "MacBook Pro", "Pro") } });
    vi.setSystemTime(new Date("2026-12-30T17:59:00Z"));
    await start();
    // 22:00 on the 30th.
    await tick();
    await sleep(100);
    expect(health().macs[AIR].closedDay).toBeNull();
    // 22:00 on the 31st.
    vi.setSystemTime(new Date("2026-12-31T17:59:00Z"));
    await tick();
    await until(() => health().macs[AIR].day === "2026-12-31");
    for (const id of [AIR, PRO]) {
      expect(health().macs[id].notChecked).toBeNull();
      expect(health().macs[id].closedDay).toBeNull();
    }
  });

  test("a run whose send id could not be saved is still recorded when it ends", async () => {
    writes.fail = (st) => Object.values(st.macs).some((m) => m.running?.sendId != null);
    // The Pro stays out of the way.
    macs[PRO].status = { ...OK, locked: true };
    await start();
    await tick();
    await until(() => sends(AIR).length === 1);
    // Past the 2 minutes a run with no send id is given up on.
    for (let i = 0; i < 3; i++) await tick();
    await until(() => health().macs[AIR].last !== null);
    expect(health().macs[AIR].last).toMatchObject({ outcome: "pass", code: "dry_stop" });
    expect(health().macs[AIR].running).toBeNull();
  });

  test("a macs word that no longer names a Mac turns the check off and keeps that Mac's record", async () => {
    const pro = { ...passed(PRO, "MacBook Pro", "Pro", "2026-12-29T05:00:00.000Z"), day: "2026-12-29" };
    writeHealth({ versionReadAt: "2026-12-30T05:59:00.000Z", macs: { [AIR]: passed(AIR, "MacBook Air", "Air", "2026-12-30T05:00:00.000Z"), [PRO]: pro } });
    // The Pro was renamed: "pro" names no Mac now.
    await start(`${AIR}=MacBook Air,${PRO}=Mac Studio`);
    for (let i = 0; i < 4; i++) await tick();
    await sleep(100);
    expect(statusCalls()).toBe(0);
    expect(sends()).toHaveLength(0);
    expect(health().macs[PRO]).toMatchObject({ hostId: PRO, passAt: pro.passAt });
    const { health: view } = (await fake.harness.behavior.callRpc("bookings_list", null)) as { health: HealthView | null };
    expect(view!.lines.map((l) => l.text)).toContain('Daily check is off: settings.md health_check macs: No Mac called "pro" in "Macs to read WhatsApp from". Your Macs: MacBook Air, Mac Studio.');
    // A word that still names a Mac can be run by hand.
    const out = await fake.harness.behavior.runCli(["health", "run", "air"]);
    expect(out.exitCode).toBe(0);
    await until(() => health().macs[AIR].last?.why === "asked");
  });

  test("off means no tick work", async () => {
    writeFileSync(join(root, "settings.md"), HEALTH_SETTINGS(false));
    await start();
    await tick();
    await sleep(100);
    const settled = hasHealth() ? readFileSync(healthFile(), "utf8") : null;
    for (let i = 0; i < 3; i++) await tick();
    await sleep(100);
    expect(hasHealth() ? readFileSync(healthFile(), "utf8") : null).toBe(settled);
    expect(statusCalls()).toBe(0);
    expect(sends()).toHaveLength(0);
  });
});

describe("bookings_list and the daily check", { timeout: 30_000 }, () => {
  const list = async () => (await fake.harness.behavior.callRpc("bookings_list", null)) as { rows: unknown[]; health: HealthView | null };
  const failedAir = (): MacHealth => {
    const air = passed(AIR, "MacBook Air", "Air", "2026-12-30T05:00:00.000Z");
    return { ...air, passAt: null, fails: 2, failed: { ...air.last!, outcome: "failed", code: "chat_not_found", step: "open_chat" } };
  };

  test("bookings_list carries the health view, and writes nothing", async () => {
    // Yesterday's day is still open, so the day roll changes the state that is shown.
    writeHealth({ macs: { [AIR]: { ...failedAir(), day: "2026-12-29" } } });
    const before = readFileSync(healthFile(), "utf8");
    await start();
    const { health: view } = await list();
    expect(view!.count).toBe(1);
    expect(view!.lines[0].text.startsWith("Daily check: the Air failed at")).toBe(true);
    expect(readFileSync(healthFile(), "utf8")).toBe(before);
  });

  test("with no block, health is null", async () => {
    writeFileSync(join(root, "settings.md"), testSettings("time_zone: Asia/Dubai\n"));
    writeHealth({ macs: {} });
    await start();
    expect((await list()).health).toBeNull();
  });

  test("the template's block, off, with Macs not named air or pro says nothing anywhere", async () => {
    writeFileSync(join(root, "settings.md"), testSettings("time_zone: Asia/Dubai\nhealth_check:\n  on: false\n  booking: your-test-booking\n  macs: [air, pro]\n"));
    await start(`${AIR}=Studio,${PRO}=Mini`);
    expect((await list()).health).toBeNull();
    const out = await fake.harness.behavior.runCli(["health"]);
    expect(out.stdout).toBe("Daily check: off (on: false in settings.md).");
    const json = JSON.parse((await fake.harness.behavior.runCli(["health", "--json"])).stdout!);
    expect(json.problems).toEqual([]);
  });

  test("a health.json that can't be read gives null, and the bookings still come", async () => {
    mkdirSync(healthFile(), { recursive: true });
    await start();
    const out = await list();
    expect(out.health).toBeNull();
    expect(out.rows).toHaveLength(1);
    // Logged once, not on every read of the page.
    await list();
    const logged = JSON.stringify(fake.harness.inspection.logEntries).match(/Notices could not read it/g) ?? [];
    expect(logged).toHaveLength(1);
  });
});

describe("bb lessons health", { timeout: 30_000 }, () => {
  const cli = (...argv: string[]) => fake.harness.behavior.runCli(argv);
  const NEEDS_BLOCK = "The daily check needs a health_check block in settings.md with a booking and macs (see the README).";

  test("prints the window and one line per Mac", async () => {
    writeHealth({ macs: { [AIR]: passed(AIR, "MacBook Air", "Air", "2026-12-30T06:00:00.000Z") } });
    await start();
    const out = await cli("health");
    expect(out.exitCode).toBe(0);
    const lines = out.stdout!.split("\n");
    expect(lines[0]).toBe("Daily check: on, 06:00 to 22:00 Asia/Dubai, test booking van-2026-12.");
    expect(lines.some((l) => l.startsWith("Air: passed 10:00."))).toBe(true);
    expect(lines.some((l) => l.startsWith("Pro: not checked yet today."))).toBe(true);
  });

  test("shows the days not checked without waiting for a tick, and writes nothing", async () => {
    const air = { ...passed(AIR, "MacBook Air", "Air", "2026-12-28T06:00:00.000Z"), day: "2026-12-29", closedDay: "2026-12-28", waiting: { why: "locked", since: "2026-12-29T06:00:00.000Z" }, notChecked: { days: 1, lastDay: "2026-12-28", why: "locked" } };
    writeHealth({ macs: { [AIR]: air } });
    const before = readFileSync(healthFile(), "utf8");
    await start();
    const out = await cli("health");
    expect(out.stdout).toContain("Air: not checked for 2 days (locked).");
    expect(readFileSync(healthFile(), "utf8")).toBe(before);
  });

  test("--json gives config, problems and state", async () => {
    await start();
    const out = await cli("health", "--json");
    expect(out.exitCode).toBe(0);
    const json = JSON.parse(out.stdout!);
    expect(json.config).toMatchObject({ on: true, booking: "van-2026-12", macs: ["air", "pro"] });
    expect(json.present).toBe(true);
    expect(json.problems).toEqual([]);
    expect(Object.keys(json.state.macs)).toEqual([AIR, PRO]);
  });

  test("health run air runs now, even while the Air is in use", async () => {
    macs[AIR].status = { ...OK, idleSeconds: 3 };
    await start();
    const out = await cli("health", "run", "air");
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toMatch(/^Check handed to the Air\. Send id \S+\. The result shows in a minute: bb lessons health$/);
    expect(sends()).toHaveLength(1);
    expect(sends()[0].hostId).toBe(AIR);
    expect((sends()[0].input as { dry: boolean }).dry).toBe(true);
    expect(rows()[0]).toMatchObject({ health: true });
    await until(() => health().macs[AIR].last !== null);
    expect(health().macs[AIR].autoRuns).toBe(0);
    expect(health().macs[AIR].last).toMatchObject({ why: "asked", outcome: "pass" });
  });

  test("health run refuses a Mac whose screen an app keeps on, and counts nothing", async () => {
    macs[AIR].status = { ...OK, screenHeld: true };
    await start();
    const out = await cli("health", "run", "air");
    expect(out).toMatchObject({ exitCode: 1, stderr: "The check did not start on the Air: in use: an app keeps its screen on, like a video or a call" });
    expect([sends(), hasHealth()]).toEqual([[], false]);
    // By hand the test send still goes: the person is there.
    expect((await cli("send-test", "van-2026-12", "air")).exitCode).toBe(0);
    // Not read, or a Mac that does not say it yet.
    for (const status of [{ ...OK, screenHeld: null }, OK]) {
      macs[AIR].status = status;
      // Seen a moment ago, it still counts for 4 minutes.
      vi.setSystemTime(Date.now() + 4 * 60_000);
      await until(() => rows().every((r) => r.state === "dry"));
      await until(() => !hasHealth() || health().macs[AIR].running === null);
      expect(await cli("health", "run", "air")).toMatchObject({ exitCode: 0, stderr: "" });
    }
  });

  test("health run refuses while a send is running", async () => {
    const id = newSendId();
    const now = new Date().toISOString();
    const other: SendRow = {
      send_id: id, bookingId: "other-2026-12", hostId: AIR, mac: "MacBook Air", chatJid: "999000111@s.whatsapp.net", text: "Hi", textHash: textHash("Hi"),
      dry: false, createdAt: now, handedAt: now, state: "handed", code: null, finishedAt: null,
    };
    mkdirSync(join(own(), "sends"), { recursive: true });
    writeFileSync(join(own(), "sends", `${id}.json`), JSON.stringify(other));
    macs[AIR].result = { state: "pending", code: null, pressed: null };
    await start();
    const out = await cli("health", "run", "air");
    expect(out).toMatchObject({ exitCode: 1, stderr: "A send or a group is running. Try again when it is done." });
    expect(sends()).toHaveLength(0);
  });

  test("health run refuses a Mac whose check is still starting", async () => {
    macs[AIR].send = "hang";
    await start();
    await tick();
    await until(() => sends().length === 1);
    // Its send row is not left under way, so only the Mac's own run is in the way.
    for (const r of rows()) writeFileSync(join(own(), "sends", `${r.send_id}.json`), JSON.stringify({ ...r, state: "dry", code: "dry_stop" }));
    const out = await cli("health", "run", "air");
    expect(out).toMatchObject({ exitCode: 1, stderr: "A check is already running on the Air." });
    expect(sends()).toHaveLength(1);
  });

  test("health run without a Mac asks which one", async () => {
    await start();
    const out = await cli("health", "run");
    expect(out).toMatchObject({ exitCode: 1, stderr: 'Say which Mac, for example "bb lessons health run air"' });
  });

  test("health run on an unknown Mac is refused", async () => {
    await start();
    const out = await cli("health", "run", "imac");
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain('No Mac called "imac"');
    expect(sends()).toHaveLength(0);
  });

  test("health run without a block says what to add", async () => {
    writeFileSync(join(root, "settings.md"), testSettings("time_zone: Asia/Dubai\n"));
    await start();
    const out = await cli("health", "run", "air");
    expect(out).toMatchObject({ exitCode: 1, stderr: NEEDS_BLOCK });
    expect(sends()).toHaveLength(0);
  });

  test("a run the send refuses says why it did not start", async () => {
    macs[AIR].status = { ...OK, locked: true };
    await start();
    const out = await cli("health", "run", "air");
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toMatch(/^The check did not start on the Air: ./);
    expect(health().macs[AIR].last).toMatchObject({ outcome: "interrupted", code: "not_ready" });
  });

  test("health run whose send was not taken says it may not have reached the Mac", async () => {
    macs[AIR].send = new Error("timed out");
    await start();
    const out = await cli("health", "run", "air");
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toMatch(/^The test run may not have reached the Air \(no_reply\)\. Send id \S+\.$/);
    expect(out.stdout ?? "").not.toContain("handed");
  });

  test("health run works while on is false", async () => {
    writeFileSync(join(root, "settings.md"), HEALTH_SETTINGS(false));
    await start();
    const out = await cli("health", "run", "air");
    expect(out.exitCode).toBe(0);
    await until(() => health().macs[AIR].last !== null);
    expect(health().macs[AIR].last).toMatchObject({ why: "asked", outcome: "pass" });
  });
});
