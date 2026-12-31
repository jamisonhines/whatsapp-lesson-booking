// The general Agent through the plugin: its thread and log, and `bb lessons list --chats`. Fake Macs and threads.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import plugin from "../server";
import { ensureAgentFolder } from "../src/agent-folder";
import { WHATSAPP_OFF } from "../src/chat";
import { USER_MARK } from "../src/dispatch";
import { testSettings } from "./helpers/rules";

const ALL = "agent--all";
const AIR = "host_air1";
const PRO = "host_pro1";
type Answer = "down" | "partial" | { at: string | null; fromMe: boolean | null };
type Thread = { id: string; status: string; archivedAt: number | null; args: Record<string, unknown>; told: string[]; events: { seq: number; createdAt: number; type: string; data: unknown }[] };
let root: string;
let fake: ReturnType<typeof createFakePluginHost>;
let threads: Map<string, Thread>;
let macs: Record<string, Answer>;
let asked: { hostId: string; phones: string[]; groups: string[] }[];

const turn = (t: Thread, text: string) => {
  const add = (type: string, data: unknown) => t.events.push({ seq: t.events.length + 1, createdAt: Date.now(), type, data });
  add("client/turn/requested", { input: [{ type: "text", text }] });
  add("item/completed", { item: { type: "agentMessage", text: "Two are waiting." } });
  add("turn/completed", { status: "completed" });
};

async function start(readMacs = `${AIR}=MacBook Air, ${PRO}=MacBook Pro`): Promise<void> {
  await fake?.harness.lifecycle.dispose();
  fake = createFakePluginHost({
    pluginId: "lessons",
    dataDir: mkdtempSync(join(tmpdir(), "lessons-general-data-")),
    settings: { lessonsPath: root, readMacs, dispatchWorkspace: join(root, "ws"), dispatchProject: "proj_test", dispatchHost: "host_test" },
    experimental_callHostRpc: async (c: { method: string; input: { phones: string[]; groups: string[] }; target?: { hostId: string }; hostId?: string }) => {
      if (c.method !== "newest") throw new Error(`no fake for ${c.method}`);
      const hostId = c.target?.hostId ?? c.hostId ?? "";
      asked.push({ hostId, ...c.input });
      const a = macs[hostId];
      if (a === undefined || a === "down") throw new Error("asleep");
      return { chats: a === "partial" ? [] : [...c.input.phones, ...c.input.groups].map((key) => ({ key, ...a })), readAt: new Date().toISOString(), partial: a === "partial" };
    },
    sdk: {
      threads: {
        spawn: (a: { prompt: string }) => {
          const t: Thread = { id: `thr_${threads.size + 1}`, status: "idle", archivedAt: null, args: a, told: [], events: [] };
          threads.set(t.id, t);
          turn(t, a.prompt);
          return { id: t.id };
        },
        send: (a: { threadId: string; input: { text: string }[] }) => {
          threads.get(a.threadId)!.told.push(a.input[0].text);
          return { ok: true };
        },
        get: (a: { threadId: string }) => ({ ...threads.get(a.threadId)!, deletedAt: null }),
        events: { list: (a: { threadId: string; afterSeq?: string }) => threads.get(a.threadId)!.events.filter((e) => e.seq > Number(a.afterSeq ?? 0)) },
      },
    },
  } as unknown as Parameters<typeof createFakePluginHost>[0]);
  await plugin(fake.bb);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "lessons-general-"));
  cpSync(join(__dirname, "fixtures", "bookings"), join(root, "bookings"), { recursive: true });
  writeFileSync(join(root, "settings.md"), testSettings());
  writeFileSync(join(root, "instructors.md"), `---\ndefault_percent: 20\ninstructors:\n  - {id: nino, name: Nino, whatsapp: "+999 555 010 111"}\n---\n`);
  await ensureAgentFolder(root, join(root, "ws"));
  threads = new Map();
  asked = [];
  macs = { [AIR]: { at: "2026-12-29T10:00:00Z", fromMe: false }, [PRO]: { at: "2026-12-28T10:00:00Z", fromMe: true } };
  await start();
});
afterEach(async () => {
  await fake.harness.lifecycle.dispose();
});
const call = (method: string, input: unknown) => fake.harness.behavior.callRpc(method, input);
const cli = (...argv: string[]) => fake.harness.behavior.runCli(argv);

