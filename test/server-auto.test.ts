// The auto drafts watcher wired into the server: `bb lessons auto due` and the minute tick, with a
// fake host entry on each Mac that answers `newest`, and a fake `claude` that must never run.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import plugin from "../server";
import { TICK_MS } from "../src/auto/watch";
import { WHATSAPP_OFF, type NewestRead } from "../src/chat";
import { testSettings } from "./helpers/rules";

const AIR = "host_air1";
const PRO = "host_pro1";
const CARA = "9995550101";
let root: string;
let data: string;
let fake: ReturnType<typeof createFakePluginHost>;
/** Per Mac: the newest message per asked key (phone digits or group id), an error, or a partial answer. Missing: not connected. */
let macs: Record<string, { chats?: Record<string, { at: string; fromMe: boolean }>; error?: Error; partial?: boolean }>;

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const real = (id: string, whatsapp: string) =>
  writeFileSync(
    join(root, "bookings", `${id}.md`),
    `---\nformat: 2\nclient: "Cara"\nwhatsapp: "${whatsapp}"\nsport: "ski"\nguests: [{"id":"g1","name":"Cara","whatsapp":"${whatsapp}","level":null}]\nslots: [{"id":"l1","date":null,"start":null,"status":"requested","sport":"ski","guests":["g1"]}]\ndraft: null\nemail: null\nsample: false\ncreated: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
  );

async function start(o: { on?: boolean; readMacs?: string } = {}): Promise<void> {
  writeFileSync(join(root, "settings.md"), testSettings(`time_zone: Asia/Dubai\n${o.on ? "auto_drafts:\n  on: true\n" : ""}`));
  fake = createFakePluginHost({
    pluginId: "lessons",
    dataDir: data,
    settings: { lessonsPath: root, readMacs: o.readMacs ?? `${AIR}=MacBook Air,${PRO}=MacBook Pro`, claudePath: join(root, "claude"), draftModel: "sonnet" },
    experimental_callHostRpc: async (call: { method: string; hostId: string; input: { phones: string[]; groups: string[] } }) => {
      const m = macs[call.hostId];
      if (m === undefined) throw new Error("not connected");
      if (m.error !== undefined) throw m.error;
      if (call.method !== "newest") throw new Error(`no fake for ${call.method}`);
      const keys = [...call.input.phones, ...call.input.groups];
      return { chats: keys.map((key) => ({ key, at: m.chats?.[key]?.at ?? null, fromMe: m.chats?.[key]?.fromMe ?? null })), readAt: new Date().toISOString(), partial: m.partial ?? false } satisfies NewestRead;
    },
  } as unknown as Parameters<typeof createFakePluginHost>[0]);
  await plugin(fake.bb);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lessons-auto-"));
  data = mkdtempSync(join(tmpdir(), "lessons-auto-data-"));
  mkdirSync(join(root, "bookings"));
  real("cara-2026-12", `+${CARA}`);
  // A fake claude: if it ever runs, it leaves an args file.
  const bin = join(root, "claude");
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > "${root}/args"\necho '<draft>Hi</draft>'\n`);
  chmodSync(bin, 0o755);
  macs = {};
  // Only the intervals are fake: the tick is driven by hand; Date and setTimeout stay real.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});

afterEach(async () => {
  await fake.harness.lifecycle.dispose();
  vi.useRealTimers();
});

const cli = (...argv: string[]) => fake.harness.behavior.runCli(argv);
const hostCalls = () => fake.harness.inspection.experimental_hostRpcCalls;
const logs = () => JSON.stringify(fake.harness.inspection.logEntries);
const handledFile = () => join(data, "plugins", "lessons", "data", "auto", "handled.json");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(20);
  }
};
/** Every file under a folder, relative to it. */
const files = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" }).map((f) => relative(dir, join(dir, f))).sort();
const tick = () => vi.advanceTimersByTime(TICK_MS);