describe("its thread", () => {
  test("starts one hidden thread with its own brief, and logs it under its own id", async () => {
    const { thread } = (await call("dispatch_send", { id: ALL, text: "Where do things stand?" })) as { thread: string };
    const { args } = threads.get(thread)!;
    expect(args).toMatchObject({ title: "Agent: all lessons", visibility: "hidden" });
    expect(String(args.prompt)).toContain("bb lessons list --chats");
    expect(String(args.prompt)).toContain(`${USER_MARK}\nWhere do things stand?`);
    expect(readFileSync(join(root, "dispatch", `${ALL}.md`), "utf8")).toContain(`thread: ${thread}`);
    await call("dispatch_send", { id: ALL, text: "And Anna?" });
    expect(threads.size).toBe(1);
    expect(threads.get(thread)!.told).toEqual(["And Anna?"]);
  });
  test("reads back as turns, and as empty before the first message", async () => {
    expect(await call("dispatch_read", { id: ALL })).toEqual({ past: [], live: [], running: false, error: null });
    await call("dispatch_send", { id: ALL, text: "Hi" });
    const r = (await call("dispatch_read", { id: ALL })) as { live: { text: string }[] };
    expect(r.live.map((t) => t.text)).toEqual(["Hi", "Two are waiting."]);
  });
  test("is no booking: nothing can be read or saved on it", async () => {
    expect((await cli("show", ALL)).exitCode).toBe(1);
    expect((await cli("set", ALL, "draft=Hi")).exitCode).toBe(1);
    expect((await cli("note", ALL, "x")).exitCode).toBe(1);
  });
});

describe("bb lessons list --chats", () => {
  test("starts with the time now, then a line per chat, instructors' too, one read per Mac", async () => {
    const out = await cli("list", "--chats");
    expect(out.exitCode).toBe(0);
    const lines = out.stdout!.split("\n");
    expect(lines[0]).toMatch(/^Now: \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(out.stdout).toMatch(/instructor--nino {2}g1 {2}Nino \(instructor\) {2}newest message: theirs/);
    // Only the fixture that can't be read, and why.
    expect(lines.filter((l) => /not read/i.test(l))).toEqual([expect.stringMatching(/^broken-2027-01 .*not read: its file can't be read$/)]);
    expect(asked.map((a) => a.hostId).sort()).toEqual([AIR, PRO]);
    expect(new Set(asked[0].phones).size).toBe(asked[0].phones.length);
    expect(asked[0].phones).toContain("999555010111");
  });
  test("one Mac missing is said, and the other's answer stands", async () => {
    macs[PRO] = "down";
    const out = await cli("list", "--chats");
    expect(out.stdout).toContain("Not read from the MacBook Pro (asleep)");
    expect(out.stdout).toContain("newest message: theirs");
  });
  test("no full answer: every chat is not read, and why is on top", async () => {
    macs = { [AIR]: "partial", [PRO]: "down" };
    const out = await cli("list", "--chats");
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain("a partial answer");
    expect(out.stdout).not.toContain("newest message:");
    expect(out.stdout).not.toContain("no messages");
    expect(out.stdout).toMatch(/Nino \(instructor\) {2}not read/);
  });
  test("one number no Mac can take doesn't stop the others", async () => {
    writeFileSync(join(root, "instructors.md"), `---\ndefault_percent: 20\ninstructors:\n  - {id: nino, name: Nino, whatsapp: "+999 555 010 111"}\n  - {id: gio, name: Gio, whatsapp: "+1"}\n---\n`);
    const out = await cli("list", "--chats");
    expect(out.stdout).toMatch(/Nino \(instructor\) {2}newest message: theirs/);
    expect(out.stdout).toMatch(/Gio \(instructor\) {2}not read: the number/);
    expect(asked[0].phones).not.toContain("1");
  });
  test("WhatsApp reading off is said, and nothing is asked", async () => {
    await start("");
    asked = [];
    const out = await cli("list", "--chats");
    expect(out.stdout).toContain(WHATSAPP_OFF);
    expect(out.stdout).toMatch(/Nino \(instructor\) {2}not read/);
    expect(asked).toEqual([]);
  });
  test("--json gives the same rows, and plain list is as before", async () => {
    const out = JSON.parse((await cli("list", "--chats", "--json")).stdout!) as { now: string; notes: string[]; chats: { id: string }[] };
    expect(out.chats.map((c) => c.id)).toContain("instructor--nino");
    expect((await cli("list")).stdout).not.toContain("Now:");
    expect((await cli("list", "--chat")).exitCode).toBe(1);
  });
});