describe("bb lessons auto due", () => {
  test("auto due prints cara-2026-12 g1 due", async () => {
    await start();
    macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } } };
    const out = await cli("auto", "due");
    expect(out).toMatchObject({ exitCode: 0 });
    expect(out.stdout).toBe("cara-2026-12 g1 due");
    expect(hostCalls().map((c) => [c.hostId, c.method, c.input])).toEqual([
      [AIR, "newest", { phones: [CARA], groups: [] }],
      [PRO, "newest", { phones: [CARA], groups: [] }],
    ]);
    expect(JSON.parse((await cli("auto", "due", "--json")).stdout!)).toEqual([{ bookingId: "cara-2026-12", tab: "g1", why: "due" }]);
    // A read only: nothing marked, nothing drafted.
    expect(existsSync(handledFile())).toBe(false);
    expect(existsSync(join(root, "args"))).toBe(false);
  });

  test("auto due with no Macs prints the WhatsApp off words", async () => {
    await start({ readMacs: "" });
    expect(await cli("auto", "due")).toMatchObject({ exitCode: 0, stdout: WHATSAPP_OFF });
    expect(hostCalls()).toEqual([]);
  });

  test("a send on its way makes the booking busy", async () => {
    await start();
    macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } } };
    const sends = join(data, "plugins", "lessons", "data", "sends");
    mkdirSync(sends, { recursive: true });
    const row = { send_id: "saaaaaaaaaaaaaaaaaaaa", bookingId: "cara-2026-12", hostId: AIR, mac: "MacBook Air", chatJid: `${CARA}@s.whatsapp.net`, text: "Hi", textHash: "x", dry: false, createdAt: ago(1), handedAt: null, code: null, finishedAt: null };
    for (const state of ["handing", "handed", "unknown"]) {
      writeFileSync(join(sends, `${row.send_id}.json`), JSON.stringify({ ...row, state }));
      expect((await cli("auto", "due")).stdout).toBe("cara-2026-12 g1 busy");
    }
    writeFileSync(join(sends, `${row.send_id}.json`), JSON.stringify({ ...row, state: "sent" }));
    expect((await cli("auto", "due")).stdout).toBe("cara-2026-12 g1 due");
  });

  test("no Mac answers in full: says so, nothing due", async () => {
    await start();
    macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } }, partial: true };
    const out = await cli("auto", "due");
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toBe("No Mac could read WhatsApp in full: the MacBook Air (a partial answer), the MacBook Pro (not connected). Nothing is due until one can.");
  });
});

describe("the tick", () => {
  test("a tick with on: false asks no Mac", async () => {
    await start();
    macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } } };
    tick();
    tick();
    await sleep(200);
    expect(hostCalls()).toEqual([]);
    expect(logs()).not.toContain("Auto drafts");
  });

  test("no Mac answers: nothing due, nothing marked", async () => {
    await start({ on: true });
    tick();
    await until(() => hostCalls().length === 2);
    await sleep(200);
    expect(existsSync(handledFile())).toBe(false);
    expect(logs()).not.toContain("would draft");
  });

  test("a partial answer is never news: nothing drafted, nothing marked", async () => {
    await start({ on: true });
    macs[AIR] = { chats: { [CARA]: { at: ago(60 * 72), fromMe: false } }, partial: true };
    macs[PRO] = { chats: { [CARA]: { at: ago(5), fromMe: false } }, partial: true };
    tick();
    await until(() => hostCalls().length === 2);
    await sleep(200);
    expect(existsSync(handledFile())).toBe(false);
    expect(logs()).not.toContain("would draft");
  });

  test("a tick never calls claude and never calls send or create", async () => {
    await start({ on: true });
    macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } } };
    tick();
    await until(() => logs().includes("Auto drafts: would draft cara-2026-12 g1"));
    tick();
    await until(() => logs().split("would draft").length === 3);
    expect(existsSync(join(root, "args"))).toBe(false);
    expect(hostCalls().filter((c) => c.method !== "newest")).toEqual([]);
    // The log names the booking and the tab, never the number.
    expect(logs()).not.toContain(CARA);
  });

  test("handled.json lives under plugins/lessons/data/auto and nothing new appears in the lessons folder", async () => {
    await start({ on: true });
    const before = files(root);
    const at = ago(60 * 50);
    macs[AIR] = { chats: { [CARA]: { at, fromMe: false } } };
    tick();
    await until(() => existsSync(handledFile()));
    expect(JSON.parse(readFileSync(handledFile(), "utf8"))).toEqual({ [`p:${CARA}`]: { at, outcome: "old", bookingId: "cara-2026-12", runId: null, reason: null } });
    expect(files(root)).toEqual(before);
    expect(logs()).not.toContain("would draft");
    // Marked old: never due afterwards.
    expect((await cli("auto", "due")).stdout).toBe("cara-2026-12 g1 already handled");
  });
});
