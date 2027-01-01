// The auto drafts watcher wired into the server: `bb lessons auto due` and the minute tick, with a
// fake host entry on each Mac that answers `newest` and `readChat`, and fake `claude` commands.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import plugin from "../server";
import { LEARNED_TEMPLATE, SEEN_ONCE, TEACHING_TEMPLATE } from "../src/auto/learned";
import { TICK_MS } from "../src/auto/watch";
import { CHANGED_MEANWHILE } from "../src/booking";
import { AUTO_BUSY } from "../src/auto/run";
import { WHATSAPP_OFF, type ChatMessage, type ChatRead, type GroupRead, type NewestRead, type StudyRead } from "../src/chat";
import { convId } from "../src/auto/archive";
import { addDays } from "../src/tz";
import { shortDate, todayIn } from "../src/format";
import { fakeClaude } from "./helpers/fake-claude";
import { fakeConnector, type FakeConnector } from "./fake-connector";
import { testSettings } from "./helpers/rules";

// Each test may wait up to until's 10 s: past vitest's 5 s default while the whole suite runs.
vi.setConfig({ testTimeout: 30_000 });

const AIR = "host_air1";
const PRO = "host_pro1";
const CARA = "9995550101";
let root: string;
/** Where fake claude scripts go: outside the lessons folder. */
let bins: string;
let data: string;
let fake: ReturnType<typeof createFakePluginHost>;
/** Per Mac: the newest message per asked key (phone digits or group id), an error, or a partial answer. Missing: not connected. */
/** `statusDelay`: ms before the Mac's status check fails (it keeps a page send on its way that long). */
let macs: Record<string, { chats?: Record<string, { at: string; fromMe: boolean }>; error?: Error; partial?: boolean; messages?: ChatMessage[]; readError?: Error; groupName?: string; study?: StudyRead; delay?: number; statusDelay?: number }>;
/** What a Mac says about a send it was handed (sendResult); unset: it doesn't answer. */
let sendResult: { state: string; code: string | null; pressed: boolean | null } | undefined;

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const real = (id: string, whatsapp: string) =>
  writeFileSync(
    join(root, "bookings", `${id}.md`),
    `---\nformat: 2\nclient: "Cara"\nwhatsapp: "${whatsapp}"\nsport: "ski"\nguests: [{"id":"g1","name":"Cara","whatsapp":"${whatsapp}","level":null}]\nslots: [{"id":"l1","date":null,"start":null,"status":"requested","sport":"ski","guests":["g1"]}]\ndraft: null\nemail: null\nsample: false\ncreated: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
  );

/** `calendar`: the sync is on, with this fake Google. */
/** The client notification is off: it reads WhatsApp each minute too (server-client-push.test.ts). */
async function start(o: { on?: boolean; readMacs?: string; claude?: string; calendar?: FakeConnector } = {}): Promise<void> {
  const sync = o.calendar === undefined ? "" : `calendar:\n  connector: gws\n  account: ${join(root, "gws")}\n  calendar_id: cal@x\n`;
  writeFileSync(join(root, "settings.md"), testSettings(`time_zone: Asia/Dubai\n${sync}${o.on ? "auto_drafts:\n  on: true\n" : ""}`));
  fake = createFakePluginHost({
    pluginId: "lessons",
    dataDir: data,
    settings: { lessonsPath: root, readMacs: o.readMacs ?? `${AIR}=MacBook Air,${PRO}=MacBook Pro`, claudePath: o.claude ?? join(root, "claude"), draftModel: "sonnet", clientPush: false },
    experimental_callHostRpc: async (call: { method: string; hostId: string; input: { phones: string[]; groups: string[]; phone?: string } }) => {
      const m = macs[call.hostId];
      if (m === undefined) throw new Error("not connected");
      if (m.error !== undefined) throw m.error;
      if (call.method === "status" && m.statusDelay !== undefined) {
        await sleep(m.statusDelay);
        throw new Error("no status");
      }
      if (call.method === "sendResult") {
        if (sendResult === undefined) throw new Error("no answer");
        return sendResult;
      }
      if (call.method === "readChat") {
        if (m.readError !== undefined) throw m.readError;
        if (m.delay !== undefined) await sleep(m.delay);
        const at = m.chats?.[call.input.phone!]?.at ?? ago(5);
        const jid = `${call.input.phone}@s.whatsapp.net`;
        const messages = m.messages ?? [{ id: 1, fromMe: false, at, kind: "text", text: "Hi! Any time next week?" }];
        return { chats: [{ jid, name: "Cara" }], messages, total: messages.length, newestAt: messages.at(-1)?.at ?? null, newestJid: jid, readAt: new Date().toISOString() } satisfies ChatRead;
      }
      if (call.method === "readGroup") {
        const jid = (call.input as unknown as { jid: string }).jid;
        const messages = m.messages ?? [{ id: 1, fromMe: false, at: ago(5), kind: "text", text: "Who is in on Sunday?" }];
        return { chats: [{ jid, name: m.groupName ?? "Snowpeak crew" }], messages, total: messages.length, newestAt: messages.at(-1)?.at ?? null, newestJid: jid, readAt: new Date().toISOString(), members: [] } satisfies GroupRead;
      }
      if (call.method === "studyRead") {
        if (m.study === undefined) throw new Error("no study here");
        if (m.delay !== undefined) await sleep(m.delay);
        return m.study;
      }
      if (call.method !== "newest") throw new Error(`no fake for ${call.method}`);
      const keys = [...call.input.phones, ...call.input.groups];
      return { chats: keys.map((key) => ({ key, at: m.chats?.[key]?.at ?? null, fromMe: m.chats?.[key]?.fromMe ?? null })), readAt: new Date().toISOString(), partial: m.partial ?? false } satisfies NewestRead;
    },
  } as unknown as Parameters<typeof createFakePluginHost>[0]);
  const calendar = o.calendar;
  await plugin(fake.bb, calendar === undefined ? {} : { connector: () => calendar });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lessons-auto-"));
  data = mkdtempSync(join(tmpdir(), "lessons-auto-data-"));
  bins = mkdtempSync(join(tmpdir(), "lessons-auto-bin-"));
  mkdirSync(join(root, "bookings"));
  real("cara-2026-12", `+${CARA}`);
  // A fake claude: if it ever runs, it leaves an args file.
  const bin = join(root, "claude");
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > "${root}/args"\necho '<draft>Hi</draft>'\n`);
  chmodSync(bin, 0o755);
  macs = {};
  sendResult = undefined;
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
/** Waits until `check` holds. 10 s: a fake claude is a real process, slow while the whole suite runs. */
const until = async (check: () => boolean, ms = 10_000) => {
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

  test("an answer that can't be read is marked skipped; the booking stays as it was", async () => {
    // The default fake claude answers like Redraft (<draft>Hi</draft>), not with JSON.
    await start({ on: true });
    const before = readFileSync(join(root, "bookings", "cara-2026-12.md"), "utf8");
    macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } } };
    tick();
    // The log line is the tick's last effect: written once the run's record and mark are saved.
    await until(() => logs().includes("Auto drafts: cara-2026-12 g1 skipped"));
    expect(JSON.parse(readFileSync(handledFile(), "utf8"))[`p:${CARA}`]).toMatchObject({ outcome: "skipped", reason: "The AI's answer could not be read." });
    expect(existsSync(join(root, "args"))).toBe(true);
    expect(readFileSync(join(root, "bookings", "cara-2026-12.md"), "utf8")).toBe(before);
    expect(hostCalls().filter((c) => c.method !== "newest" && c.method !== "readChat")).toEqual([]);
    // The log names the booking and the tab, never the number.
    expect(logs()).toContain("Auto drafts: cara-2026-12 g1 skipped (0 added, 0 changed).");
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

/** The fake model's answer: offers `date` at 10:00 for everyone. */
const offer = (date: string) =>
  JSON.stringify({ reply: "Hi Cara! How about 10:00 that day?", no_reply_reason: null, lessons: [{ action: "add", date, start: "10:00", sport: "ski", status: "offered" }], note: null, left_for_you: null });
const bookingFile = () => readFileSync(join(root, "bookings", "cara-2026-12.md"), "utf8");
const handled = () => JSON.parse(readFileSync(handledFile(), "utf8")) as Record<string, { at: string; outcome: string; runId: string | null; reason: string | null }>;
const runsFolder = () => join(data, "plugins", "lessons", "data", "auto", "runs");
const SENDS_OR_CREATES = (method: string) => !["newest", "readChat"].includes(method);

describe("one auto run", () => {
  test("auto run cara-2026-12 adds the offered lesson a week from today at 10:00 and saves the draft with draft_by auto", async () => {
    const week = addDays(todayIn("Asia/Dubai"), 7);
    const claude = fakeClaude(bins, [offer(week)]);
    // auto_drafts is off: a manual run still runs.
    await start({ claude });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const out = await cli("auto", "run", "cara-2026-12");
    expect(out).toMatchObject({ exitCode: 0, stdout: `drafted\nAuto added: ${shortDate(week)}, 10:00, Offered` });
    const shown = JSON.parse((await cli("show", "cara-2026-12", "--json")).stdout!);
    expect(shown.slots[1]).toMatchObject({ id: "l2", date: week, start: "10:00", status: "offered", guests: ["g1"] });
    expect(shown.draft).toBe("Hi Cara! How about 10:00 that day?");
    expect(shown.draft_by.by).toBe("auto");
    expect(shown.draftWarning).toBeNull();
    expect(shown.notes).toContain(`Auto: added ${shortDate(week)} 10:00 (Offered).`);
    // The prompt went in on stdin, with the chat.
    expect(readFileSync(join(dirname(claude), "stdin-0"), "utf8")).toContain("Any time next week?");
    // Marked handled, with the run's record beside it.
    const mark = handled()[`p:${CARA}`];
    expect(mark).toMatchObject({ outcome: "drafted", reason: null });
    expect(readdirSync(runsFolder())).toEqual([`${mark.runId}.json`]);
    expect(JSON.parse(readFileSync(join(runsFolder(), `${mark.runId}.json`), "utf8"))).toMatchObject({ outcome: "drafted", bookingId: "cara-2026-12", tab: "g1" });
    expect(hostCalls().filter((c) => SENDS_OR_CREATES(c.method))).toEqual([]);
  });

  test("a tick drafts the due chat and marks it handled", async () => {
    const claude = fakeClaude(bins, [offer(addDays(todayIn("Asia/Dubai"), 7))]);
    await start({ on: true, claude });
    const at = ago(5);
    macs[AIR] = { chats: { [CARA]: { at, fromMe: false } } };
    tick();
    await until(() => existsSync(handledFile()) && handled()[`p:${CARA}`]?.outcome === "drafted");
    expect(handled()[`p:${CARA}`].at).toBe(at);
    expect(bookingFile()).toContain("Hi Cara! How about 10:00 that day?");
    expect(logs()).toContain("Auto drafts: cara-2026-12 g1 drafted (1 added, 0 changed).");
    // Handled: the next tick runs nothing.
    tick();
    await until(() => hostCalls().filter((c) => c.method === "newest").length === 4);
    await sleep(200);
    expect(existsSync(join(dirname(claude), "stdin-1"))).toBe(false);
    expect((await cli("auto", "due")).stdout).toBe("cara-2026-12 g1 already handled");
    // Client text and numbers never reach the log.
    expect(logs()).not.toContain(CARA);
    expect(logs()).not.toContain("Hi Cara");
  });

  test("a draft by you is never touched", async () => {
    writeFileSync(join(root, "bookings", "cara-2026-12.md"), bookingFile().replace("draft: null", 'draft: "My own words"'));
    const claude = fakeClaude(bins, [offer(addDays(todayIn("Asia/Dubai"), 7))]);
    await start({ on: true, claude });
    macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } } };
    const before = bookingFile();
    tick();
    await until(() => hostCalls().length === 2);
    await sleep(200);
    expect((await cli("auto", "run", "cara-2026-12")).stdout).toBe("skipped: draft is yours");
    expect(bookingFile()).toBe(before);
    expect(existsSync(join(dirname(claude), "stdin-0"))).toBe(false);
  });

  test("a model error is retried, the third marks failed", async () => {
    const claude = fakeClaude(bins, []);
    await start({ on: true, claude });
    const before = bookingFile();
    macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } } };
    for (const n of [1, 2]) {
      tick();
      await until(() => logs().includes(`could not be drafted (try ${n} of 3)`));
      expect(existsSync(handledFile())).toBe(false);
    }
    tick();
    await until(() => existsSync(handledFile()));
    expect(handled()[`p:${CARA}`]).toMatchObject({ outcome: "failed", runId: null, reason: "The AI stopped with an error." });
    expect(logs()).toContain("Auto drafts: cara-2026-12 g1 could not be drafted 3 times; left for you.");
    expect(existsSync(join(dirname(claude), "stdin-2"))).toBe(true);
    expect(bookingFile()).toBe(before);
  });

  test("today's runs used up: no run, the paused line", async () => {
    const claude = fakeClaude(bins, [offer(addDays(todayIn("Asia/Dubai"), 7))]);
    await start({ on: true, claude });
    mkdirSync(runsFolder(), { recursive: true });
    for (let i = 0; i < 60; i += 1) {
      const id = `r${"a".repeat(18)}${"abcdefghijklmnopqrstuvwxyz234567"[Math.floor(i / 32)]}${"abcdefghijklmnopqrstuvwxyz234567"[i % 32]}`;
      writeFileSync(join(runsFolder(), `${id}.json`), JSON.stringify({ id, bookingId: "someone-2026-12", at: new Date().toISOString(), outcome: "drafted" }));
    }
    macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } } };
    tick();
    await until(() => logs().includes("paused for today"));
    await sleep(200);
    expect(existsSync(join(dirname(claude), "stdin-0"))).toBe(false);
    expect((await cli("auto", "due")).stdout).toBe("Paused for today: 60 auto drafts written.\ncara-2026-12 g1 due");
  });

  test("no host send or create call anywhere", async () => {
    const claude = fakeClaude(bins, [offer(addDays(todayIn("Asia/Dubai"), 7)), offer(addDays(todayIn("Asia/Dubai"), 8))]);
    await start({ on: true, claude });
    macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } } };
    macs[PRO] = { chats: { [CARA]: { at: ago(6), fromMe: false } } };
    tick();
    await until(() => existsSync(handledFile()) && handled()[`p:${CARA}`]?.outcome === "drafted");
    await cli("auto", "run", "cara-2026-12");
    expect(hostCalls().length).toBeGreaterThan(0);
    expect(hostCalls().filter((c) => SENDS_OR_CREATES(c.method))).toEqual([]);
  });

  /** A claude that edits the booking file while it "thinks" (sed `edit`), then answers `out`. */
  const meddling = (edit: string, out: string) => {
    const bin = join(bins, "meddling-claude");
    writeFileSync(join(bins, "meddling-out"), out);
    writeFileSync(bin, `#!/bin/sh\ncat > /dev/null\nf='${join(root, "bookings", "cara-2026-12.md")}'\nsed -e '${edit}' "$f" > "$f.new" && mv "$f.new" "$f"\ncat '${join(bins, "meddling-out")}'\n`);
    chmodSync(bin, 0o755);
    return bin;
  };

  test("you save a draft while it runs: its lesson is taken back, your draft kept", async () => {
    const week = addDays(todayIn("Asia/Dubai"), 7);
    await start({ claude: meddling('s/^draft: null$/draft: "My own words"/', offer(week)) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    expect((await cli("auto", "run", "cara-2026-12")).stdout).toBe("skipped: you saved a draft meanwhile");
    const shown = JSON.parse((await cli("show", "cara-2026-12", "--json")).stdout!);
    expect(shown.draft).toBe("My own words");
    expect(shown.slots.map((l: { id: string }) => l.id)).toEqual(["l1"]);
    expect(shown.notes).toContain(`Auto: added ${shortDate(week)} 10:00 (Offered).`);
    expect(shown.notes).toContain(`Auto: took back ${shortDate(week)} 10:00, draft not used`);
    const mark = handled()[`p:${CARA}`];
    expect(mark).toMatchObject({ outcome: "skipped", reason: "you saved a draft meanwhile" });
    expect(JSON.parse(readFileSync(join(runsFolder(), `${mark.runId}.json`), "utf8"))).toMatchObject({ outcome: "skipped", undone: "cleared", added: [{ lessonId: "l2", date: week }] });
  });

  test("the lessons change while it runs: nothing written", async () => {
    const week = addDays(todayIn("Asia/Dubai"), 7);
    await start({ claude: meddling('s/"date":null,"start":null/"date":"2027-02-20","start":null/', offer(week)) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const before = bookingFile().replace('"date":null,"start":null', '"date":"2027-02-20","start":null');
    expect((await cli("auto", "run", "cara-2026-12")).stdout).toBe("skipped: the booking changed while drafting");
    expect(bookingFile()).toBe(before);
  });

  test("auto run while another run is going says so", async () => {
    // A model that waits a while, so the first run is still going.
    const slow = join(bins, "slow-claude");
    writeFileSync(slow, `#!/bin/sh\ncat > /dev/null\nsleep 1\nexit 1\n`);
    chmodSync(slow, 0o755);
    await start({ claude: slow });
    macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } } };
    const first = cli("auto", "run", "cara-2026-12");
    await sleep(100);
    expect(await cli("auto", "run", "cara-2026-12")).toMatchObject({ exitCode: 1, stderr: "An auto draft is being written. Try again in a minute." });
    expect(await first).toMatchObject({ exitCode: 1, stderr: "The AI stopped with an error." });
  });
});

describe("taking back what an unused auto draft changed", () => {
  const ID = "cara-2026-12";
  const week = () => addDays(todayIn("Asia/Dubai"), 7);
  const today = () => todayIn("Asia/Dubai");
  const call = (method: string, input: unknown) => fake.harness.behavior.callRpc(method, input);
  const show = async () => JSON.parse((await cli("show", ID, "--json")).stdout!) as { draft: string | null; slots: { id: string; date: string | null; start: string | null; status: string }[]; notes: string };
  const runs = (): { id: string; outcome: string; undone: string | null; added: { lessonId: string }[] }[] =>
    existsSync(runsFolder()) ? readdirSync(runsFolder()).map((f) => JSON.parse(readFileSync(join(runsFolder(), f), "utf8"))) : [];
  const run = (id: string) => runs().find((r) => r.id === id)!;
  const sends = () => join(data, "plugins", "lessons", "data", "sends");
  const sendRow = (state: string, over: Record<string, unknown> = {}) => {
    mkdirSync(sends(), { recursive: true });
    const row = { send_id: "saaaaaaaaaaaaaaaaaaaa", bookingId: ID, hostId: AIR, mac: "MacBook Air", chatJid: `${CARA}@s.whatsapp.net`, text: "Hi", textHash: "x", dry: false, createdAt: ago(1), handedAt: null, code: null, finishedAt: null, state, ...over };
    writeFileSync(join(sends(), `${row.send_id}.json`), JSON.stringify(row));
  };
  /** One auto run through the CLI that drafted; returns its run id. */
  const drafted = async () => {
    const out = await cli("auto", "run", ID);
    expect(out.stdout).toMatch(/^drafted/);
    return handled()[`p:${CARA}`].runId!;
  };
  const tookBack = (date: string) => `- ${today()}: Auto: took back ${shortDate(date)} 10:00, draft not used`;

  test("clearing the auto draft on the page takes back its lesson with a dated note", async () => {
    await start({ claude: fakeClaude(bins, [offer(week())]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const runId = await drafted();
    const b = await show();
    await call("booking_patch", { id: ID, patch: { draft: null }, baseDraft: b.draft });
    const after = await show();
    expect(after.draft).toBeNull();
    expect(after.slots.map((l) => l.id)).toEqual(["l1"]);
    expect(after.notes).toContain(tookBack(week()));
    expect(run(runId).undone).toBe("cleared");
    expect(hostCalls().filter((c) => SENDS_OR_CREATES(c.method))).toEqual([]);
  });

  test("clearing it with the CLI takes back a moved lesson to how it was", async () => {
    const w = week();
    const move = JSON.stringify({ reply: "Hi Cara! How about 10:00 that day?", no_reply_reason: null, lessons: [{ action: "set", lesson: "l1", date: w, start: "10:00", status: "offered" }], note: null, left_for_you: null });
    await start({ claude: fakeClaude(bins, [move]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const runId = await drafted();
    expect((await show()).slots).toEqual([expect.objectContaining({ id: "l1", date: w, start: "10:00", status: "offered" })]);
    expect((await cli("set", ID, "draft=")).exitCode).toBe(0);
    const after = await show();
    expect(after.draft).toBeNull();
    expect(after.slots).toEqual([expect.objectContaining({ id: "l1", date: null, start: null, status: "requested" })]);
    expect(after.notes).toContain(`- ${today()}: Auto: took back l1 at ${shortDate(w)} 10:00 (now no date, Requested), draft not used`);
    expect(run(runId).undone).toBe("cleared");
  });

  test("clearing a draft you edited takes nothing back", async () => {
    await start({ claude: fakeClaude(bins, [offer(week())]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const runId = await drafted();
    const b = await show();
    await call("booking_patch", { id: ID, patch: { draft: "Hi Cara! 10:00 works, see you." }, baseDraft: b.draft });
    await call("booking_patch", { id: ID, patch: { draft: null }, baseDraft: "Hi Cara! 10:00 works, see you." });
    const after = await show();
    expect(after.draft).toBeNull();
    expect(after.slots.map((l) => l.id)).toEqual(["l1", "l2"]);
    expect(after.notes).not.toContain("took back");
    expect(run(runId).undone).toBeNull();
  });

  test("a second run takes back the first run's offer before adding its own", async () => {
    const w8 = addDays(today(), 8);
    await start({ claude: fakeClaude(bins, [offer(week()), offer(w8)]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const first = await drafted();
    expect(await cli("auto", "run", ID)).toMatchObject({ exitCode: 0, stdout: `drafted\nAuto added: ${shortDate(w8)}, 10:00, Offered` });
    const after = await show();
    expect(after.slots.filter((l) => l.status === "offered")).toEqual([expect.objectContaining({ date: w8, start: "10:00" })]);
    expect(after.slots.some((l) => l.date === week())).toBe(false);
    expect(after.notes).toContain(tookBack(week()));
    expect(after.notes).toContain(`Auto: added ${shortDate(w8)} 10:00 (Offered).`);
    expect(after.notes.indexOf(tookBack(week()))).toBeLessThan(after.notes.indexOf(`Auto: added ${shortDate(w8)}`));
    expect(after.draft).toBe("Hi Cara! How about 10:00 that day?");
    expect(run(first).undone).toBe("replaced");
    const second = handled()[`p:${CARA}`].runId!;
    expect(run(second)).toMatchObject({ outcome: "drafted", undone: null });
  });

  test("a replacing run with no reply also clears the old auto draft", async () => {
    const quiet = JSON.stringify({ reply: null, no_reply_reason: "They only said thanks.", lessons: [], note: null, left_for_you: null });
    await start({ claude: fakeClaude(bins, [offer(week()), quiet]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const first = await drafted();
    expect((await cli("auto", "run", ID)).stdout).toBe("no-reply: They only said thanks.");
    const after = await show();
    expect(after.draft).toBeNull();
    expect(after.slots.map((l) => l.id)).toEqual(["l1"]);
    expect(after.notes).toContain(tookBack(week()));
    expect(run(first).undone).toBe("replaced");
  });

  test("you answered from your phone: lessons taken back, auto draft cleared", async () => {
    await start({ on: true, claude: fakeClaude(bins, [offer(week())]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const runId = await drafted();
    macs[AIR] = { chats: { [CARA]: { at: new Date().toISOString(), fromMe: true } } };
    tick();
    await until(() => bookingFile().includes("took back"));
    await until(() => run(runId).undone !== null);
    const after = await show();
    expect(after.draft).toBeNull();
    expect(after.slots.map((l) => l.id)).toEqual(["l1"]);
    expect(after.notes).toContain(`- ${today()}: Auto: took back ${shortDate(week())} 10:00, you answered in the chat`);
    expect(run(runId).undone).toBe("answered-elsewhere");
    expect(logs()).toContain(`Auto drafts: ${ID} answered elsewhere`);
    expect(logs()).not.toContain(CARA);
    expect(hostCalls().filter((c) => SENDS_OR_CREATES(c.method))).toEqual([]);
  });

  test("a page send in flight: nothing taken back", async () => {
    await start({ on: true, claude: fakeClaude(bins, [offer(week())]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const runId = await drafted();
    const before = bookingFile();
    macs[AIR] = { chats: { [CARA]: { at: new Date().toISOString(), fromMe: true } } };
    let looks = hostCalls().filter((c) => c.method === "newest").length;
    for (const state of ["handing", "handed", "unknown"]) {
      sendRow(state);
      tick();
      looks += 2;
      await until(() => hostCalls().filter((c) => c.method === "newest").length === looks);
      await sleep(200);
      expect(bookingFile()).toBe(before);
      expect(run(runId).undone).toBeNull();
    }
    // Once it failed (long enough ago), the phone answer counts.
    sendRow("failed", { finishedAt: ago(5) });
    tick();
    await until(() => bookingFile().includes("took back"));
  });

  test("sent within 2 minutes: nothing taken back", async () => {
    await start({ on: true, claude: fakeClaude(bins, [offer(week())]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const runId = await drafted();
    const before = bookingFile();
    macs[AIR] = { chats: { [CARA]: { at: new Date().toISOString(), fromMe: true } } };
    sendRow("sent", { finishedAt: ago(1) });
    tick();
    await until(() => hostCalls().filter((c) => c.method === "newest").length === 2);
    await sleep(200);
    expect(bookingFile()).toBe(before);
    expect(run(runId).undone).toBeNull();
  });

  test("a page send of the auto draft: nothing taken back", async () => {
    const claude = fakeClaude(bins, [offer(week())]);
    await start({ claude });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const runId = await drafted();
    const text = (await show()).draft!;
    // The page handed the draft to the Air; the plugin restarts and reads its result (afterSent).
    await fake.harness.lifecycle.dispose();
    sendRow("handed", { text, handedAt: new Date().toISOString() });
    sendResult = { state: "sent", code: "ok", pressed: true };
    await start({ claude });
    await until(() => bookingFile().includes("Sent from the MacBook Air"));
    const after = await show();
    expect(after.draft).toBeNull();
    expect(after.slots.map((l) => l.id)).toEqual(["l1", "l2"]);
    expect(after.notes).not.toContain("took back");
    expect(run(runId).undone).toBeNull();
  });

  test("auto run refuses while a send on the booking may still go out", async () => {
    const claude = fakeClaude(bins, [offer(week())]);
    await start({ claude });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    for (const state of ["handing", "handed", "unknown"]) {
      sendRow(state);
      expect(await cli("auto", "run", ID)).toMatchObject({ exitCode: 1, stderr: "An auto draft is being written. Try again in a minute." });
    }
    expect(existsSync(join(dirname(claude), "stdin-0"))).toBe(false);
  });

  test("a replacing run that can't read the chat tries again later: the old draft and its lessons stay", async () => {
    await start({ claude: fakeClaude(bins, [offer(week()), offer(addDays(today(), 8))]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const first = await drafted();
    const before = bookingFile();
    macs[AIR].readError = new Error("database is locked");
    expect((await cli("auto", "run", ID)).exitCode).toBe(1);
    expect(bookingFile()).toBe(before);
    expect(run(first).undone).toBeNull();
  });

  test("a Send tap during a replacing run's model call is refused: the old auto draft is already gone", async () => {
    const claude = fakeClaude(bins, [offer(week()), offer(addDays(today(), 8))], [0, 2]);
    await start({ claude });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const first = await drafted();
    const old = (await show()).draft!;
    const second = cli("auto", "run", ID);
    await until(() => existsSync(join(dirname(claude), "stdin-1")), 10_000);
    await expect(call("send_start", { id: ID, chat: "g1", text: old, baseDraft: old })).rejects.toThrow(CHANGED_MEANWHILE);
    expect((await second).stdout).toMatch(/^drafted/);
    expect(run(first).undone).toBe("replaced");
    expect(hostCalls().filter((c) => SENDS_OR_CREATES(c.method))).toEqual([]);
  }, 20_000);

  describe("a page send on its way (before its row is written) makes the booking busy", () => {
    /** An auto draft, its chat due again, and a page Send of it that stays on its way for `ms`. */
    const sendOnItsWay = async (ms: number) => {
      await start({ on: true, claude: fakeClaude(bins, [offer(week()), offer(addDays(today(), 8))]) });
      macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } } };
      const runId = await drafted();
      rmSync(handledFile());
      expect((await cli("auto", "due")).stdout).toBe(`${ID} g1 due`);
      const draft = (await show()).draft!;
      macs[AIR].statusDelay = ms;
      const reads = hostCalls().filter((c) => c.method === "readChat").length;
      const send = call("send_start", { id: ID, chat: "g1", text: draft, baseDraft: draft }).catch((cause: Error) => cause);
      // On its way: past its draft check, waiting on the Macs.
      await until(() => hostCalls().filter((c) => c.method === "readChat").length > reads);
      return { runId, draft, send };
    };

    test("auto due says busy", async () => {
      const { send } = await sendOnItsWay(1500);
      expect((await cli("auto", "due")).stdout).toBe(`${ID} g1 busy`);
      await send;
    });

    test("auto run refuses", async () => {
      const { send, runId } = await sendOnItsWay(1500);
      expect(await cli("auto", "run", ID)).toMatchObject({ exitCode: 1, stderr: AUTO_BUSY });
      expect(run(runId).undone).toBeNull();
      await send;
    });

    test("a phone answer seen meanwhile takes nothing back", async () => {
      const { send, runId, draft } = await sendOnItsWay(3000);
      const before = bookingFile();
      macs[AIR].chats = { [CARA]: { at: new Date().toISOString(), fromMe: true } };
      // The chat read of the answer is slow too: the send starts after the look, during that read.
      const looks = hostCalls().filter((c) => c.method === "newest").length;
      tick();
      await until(() => hostCalls().filter((c) => c.method === "newest").length === looks + 2);
      await sleep(1500);
      expect(bookingFile()).toBe(before);
      expect((await show()).draft).toBe(draft);
      expect(run(runId).undone).toBeNull();
      await send;
    }, 15_000);
  });

  test("a run record that can't be saved is kept: the run isn't repeated and its lesson can still be taken back", async () => {
    await start({ on: true, claude: fakeClaude(bins, [offer(week())]) });
    mkdirSync(runsFolder(), { recursive: true });
    chmodSync(runsFolder(), 0o500);
    try {
      macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } } };
      tick();
      await until(() => existsSync(handledFile()) && handled()[`p:${CARA}`]?.outcome === "drafted");
      expect(logs()).toContain("could not be saved");
      expect(logs()).not.toContain("could not be drafted");
      const b = await show();
      expect(b.slots.map((l) => l.id)).toEqual(["l1", "l2"]);
      await call("booking_patch", { id: ID, patch: { draft: null }, baseDraft: b.draft });
      const after = await show();
      expect(after.slots.map((l) => l.id)).toEqual(["l1"]);
      expect(after.notes).toContain(tookBack(week()));
    } finally {
      chmodSync(runsFolder(), 0o700);
    }
  });

  /** The chat after you wrote `text` in WhatsApp yourself: the client's question, then yours. */
  const youWrote = (text: string) => {
    const at = new Date().toISOString();
    macs[AIR] = {
      chats: { [CARA]: { at, fromMe: true } },
      messages: [
        { id: 1, fromMe: false, at: ago(1), kind: "text", text: "Hi! Any time next week?" },
        { id: 2, fromMe: true, at, kind: "text", text },
      ],
    };
  };

  test("you sent the auto draft from WhatsApp: lessons kept, draft cleared", async () => {
    await start({ on: true, claude: fakeClaude(bins, [offer(week())]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const runId = await drafted();
    // Sent through the page's WhatsApp link, its spacing changed on the way.
    youWrote("Hi Cara!  How about\n10:00 that day? ");
    tick();
    await until(() => !bookingFile().includes("Hi Cara! How about 10:00 that day?"));
    await sleep(200);
    const after = await show();
    expect(after.draft).toBeNull();
    expect(after.slots.map((l) => l.id)).toEqual(["l1", "l2"]);
    expect(after.notes).not.toContain("took back");
    expect(run(runId).undone).toBeNull();
    expect(logs()).toContain(`Auto drafts: ${ID} auto draft sent from WhatsApp`);
    expect(logs()).not.toContain("How about");
    expect(logs()).not.toContain(CARA);
  });

  test("you added a line to the auto draft in WhatsApp: lessons kept", async () => {
    await start({ on: true, claude: fakeClaude(bins, [offer(week())]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const runId = await drafted();
    youWrote("Hi Cara! How about 10:00 that day?\nBring your own boots if you have them.");
    tick();
    await until(() => !bookingFile().includes("Hi Cara! How about 10:00 that day?"));
    await sleep(200);
    const after = await show();
    expect(after.draft).toBeNull();
    expect(after.slots.map((l) => l.id)).toEqual(["l1", "l2"]);
    expect(after.notes).not.toContain("took back");
    expect(run(runId).undone).toBeNull();
  });

  test("you wrote something else from your phone: taken back", async () => {
    await start({ on: true, claude: fakeClaude(bins, [offer(week())]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const runId = await drafted();
    youWrote("Let me check and come back to you.");
    tick();
    await until(() => run(runId).undone !== null);
    const after = await show();
    expect(after.draft).toBeNull();
    expect(after.slots.map((l) => l.id)).toEqual(["l1"]);
    expect(run(runId).undone).toBe("answered-elsewhere");
  });

  test("the chat's text can't be read: taken back as before", async () => {
    await start({ on: true, claude: fakeClaude(bins, [offer(week())]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const runId = await drafted();
    youWrote("Hi Cara! How about 10:00 that day?");
    macs[AIR].readError = new Error("database is locked");
    tick();
    await until(() => run(runId).undone !== null);
    expect(run(runId).undone).toBe("answered-elsewhere");
    expect((await show()).slots.map((l) => l.id)).toEqual(["l1"]);
  });

  test("sent from WhatsApp, the client answered before the tick: the next run keeps the first offer", async () => {
    const w8 = addDays(today(), 8);
    await start({ claude: fakeClaude(bins, [offer(week()), offer(w8)]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const first = await drafted();
    // You sent the auto draft through the WhatsApp link; the client answered at once.
    const sentAt = new Date().toISOString();
    await sleep(5);
    const answeredAt = new Date().toISOString();
    macs[AIR] = {
      chats: { [CARA]: { at: answeredAt, fromMe: false } },
      messages: [
        { id: 1, fromMe: false, at: ago(1), kind: "text", text: "Hi! Any time next week?" },
        { id: 2, fromMe: true, at: sentAt, kind: "text", text: "Hi Cara! How about 10:00 that day?" },
        { id: 3, fromMe: false, at: answeredAt, kind: "text", text: "Could my friend come too, another day?" },
      ],
    };
    expect(await cli("auto", "run", ID)).toMatchObject({ exitCode: 0, stdout: `drafted\nAuto added: ${shortDate(w8)}, 10:00, Offered` });
    const after = await show();
    expect(after.slots.filter((l) => l.status === "offered").map((l) => l.date)).toEqual([week(), w8]);
    expect(after.notes).not.toContain("took back");
    expect(run(first).undone).toBeNull();
    expect(logs()).not.toContain("How about");
  });

  test("sent from WhatsApp, then cleared on the page: lessons kept", async () => {
    await start({ claude: fakeClaude(bins, [offer(week())]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const runId = await drafted();
    youWrote("Hi Cara! How about 10:00 that day?");
    const b = await show();
    await call("booking_patch", { id: ID, patch: { draft: null }, baseDraft: b.draft });
    const after = await show();
    expect(after.draft).toBeNull();
    expect(after.slots.map((l) => l.id)).toEqual(["l1", "l2"]);
    expect(after.notes).not.toContain("took back");
    expect(run(runId).undone).toBeNull();
    expect(logs()).not.toContain("How about");
  });

  describe("the draft archive", () => {
    const archiveDir = () => join(data, "plugins", "lessons", "data", "auto", "archive");
    type Entry = { source: string; text: string; chat: string; kind: string; runId: string | null; files: unknown; at: string; outcome: null | { kind: string; why?: string; text?: string; via?: string } };
    // Whole entries only: a write leaves "<id>.json.tmp" until it is renamed into place.
    const entries = (): Entry[] =>
      existsSync(archiveDir())
        ? readdirSync(archiveDir())
            .filter((f) => /^e[a-z2-7]{20}\.json$/.test(f))
            .map((f) => JSON.parse(readFileSync(join(archiveDir(), f), "utf8")) as Entry)
            .sort((a, b) => a.at.localeCompare(b.at))
        : [];
    const brief = () => entries().map((e) => [e.source, e.text, e.outcome === null ? "open" : (e.outcome.why ?? e.outcome.kind)]);
    const DRAFT = "Hi Cara! How about 10:00 that day?";
    const save = async (draft: string | null) => call("booking_patch", { id: ID, patch: { draft }, baseDraft: (await show()).draft });
    const autoRan = async (answers: string[] = [offer(week())]) => {
      const claude = fakeClaude(bins, answers);
      await start({ claude });
      macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
      return { claude, runId: await drafted() };
    };

    test("a page send links the sent text to the auto entry", async () => {
      const { claude, runId } = await autoRan();
      expect(entries()).toEqual([expect.objectContaining({ source: "auto", text: DRAFT, chat: "g1", runId, kind: "new client, ski, private chat", outcome: null })]);
      expect(entries()[0].files).toEqual({ voice: null, teaching: null, learned: null });
      // You add a line before sending: the auto entry is what gets the sent text.
      const edited = `${DRAFT} Bring gloves.`;
      await save(edited);
      await fake.harness.lifecycle.dispose();
      sendRow("handed", { text: edited, chat: "g1", handedAt: new Date().toISOString() });
      sendResult = { state: "sent", code: "ok", pressed: true };
      await start({ claude });
      await until(() => bookingFile().includes("Sent from the MacBook Air"));
      expect(entries().map((e) => [e.source, e.outcome])).toEqual([
        ["auto", expect.objectContaining({ kind: "sent", text: edited, via: "page" })],
        ["you", expect.objectContaining({ kind: "sent", text: edited, via: "page" })],
      ]);
    });

    test("AI draft, Agent and page saves are archived with their source", async () => {
      await start();
      macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
      await call("draft_start", { id: ID });
      await until(() => entries().length === 1);
      expect((await cli("set", ID, "draft=From the Agent")).exitCode).toBe(0);
      await save("Typed by hand");
      await save("Typed by hand, then more");
      // Saving what is already there is no new draft.
      await save("Typed by hand, then more");
      expect(brief()).toEqual([
        ["ai", "Hi", "replaced"],
        ["agent", "From the Agent", "open"],
        ["you", "Typed by hand, then more", "open"],
      ]);
      await save(null);
      expect(brief().map((e) => e[2])).toEqual(["replaced", "cleared", "cleared"]);
      expect(logs()).not.toContain("Typed by hand");
    });

    test("clearing the auto draft resolves it cleared, from the page and the CLI", async () => {
      await autoRan([offer(week()), offer(week())]);
      await save(null);
      expect(brief()).toEqual([["auto", DRAFT, "cleared"]]);
      await drafted();
      expect((await cli("set", ID, "draft=")).exitCode).toBe(0);
      expect(brief().map((e) => e[2])).toEqual(["cleared", "cleared"]);
    });

    test("a replacing run resolves the old draft replaced, with or without a new one", async () => {
      const quiet = JSON.stringify({ reply: null, no_reply_reason: "They only said thanks.", lessons: [], note: null, left_for_you: null });
      await autoRan([offer(week()), offer(addDays(today(), 8)), quiet]);
      await drafted();
      expect(brief().map((e) => e[2])).toEqual(["replaced", "open"]);
      await cli("auto", "run", ID);
      expect(brief().map((e) => e[2])).toEqual(["replaced", "replaced"]);
    });

    test("answered in the chat: the entry stays open, also past the next auto draft", async () => {
      const claude = fakeClaude(bins, [offer(week()), offer(addDays(today(), 8))]);
      await start({ on: true, claude });
      macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
      const runId = await drafted();
      youWrote("Let me check and come back to you.");
      tick();
      await until(() => run(runId).undone !== null);
      expect(brief()).toEqual([["auto", DRAFT, "open"]]);
      expect((await show()).notes).toContain(`Auto: took back ${shortDate(week())} 10:00, you answered in the chat`);
      macs[AIR] = { chats: { [CARA]: { at: new Date().toISOString(), fromMe: false } } };
      await drafted();
      expect(brief().map((e) => e[2])).toEqual(["open", "open"]);
      await save(null);
      expect(brief().map((e) => e[2])).toEqual(["open", "cleared"]);
    });

    test("sent from WhatsApp then cleared: the entry stays open", async () => {
      await autoRan();
      youWrote(DRAFT);
      await save(null);
      expect(brief()).toEqual([["auto", DRAFT, "open"]]);
    });

    test("an archive that can't be written never fails the draft write", async () => {
      await start();
      mkdirSync(archiveDir(), { recursive: true });
      chmodSync(archiveDir(), 0o500);
      try {
        expect((await cli("set", ID, "draft=Secret words")).exitCode).toBe(0);
        expect((await show()).draft).toBe("Secret words");
        expect(logs()).toContain(`${ID}: the draft archive could not be written`);
        expect(logs()).not.toContain("Secret words");
      } finally {
        chmodSync(archiveDir(), 0o700);
      }
    });

    test("the archive is under plugins/lessons/data/auto/archive and nothing is written to the lessons folder", async () => {
      await start();
      const before = files(root);
      expect((await cli("set", ID, "draft=Hello")).exitCode).toBe(0);
      expect(entries()).toHaveLength(1);
      expect(files(root)).toEqual(before);
    });
  });
});


describe("a lesson with a calendar invite", () => {
  const ID = "cara-2026-12";
  const today = () => todayIn("Asia/Dubai");
  const week = () => addDays(today(), 7);
  const marker = `${ID}/l1`;
  const show = async () => JSON.parse((await cli("show", ID, "--json")).stdout!) as { draft: string | null; slots: { id: string; date: string | null; start: string | null; status: string }[]; notes: string };
  const calendarView = async () => ((await fake.harness.behavior.callRpc("bookings_list", null)) as { calendar: { lastRun: string | null; error: string | null; lessons: Record<string, { state: string }> } }).calendar;
  /** Cara's booking with l1 Offered a week from today at 10:00; `email` on the booking. */
  const offeredFile = (email: string | null = null) =>
    writeFileSync(
      join(root, "bookings", `${ID}.md`),
      `---\nformat: 2\nclient: "Cara"\nwhatsapp: "+${CARA}"\nsport: "ski"\nguests: [{"id":"g1","name":"Cara","whatsapp":"+${CARA}","level":null}]\nslots: [{"id":"l1","date":"${week()}","start":"10:00","status":"offered","sport":"ski","guests":["g1"]}]\ndraft: null\nemail: ${email === null ? "null" : `"${email}"`}\nsample: false\ncreated: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
    );
  /** The event Google holds for l1, a week from today 10:00 in Dubai (06:00 UTC), with a guest. */
  const invitedEvent = (lesson = "l1", date = week()) => ({
    id: `ev-${lesson}`,
    marker: `${ID}/${lesson}`,
    title: "Ski lesson: Cara",
    startUtc: `${date}T06:00:00Z`,
    endUtc: `${date}T08:00:00Z`,
    location: null,
    description: "Ski lesson\nWith: Cara\nLift pass and rental not included.",
    link: null,
    guests: [{ email: "cara@example.com", answer: "needsAction" as const }],
    invitedAt: ago(60),
    confirmed: false,
  });
  const moveL1 = () => JSON.stringify({ reply: "Hi Cara! How about the next day at 10:00?", no_reply_reason: null, lessons: [{ action: "set", lesson: "l1", date: addDays(week(), 1), start: "10:00", status: "offered" }], note: null, left_for_you: null });
  const emails = (cal: FakeConnector) => cal.calls.filter((c) => (c.op === "update" || c.op === "remove") && c.notify === true);
  /** Waits for one more calendar run than `lists` (the sync after a booking change). */
  const nextSync = (cal: FakeConnector, lists: number) => until(() => cal.calls.filter((c) => c.op === "list").length > lists, 10_000).then(() => sleep(200));

  test("an auto set on an invited Offered lesson moves nothing, is left for you, and emails nobody", async () => {
    offeredFile();
    const cal = fakeConnector();
    cal.events_.set("ev-l1", invitedEvent());
    await start({ claude: fakeClaude(bins, [moveL1()]), calendar: cal });
    for (let i = 0; i < 50 && (await calendarView()).lessons[marker]?.state !== "in"; i += 1) await sleep(50);
    expect((await calendarView()).lessons[marker]).toMatchObject({ state: "in" });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const lists = cal.calls.filter((c) => c.op === "list").length;
    const out = await cli("auto", "run", ID);
    expect(out.stdout).toBe("drafted\nLeft for you: Wanted to move l1, which has a calendar invite");
    expect((await show()).slots).toEqual([expect.objectContaining({ id: "l1", date: week(), start: "10:00", status: "offered" })]);
    await nextSync(cal, lists);
    expect(emails(cal)).toEqual([]);
    expect(cal.calls.filter((c) => c.op === "update")).toEqual([]);
  }, 20_000);

  test("sync on but no finished calendar read: every dated Offered lesson counts as invited", async () => {
    offeredFile();
    const cal = fakeConnector();
    cal.failNext("list", "before");
    await start({ claude: fakeClaude(bins, [moveL1()]), calendar: cal });
    for (let i = 0; i < 50 && (await calendarView()).error === null; i += 1) await sleep(50);
    expect((await calendarView()).error).not.toBeNull();
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    expect((await cli("auto", "run", ID)).stdout).toBe("drafted\nLeft for you: Wanted to move l1, which has a calendar invite");
    expect((await show()).slots[0]).toMatchObject({ date: week(), start: "10:00" });
  }, 20_000);

  test("an invite sent just now counts before the next sync has read it", async () => {
    offeredFile("cara@example.com");
    const cal = fakeConnector();
    await start({ claude: fakeClaude(bins, [moveL1()]), calendar: cal });
    for (let i = 0; i < 50 && (await calendarView()).lastRun === null; i += 1) await sleep(50);
    expect((await calendarView()).lessons[marker]).toMatchObject({ state: "none" });
    await fake.harness.behavior.callRpc("calendar_invite", { id: ID, lessons: ["l1"], email: "cara@example.com", source: "booking" });
    expect(cal.calls.filter((c) => c.op === "invite")).toHaveLength(1);
    // The invite wrote a draft under your name: cleared, so an auto run may draft.
    expect((await cli("set", ID, "draft=")).exitCode).toBe(0);
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const lists = cal.calls.filter((c) => c.op === "list").length;
    expect((await cli("auto", "run", ID)).stdout).toBe("drafted\nLeft for you: Wanted to move l1, which has a calendar invite");
    await nextSync(cal, lists);
    expect(emails(cal)).toEqual([]);
  }, 20_000);

  test("taking back keeps a lesson that has an invite now", async () => {
    // l1 as the test booking has it (Requested, no date); the run adds l2 Offered a week from today.
    const cal = fakeConnector();
    await start({ claude: fakeClaude(bins, [offer(week())]), calendar: cal });
    for (let i = 0; i < 50 && (await calendarView()).lastRun === null; i += 1) await sleep(50);
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    expect((await cli("auto", "run", ID)).stdout).toMatch(/^drafted/);
    // The client was invited to l2 (as from the page), and a sync has seen it.
    cal.events_.set("ev-l2", invitedEvent("l2"));
    expect((await cli("calendar", "sync")).exitCode).toBe(0);
    expect((await calendarView()).lessons[`${ID}/l2`]).toMatchObject({ state: "in" });
    const lists = cal.calls.filter((c) => c.op === "list").length;
    expect((await cli("set", ID, "draft=")).exitCode).toBe(0);
    const after = await show();
    expect(after.draft).toBeNull();
    expect(after.slots.map((l) => l.id)).toEqual(["l1", "l2"]);
    expect(after.notes).not.toContain("took back");
    await nextSync(cal, lists);
    expect(emails(cal)).toEqual([]);
    expect(cal.events_.has("ev-l2")).toBe(true);
  }, 20_000);
});


type Listed = {
  rows: { id: string; auto?: unknown }[];
  auto: { present: boolean; on: boolean; quietMinutes: number; files: { key: string; path: string | null; state: string }[]; skip: string[]; problems: string[]; paused: string | null; lastLearn: string | null; study: { running: boolean; line: string | null; error: string | null } | null };
};
const call = (method: string, input: unknown) => fake.harness.behavior.callRpc(method, input);
const list = async () => (await call("bookings_list", null)) as Listed;
const autoOf = async () => (await list()).rows.find((r) => r.id === "cara-2026-12")!.auto;
const answer = (o: Record<string, unknown>) => JSON.stringify({ reply: null, no_reply_reason: null, lessons: [], note: null, left_for_you: null, ...o });

describe("typing holds a booking", () => {
  test("a held booking is not due", async () => {
    await start();
    macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } } };
    expect(await call("auto_hold", { id: "cara-2026-12", typing: true })).toEqual({ ok: true });
    expect((await cli("auto", "due")).stdout).toBe("cara-2026-12 g1 busy");
    expect(await call("auto_hold", { id: "cara-2026-12", typing: false })).toEqual({ ok: true });
    expect((await cli("auto", "due")).stdout).toBe("cara-2026-12 g1 due");
  });

  test("a hold ends after 3 minutes", async () => {
    // The clock too is ours here.
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const from = Date.now();
    await start();
    macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } } };
    await call("auto_hold", { id: "cara-2026-12", typing: true });
    vi.setSystemTime(from + 3 * 60_000 - 1);
    expect((await cli("auto", "due")).stdout).toBe("cara-2026-12 g1 busy");
    vi.setSystemTime(from + 3 * 60_000);
    expect((await cli("auto", "due")).stdout).toBe("cara-2026-12 g1 due");
  });

  test("typing that starts while a run thinks wins: no auto draft, its lesson taken back, your save goes through", async () => {
    const week = addDays(todayIn("Asia/Dubai"), 7);
    const claude = fakeClaude(bins, [offer(week)], [1.5]);
    await start({ claude });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    const running = cli("auto", "run", "cara-2026-12");
    await until(() => existsSync(join(dirname(claude), "stdin-0")), 10_000);
    await call("auto_hold", { id: "cara-2026-12", typing: true });
    expect((await running).stdout).toBe("skipped: you started typing in the reply box");
    const shown = JSON.parse((await cli("show", "cara-2026-12", "--json")).stdout!);
    expect(shown.draft).toBeNull();
    expect(shown.slots.map((l: { id: string }) => l.id)).toEqual(["l1"]);
    expect(shown.notes).toContain(`Auto: took back ${shortDate(week)} 10:00, draft not used`);
    // The box still holds what the page read (no draft): its save is not refused.
    await call("booking_patch", { id: "cara-2026-12", patch: { draft: "My own words" }, baseDraft: null });
    expect(JSON.parse((await cli("show", "cara-2026-12", "--json")).stdout!).draft).toBe("My own words");
  }, 20_000);

  test("the tick leaves a held booking alone", async () => {
    await start({ on: true });
    macs[AIR] = { chats: { [CARA]: { at: ago(5), fromMe: false } } };
    await call("auto_hold", { id: "cara-2026-12", typing: true });
    tick();
    await until(() => hostCalls().length === 2);
    await sleep(200);
    expect(existsSync(join(root, "args"))).toBe(false);
    expect(existsSync(handledFile())).toBe(false);
  });
});

describe("what the page is told", () => {
  const week = () => addDays(todayIn("Asia/Dubai"), 7);
  const drafted = async () => expect((await cli("auto", "run", "cara-2026-12")).stdout).toMatch(/^drafted/);

  test("an auto draft is ready with its change lines; your own draft is not", async () => {
    await start({ claude: fakeClaude(bins, [answer({ reply: "Hi Cara! 10:00?", lessons: [{ action: "add", date: week(), start: "10:00", status: "offered", sport: "ski" }], left_for_you: "A discount question." })]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(1), fromMe: false } } };
    expect(await autoOf()).toBeNull();
    await drafted();
    const want = { state: "ready", lines: [`Auto added: ${shortDate(week())}, 10:00, Offered`], leftForYou: "A discount question.", reason: null };
    expect(await autoOf()).toEqual(want);
    // A save that leaves the draft alone answers with it too.
    expect(await call("booking_patch", { id: "cara-2026-12", patch: { reply_to: null } })).toMatchObject({ auto: want });
    expect(await call("booking_patch", { id: "cara-2026-12", patch: { draft: "My own words" }, baseDraft: "Hi Cara! 10:00?" })).toMatchObject({ auto: null });
    expect(await autoOf()).toBeNull();
  });

  test("no reply needed and skipped show with their reason, until a newer message is seen", async () => {
    await start({ on: true, claude: fakeClaude(bins, [answer({ no_reply_reason: "They only said thanks." }), "not an answer"]) });
    macs[AIR] = { chats: { [CARA]: { at: ago(3), fromMe: false } } };
    expect((await cli("auto", "run", "cara-2026-12")).stdout).toBe("no-reply: They only said thanks.");
    expect(await autoOf()).toEqual({ state: "no-reply", lines: [], leftForYou: null, reason: "They only said thanks." });
    // A later look sees a newer message: the line no longer answers the chat.
    macs[AIR] = { chats: { [CARA]: { at: new Date(Date.now() + 200).toISOString(), fromMe: true } } };
    await cli("auto", "due");
    expect(await autoOf()).toBeNull();
    // A manual run answers the chat as of now, so it has to be past that message.
    await sleep(250);
    await cli("auto", "run", "cara-2026-12");
    expect(await autoOf()).toEqual({ state: "skipped", lines: [], leftForYou: null, reason: "The AI's answer could not be read." });
  });

  const thanks = () => fakeClaude(bins, [answer({ no_reply_reason: "They only said thanks." })]);
  const noReply = { state: "no-reply", lines: [], leftForYou: null, reason: "They only said thanks." };
  const signals = () => fake.harness.inspection.realtimeSignals.filter((s) => s.channel === "lessons-changed").length;
  /**
   * Waits until no page signal has come for 500 ms. macOS can report the test's own file writes made just
   * before the plugin began watching, and the watcher's signal then lands 300 ms later.
   */
  const settled = async () => {
    let count = signals();
    let since = Date.now();
    while (Date.now() - since < 500) {
      await sleep(20);
      if (signals() !== count) [count, since] = [signals(), Date.now()];
    }
  };

  test("no reply needed is hidden while auto drafts are off: nothing would notice a newer message", async () => {
    await start({ on: true, claude: thanks() });
    macs[AIR] = { chats: { [CARA]: { at: ago(3), fromMe: false } } };
    await cli("auto", "run", "cara-2026-12");
    expect(await autoOf()).toEqual(noReply);
    for (const block of ["auto_drafts:\n  on: false\n", ""]) {
      writeFileSync(join(root, "settings.md"), testSettings(`time_zone: Asia/Dubai\n${block}`));
      expect(await autoOf()).toBeNull();
    }
  });

  test("no reply needed is hidden while WhatsApp is off", async () => {
    await start({ on: true, readMacs: "" });
    mkdirSync(dirname(handledFile()), { recursive: true });
    writeFileSync(handledFile(), JSON.stringify({ [`p:${CARA}`]: { at: ago(3), outcome: "skipped", bookingId: "cara-2026-12", runId: null, reason: "x" } }));
    expect(await autoOf()).toBeNull();
  });

  test("a look that sees a newer message than the mark tells open pages, once", async () => {
    await start({ on: true, claude: thanks() });
    macs[AIR] = { chats: { [CARA]: { at: ago(3), fromMe: false } } };
    await cli("auto", "run", "cara-2026-12");
    await settled();
    const before = signals();
    await cli("auto", "due");
    expect(signals()).toBe(before);
    macs[AIR] = { chats: { [CARA]: { at: new Date(Date.now() + 200).toISOString(), fromMe: true } } };
    await cli("auto", "due");
    await until(() => signals() === before + 1);
    await cli("auto", "due");
    expect(signals()).toBe(before + 1);
    expect(await autoOf()).toBeNull();
  });

  test("the card: off without an auto_drafts block", async () => {
    await start();
    expect((await list()).auto).toEqual({ present: false, on: false, quietMinutes: 2, files: [], skip: [], problems: [], paused: null, lastLearn: null, study: null });
  });

  test("the card: files, skip list and every settings problem", async () => {
    await start();
    writeFileSync(join(root, "settings.md"), testSettings('time_zone: Asia/Dubai\none_day_per_week:\n  days: [mon]\nauto_drafts:\n  on: true\n  quiet_minutes: 5\n  study_skip: ["Ben Jones"]\n'));
    const { auto } = await list();
    expect(auto).toMatchObject({ present: true, on: true, quietMinutes: 5, skip: ["Ben Jones"], paused: null, lastLearn: null, study: null });
    expect(auto.files.map((f) => [f.key, f.state])).toEqual([["voice", "unset"], ["teaching", "missing"], ["learned", "missing"]]);
    expect(auto.problems).toEqual(["teaching file ai/teaching.md is missing, so it is left out.", "learned file ai/learned.md is missing, so it is left out.", "one_day_per_week days must be two different days, like [mon, fri]."]);
  });

  test("the card: the paused line is worked out now, not from the last tick", async () => {
    await start({ on: true });
    expect((await list()).auto.paused).toBeNull();
    mkdirSync(runsFolder(), { recursive: true });
    for (let i = 0; i < 60; i++) {
      const id = `r${"a".repeat(18)}${"abcdefgh"[i >> 3]}${"abcdefgh"[i & 7]}`;
      writeFileSync(join(runsFolder(), `${id}.json`), JSON.stringify({ id, bookingId: "cara-2026-12", at: new Date().toISOString() }));
    }
    expect((await list()).auto.paused).toBe("Paused for today: 60 auto drafts written.");
  });

  test("the card: says when there are too many chats to ask about", async () => {
    await start({ on: true });
    const line = "Some chats were not checked for new messages: there are too many to ask about at once.";
    for (let i = 0; i < 199; i++) real(`cara-${i}-2026-12`, `+99955502${String(i).padStart(3, "0")}`);
    expect((await list()).auto.problems).not.toContain(line);
    real("cara-more-2026-12", "+999555030000");
    expect((await list()).auto.problems).toContain(line);
  });
});

describe("the nightly learning run", () => {
  const archiveDir = () => join(data, "plugins", "lessons", "data", "auto", "archive");
  const learnFile = () => join(data, "plugins", "lessons", "data", "auto", "learn.json");
  const learnedFile = () => join(root, "ai", "learned.md");
  const changesFile = () => join(root, "ai", "changes.md");
  const DRAFT = "Hi Cara! How about 10:00 on Monday?";
  const HOUR = 3_600_000;
  const hoursAgo = (h: number) => new Date(Date.now() - h * HOUR).toISOString();
  /** A time zone whose clock reads `hour` now. */
  const zoneAt = (hour: number) => {
    let off = (hour - new Date().getUTCHours() + 24) % 24;
    if (off > 14) off -= 24;
    return off === 0 ? "Etc/GMT" : `Etc/GMT${off > 0 ? "-" : "+"}${Math.abs(off)}`;
  };
  /** `files`: lines under files:, in place of the voice line. */
  const learnSettings = (o: { on?: boolean; zone?: string; voice?: boolean; files?: string } = {}) =>
    writeFileSync(
      join(root, "settings.md"),
      testSettings(`name: Sam\nplace: Snowpeak\ntime_zone: ${o.zone ?? "Asia/Dubai"}\nauto_drafts:\n  on: ${o.on ?? true}\n${o.files !== undefined ? `  files:\n${o.files}` : o.voice === true ? "  files:\n    voice: notes/voice.md\n" : ""}`),
    );
  const B32 = "abcdefghijklmnopqrstuvwxyz234567";
  let seq = 0;
  type Entry = { id: string; source: string; text: string; at: string; conv: string; outcome: null | { kind: string; text?: string; why?: string; via?: string }; learnedAt: string | null };
  const put = (over: Partial<Entry> & { sent?: string | null }): string => {
    const id = `e${"q".repeat(19)}${B32[seq++ % 32]}`;
    const { sent, ...rest } = over;
    const at = rest.at ?? hoursAgo(13);
    const outcome = sent === undefined ? { kind: "sent", text: DRAFT, at, via: "page" } : sent === null ? null : { kind: "sent", text: sent, at, via: "page" };
    mkdirSync(archiveDir(), { recursive: true });
    const e = { id, bookingId: "cara-2026-12", chat: "g1", chatJid: null, conv: "c00000001", at, source: "auto", text: DRAFT, kind: "new client, ski, private chat", runId: null, files: null, outcome, learnedAt: null, ...rest };
    writeFileSync(join(archiveDir(), `${id}.json`), JSON.stringify(e));
    return id;
  };
  const entry = (id: string) => JSON.parse(readFileSync(join(archiveDir(), `${id}.json`), "utf8")) as Entry;
  const edits = (rules: unknown[] = [], teaching: unknown[] = []) => JSON.stringify({ rules, teaching });
  const addRule = (text: string) => ({ action: "add", section: "Clients: new", text, evidence: ["p1", "p2"] });
  /** Two pairs in two conversations: one sent unchanged, one edited. */
  const twoPairs = () => [put({ conv: "c00000001" }), put({ conv: "c00000002", sent: `${DRAFT} Bring gloves.` })];
  const section = (md: string, name: string) => md.split(`## ${name}`)[1]?.split("\n## ")[0] ?? "";
  const calls = (claude: string) => (existsSync(join(dirname(claude), "count")) ? Number(readFileSync(join(dirname(claude), "count"), "utf8")) : 0);
  const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
  /** Every file under a folder with its bytes. */
  const snapshot = (d: string) => Object.fromEntries(files(d).filter((f) => statSync(join(d, f)).isFile()).map((f) => [f, readFileSync(join(d, f), "utf8")]));
  const night = () => vi.advanceTimersByTime(15 * 60_000);
  const withLearned = (md: string = LEARNED_TEMPLATE) => {
    mkdirSync(join(root, "ai"), { recursive: true });
    writeFileSync(learnedFile(), md);
  };

  test("a rule seen in two conversations is written and logged", async () => {
    const claude = fakeClaude(bins, [edits([addRule("Keep replies to two lines.")])]);
    await start({ claude });
    learnSettings();
    withLearned();
    const ids = twoPairs();
    const out = await cli("auto", "learn");
    expect(out).toMatchObject({ exitCode: 0, stdout: "Learned 1 rule from 2 drafts; 1 sent unchanged" });
    const line = "- Keep replies to two lines. <!-- id: r1; seen: c00000001,c00000002 -->";
    expect(section(readFileSync(learnedFile(), "utf8"), "Clients: new")).toContain(line);
    const log = readFileSync(changesFile(), "utf8");
    expect(log).toContain(`## ${todayIn("Asia/Dubai")} ai/learned.md`);
    expect(log).toContain(`- after: ${line}`);
    expect(log).toContain(`- evidence: ${ids.join(", ")}`);
    // The prompt had both pairs, the edit as a diff.
    const prompt = readFileSync(join(dirname(claude), "stdin-0"), "utf8");
    expect(prompt).toContain("p1 (conversation 1, new client, ski, private chat): sent unchanged");
    expect(prompt).toContain("p2 (conversation 2, new client, ski, private chat): edited");
    expect(prompt).toContain("+Bring gloves.");
    // Marked learned, the week counted, the line on the card.
    for (const id of ids) expect(entry(id).learnedAt).not.toBeNull();
    const state = JSON.parse(readFileSync(learnFile(), "utf8"));
    expect(state.lastLine).toBe("Learned 1 rule from 2 drafts; 1 sent unchanged");
    expect(Object.values(state.weeks)).toEqual([{ drafts: 2, unchanged: 1 }]);
    expect((await list()).auto.lastLearn).toBe("Learned 1 rule from 2 drafts; 1 sent unchanged");
    // The log has counts only.
    expect(logs()).toContain("Auto drafts: learning run: 2 drafts, 1 change, 0 edits dropped.");
    expect(logs()).not.toContain("two lines");
    // Learned once: a second run has nothing.
    expect((await cli("auto", "learn")).stdout).toBe("No drafts to learn from");
  });

  test("settings.md, the voice file and every booking file are byte-identical after the run", async () => {
    const claude = fakeClaude(bins, [edits([addRule("Keep replies to two lines.")], [{ action: "add", heading: "Kids", q: "From what age?", a: "From five." }])]);
    await start({ claude });
    learnSettings({ voice: true });
    mkdirSync(join(root, "notes"));
    writeFileSync(join(root, "notes", "voice.md"), "# Voice\n\nShort and warm.\n");
    real("ben-2026-12", "+9995550102");
    // A linked group whose WhatsApp name is not the one in its booking file: the run reads it, never renames it.
    const grouped = join(root, "bookings", "ben-2026-12.md");
    writeFileSync(grouped, readFileSync(grouped, "utf8").replace("draft: null\n", 'draft: null\ngroups: [{"id":"c1","jid":"120363000001@g.us","name":"Old name"}]\n'));
    macs[AIR] = { groupName: "New name" };
    withLearned();
    twoPairs();
    const watched = ["settings.md", join("notes", "voice.md"), ...readdirSync(join(root, "bookings")).map((f) => join("bookings", f))];
    const before = watched.map((f) => hash(join(root, f)));
    expect((await cli("auto", "learn")).stdout).toBe("Learned 2 rules from 2 drafts; 1 sent unchanged");
    expect(watched.map((f) => hash(join(root, f)))).toEqual(before);
    expect(hostCalls().filter((c) => c.method === "readGroup").map((c) => c.input)).toContainEqual({ jid: "120363000001@g.us", limit: 60 });
    // Only the two files and the log were written in the lessons folder.
    expect(readFileSync(join(root, "ai", "teaching.md"), "utf8")).toContain("- **Q:** From what age? **A:** From five. <!-- id: t1 -->");
    expect(readdirSync(join(root, "ai")).sort()).toEqual(["changes.md", "learned.md", "teaching.md"]);
  });

  test("a teaching path that is settings.md: settings.md is never written, the default is, and the card says why", async () => {
    const claude = fakeClaude(bins, [edits([], [{ action: "add", heading: "Kids", q: "From what age?", a: "From five." }])]);
    await start({ claude });
    learnSettings({ files: `    teaching: ${join(root, "Settings.md")}\n` });
    withLearned();
    twoPairs();
    const before = hash(join(root, "settings.md"));
    expect((await cli("auto", "learn")).exitCode).toBe(0);
    expect(hash(join(root, "settings.md"))).toBe(before);
    expect(readFileSync(join(root, "ai", "teaching.md"), "utf8")).toContain("From five.");
    expect((await list()).auto.problems).toContain(`auto_drafts files teaching ${join(root, "Settings.md")} is settings.md; the learning run writes it, so ai/teaching.md is used.`);
  });

  test("an edit naming a client is dropped", async () => {
    const claude = fakeClaude(bins, [edits([addRule("Call Cara by her first name.")])]);
    await start({ claude });
    learnSettings();
    withLearned();
    twoPairs();
    expect((await cli("auto", "learn")).stdout).toBe("Nothing new from 2 drafts; 1 sent unchanged");
    expect(readFileSync(learnedFile(), "utf8")).toBe(LEARNED_TEMPLATE);
    expect(existsSync(changesFile())).toBe(false);
    expect(logs()).toContain("Auto drafts: learning run: 2 drafts, 0 changes, 1 edit dropped.");
  });

  const bigLearned = () => {
    const rules = Array.from({ length: 70 }, (_, i) => `- Keep replies friendly, warm and short in every chat. <!-- id: r${i + 1}; seen: c00000001,c00000002 -->`);
    return { rules, md: `# Learned\n\n## Clients: new\n\n${rules.join("\n")}\n\n## ${SEEN_ONCE}\n` };
  };

  test("compaction that loses a rule is refused and the file keeps its old text", async () => {
    const { rules, md } = bigLearned();
    const lost = `<file>\n# Learned\n\n## Clients: new\n\n${rules.slice(1).join("\n")}\n\n## ${SEEN_ONCE}\n</file>`;
    const claude = fakeClaude(bins, [edits([addRule("Keep replies to two lines.")]), lost]);
    await start({ claude });
    learnSettings();
    withLearned(md);
    twoPairs();
    expect((await cli("auto", "learn")).stdout).toBe("Nothing new from 2 drafts; 1 sent unchanged");
    expect(calls(claude)).toBe(2);
    expect(readFileSync(join(dirname(claude), "stdin-1"), "utf8")).toMatch(/copy every line without an id unchanged/i);
    expect(readFileSync(learnedFile(), "utf8")).toBe(md);
    expect(existsSync(changesFile())).toBe(false);
  });

  test("a compaction that keeps every rule is written", async () => {
    const { rules, md } = bigLearned();
    const added = "- Keep replies to two lines. <!-- id: r71; seen: c00000001,c00000002 -->";
    const merged = `- Keep replies friendly. <!-- id: r1+r2; seen: c00000001,c00000002 -->`;
    const kept = `# Learned\n\n## Clients: new\n\n${[merged, ...rules.slice(2), added].join("\n")}\n\n## ${SEEN_ONCE}\n`;
    const claude = fakeClaude(bins, [edits([addRule("Keep replies to two lines.")]), `<file>\n${kept}</file>`]);
    await start({ claude });
    learnSettings();
    withLearned(md);
    twoPairs();
    expect((await cli("auto", "learn")).stdout).toBe("Learned 1 rule from 2 drafts; 1 sent unchanged");
    expect(readFileSync(learnedFile(), "utf8")).toBe(kept);
    const log = readFileSync(changesFile(), "utf8");
    expect(log).toContain(`- after: ${added}`);
    expect(log).toContain(`- after: ${merged}`);
  });

  test("entries younger than 12 hours wait", async () => {
    const claude = fakeClaude(bins, [edits()]);
    await start({ claude });
    learnSettings();
    const reply = "Hi Cara, sure, Monday works.";
    macs[AIR] = { messages: [{ id: 1, fromMe: false, at: hoursAgo(14), kind: "text", text: "Any time Monday?" }, { id: 2, fromMe: true, at: hoursAgo(12.5), kind: "text", text: reply }] };
    const quiet = put({ at: hoursAgo(50), sent: null });
    const answered = put({ at: hoursAgo(13), sent: null });
    const youngSent = put({ at: hoursAgo(2), text: "Young draft, sent.", sent: "Young draft, sent." });
    const youngOpen = put({ at: hoursAgo(5), text: "Young draft, open.", sent: null });
    expect((await cli("auto", "learn")).stdout).toBe("Nothing new from 2 drafts; 0 sent unchanged");
    expect(entry(quiet)).toMatchObject({ outcome: { kind: "not-used", why: "no-message" } });
    expect(entry(answered)).toMatchObject({ outcome: { kind: "sent", text: reply, via: "chat" } });
    expect(entry(quiet).learnedAt).not.toBeNull();
    expect(entry(answered).learnedAt).not.toBeNull();
    expect(entry(youngSent).learnedAt).toBeNull();
    expect(entry(youngOpen)).toMatchObject({ outcome: null, learnedAt: null });
    const prompt = readFileSync(join(dirname(claude), "stdin-0"), "utf8");
    expect(prompt).toContain("p2 (conversation 1, new client, ski, private chat): replaced");
    expect(prompt).not.toContain("Young draft");
    expect(prompt).not.toContain("p3 (");
    // The reply was a sent draft: no Q and A.
    expect(prompt).not.toContain("Any time Monday?");
  });

  test("an auto draft edited then sent counts once", async () => {
    const claude = fakeClaude(bins, [edits()]);
    await start({ claude });
    learnSettings();
    const edited = `${DRAFT} Bring gloves.`;
    put({ sent: edited });
    put({ source: "you", text: edited, sent: edited });
    expect((await cli("auto", "learn")).stdout).toBe("Nothing new from 1 draft; 0 sent unchanged");
    expect(readFileSync(join(dirname(claude), "stdin-0"), "utf8")).not.toContain("p2 (");
    expect(Object.values(JSON.parse(readFileSync(learnFile(), "utf8")).weeks)).toEqual([{ drafts: 1, unchanged: 0 }]);
  });

  test("a second run the same night does nothing", async () => {
    const claude = fakeClaude(bins, [edits(), edits()]);
    await start({ claude });
    const zone = zoneAt(3);
    learnSettings({ zone });
    put({});
    night();
    await until(() => existsSync(learnFile()) && JSON.parse(readFileSync(learnFile(), "utf8")).lastLine !== null);
    expect(JSON.parse(readFileSync(learnFile(), "utf8"))).toMatchObject({ lastDate: todayIn(zone), lastLine: "Nothing new from 1 draft; 1 sent unchanged" });
    put({});
    night();
    await sleep(300);
    expect(calls(claude)).toBe(1);
  });

  test("dry run writes nothing and calls no model", async () => {
    const claude = fakeClaude(bins, [edits()]);
    await start({ claude });
    learnSettings();
    withLearned();
    macs[AIR] = { messages: [{ id: 1, fromMe: true, at: hoursAgo(12.5), kind: "text", text: "Hi Cara, sure, Monday works." }] };
    twoPairs();
    put({ at: hoursAgo(13), sent: null });
    const before = [snapshot(root), snapshot(data)];
    const out = await cli("auto", "learn", "--dry-run");
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toMatch(/^Dry run, nothing written: 3 drafts \(1 unchanged, 1 edited, 1 replaced, 0 not used\); prompt \d+ characters\.$/);
    expect([snapshot(root), snapshot(data)]).toEqual(before);
    expect(calls(claude)).toBe(0);
  });

  test("with on: false the night run does nothing", async () => {
    const claude = fakeClaude(bins, [edits()]);
    await start({ claude });
    learnSettings({ on: false, zone: zoneAt(3) });
    const id = put({});
    night();
    await sleep(300);
    expect(calls(claude)).toBe(0);
    expect(existsSync(learnFile())).toBe(false);
    expect(entry(id).learnedAt).toBeNull();
  });
});

describe("the one-time study", () => {
  const G1 = "120363000001@g.us";
  const G2 = "120363000002@g.us";
  const learnedFile = () => join(root, "ai", "learned.md");
  const teachingFile = () => join(root, "ai", "teaching.md");
  const changesFile = () => join(root, "ai", "changes.md");
  const studyFile = () => join(data, "plugins", "lessons", "data", "auto", "study.json");
  const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
  const snapshot = (d: string) => Object.fromEntries(files(d).filter((f) => statSync(join(d, f)).isFile()).map((f) => [f, readFileSync(join(d, f), "utf8")]));
  const calls = (claude: string) => (existsSync(join(dirname(claude), "count")) ? Number(readFileSync(join(dirname(claude), "count"), "utf8")) : 0);
  const section = (md: string, name: string) => md.split(`## ${name}`)[1]?.split("\n## ")[0] ?? "";
  const studySettings = (block = '  on: false\n  study_skip: ["Ben Jones"]\n') => writeFileSync(join(root, "settings.md"), testSettings(`name: Sam\nplace: Snowpeak\ntime_zone: Asia/Dubai\nauto_drafts:\n${block}`));
  const read = (over: Partial<StudyRead> = {}): StudyRead => ({
    chats: [
      { kind: "group", phone: null, jid: G1, title: "Anna Ski Lesson", names: ["Anna Smith"], mine: 9, theirs: 4, firstAt: "2025-03-02T09:00:00.000Z", lastAt: "2026-12-20T10:00:00.000Z", samples: [{ before: "Who is in on Sunday?", mine: "Count me in! Lift at 9." }] },
      { kind: "group", phone: null, jid: G2, title: "Snowpeak crew", names: ["Eve Stone"], mine: 7, theirs: 3, firstAt: "2026-01-02T09:00:00.000Z", lastAt: "2026-12-01T10:00:00.000Z", samples: [{ before: "Snow tomorrow?", mine: "Lots! Bring goggles." }] },
      { kind: "person", phone: "9995550300", jid: "9995550300@s.whatsapp.net", title: null, names: ["Dan Brown"], mine: 5, theirs: 1, firstAt: "2026-11-02T09:00:00.000Z", lastAt: "2026-11-03T10:00:00.000Z", samples: [{ before: null, mine: "Hi Dan" }] },
    ],
    from: "2025-03-02T09:00:00.000Z",
    to: "2026-12-20T10:00:00.000Z",
    skipped: 1,
    total: 3,
    ...over,
  });
  const style = (rules: string[]) => JSON.stringify({ style: rules });
  const SUMMARY = "Read 3 chats from 2025-03-02 to 2026-12-20; skipped 1.";

  test("study dry run prints the date range and writes nothing", async () => {
    const claude = fakeClaude(bins, [style(["Short."])]);
    await start({ claude });
    studySettings();
    // The Mac with the larger read is used.
    macs[AIR] = { study: read({ total: 2, skipped: 9 }) };
    macs[PRO] = { study: read() };
    const before = [snapshot(root), snapshot(data)];
    const out = await cli("study", "--dry-run");
    expect(out).toMatchObject({ exitCode: 0 });
    expect(out.stdout).toBe([SUMMARY, "New clients: 0 chats", "Returning clients: 0 chats", "People you know: 0 chats", "New contacts and strangers: 1 chat, too few to study", "Groups: 2 chats"].join("\n"));
    expect([snapshot(root), snapshot(data)]).toEqual(before);
    expect(calls(claude)).toBe(0);
    expect(hostCalls().map((c) => [c.hostId, c.method, c.input])).toEqual([
      [AIR, "studyRead", { skip: ["Ben Jones"], perChat: 20 }],
      [PRO, "studyRead", { skip: ["Ben Jones"], perChat: 20 }],
    ]);
  });

  test("study writes learned.md from the template headings with style rules under Groups, logs changes.md and never writes settings.md", async () => {
    // "ski" is a word of a group's title, not of a person's name: it passes.
    const claude = fakeClaude(bins, [style(["Short and warm.", "Keeps ski talk light.", ""])]);
    await start({ claude });
    studySettings();
    macs[AIR] = { study: read() };
    const watched = ["settings.md", ...readdirSync(join(root, "bookings")).map((f) => join("bookings", f))];
    const before = watched.map((f) => hash(join(root, f)));
    const out = await cli("study");
    const lines = [
      SUMMARY,
      "Style for new clients: too few chats",
      "Style for returning clients: too few chats",
      "Style for people you know: too few chats",
      "Style for new contacts and strangers: too few chats",
      "Style for groups: 2 rules",
    ].join("\n");
    expect(out).toMatchObject({ exitCode: 0, stdout: lines });
    const md = readFileSync(learnedFile(), "utf8");
    expect([...md.matchAll(/^## (.*)$/gm)].map((m) => m[1])).toEqual([...LEARNED_TEMPLATE.matchAll(/^## (.*)$/gm)].map((m) => m[1]));
    const seen = [convId("study", G1), convId("study", G2)].join(",");
    expect(section(md, "Groups")).toContain(`- Short and warm. <!-- id: s1; seen: ${seen} -->\n- Keeps ski talk light. <!-- id: s2; seen: ${seen} -->`);
    expect(readFileSync(teachingFile(), "utf8")).toBe(TEACHING_TEMPLATE);
    const log = readFileSync(changesFile(), "utf8");
    expect(log).toContain(`## ${todayIn("Asia/Dubai")} ai/learned.md`);
    expect(log).toContain(`- after: - Short and warm. <!-- id: s1; seen: ${seen} -->`);
    expect(watched.map((f) => hash(join(root, f)))).toEqual(before);
    expect(readdirSync(join(root, "ai")).sort()).toEqual(["changes.md", "learned.md", "teaching.md"]);
    // One model call, for the groups; the prompt has the samples.
    expect(calls(claude)).toBe(1);
    expect(readFileSync(join(dirname(claude), "stdin-0"), "utf8")).toContain("Them: Who is in on Sunday?\n  You: Count me in! Lift at 9.");
    // The card's line, kept in the plugin's data.
    expect(JSON.parse(readFileSync(studyFile(), "utf8"))).toMatchObject({ line: lines, error: null });
    expect((await list()).auto.study).toEqual({ running: false, line: lines, error: null });
    // The log has counts only.
    expect(logs()).toContain("Auto drafts: study: 3 chats, 2 rules, 0 answers, 0 kinds rejected.");
    expect(logs()).not.toContain("Short and warm");
  });

  test("a rejected kind leaves its section as it was", async () => {
    const claude = fakeClaude(bins, [style(["Greets Anna first.", "Short."])]);
    await start({ claude });
    studySettings();
    macs[AIR] = { study: read() };
    mkdirSync(join(root, "ai"), { recursive: true });
    const was = LEARNED_TEMPLATE.replace("## Groups\n\n<!-- How you write in group chats. -->\n", "## Groups\n\n<!-- How you write in group chats. -->\n\n- Old. <!-- id: s1; seen: c1,c2 -->\n");
    writeFileSync(learnedFile(), was);
    const out = await cli("study");
    expect(out.stdout).toContain("Style for groups: rejected (it named a person from the chats)");
    expect(readFileSync(learnedFile(), "utf8")).toBe(was);
    expect(existsSync(changesFile())).toBe(false);
  });

  test("an AI that gives no answer leaves the files as templates and says so", async () => {
    const claude = fakeClaude(bins, []);
    await start({ claude });
    studySettings();
    macs[AIR] = { study: read() };
    const out = await cli("study");
    expect(out).toMatchObject({ exitCode: 0 });
    expect(out.stdout).toContain("Style for groups: failed (no answer from the AI that could be read)");
    expect(readFileSync(learnedFile(), "utf8")).toBe(LEARNED_TEMPLATE);
    expect(existsSync(changesFile())).toBe(false);
  });

  test("a number from the samples rejects the answer too", async () => {
    const claude = fakeClaude(bins, [style(["Says a pass is 450."])]);
    await start({ claude });
    studySettings();
    macs[AIR] = { study: read({ chats: read().chats.map((c) => ({ ...c, samples: [{ before: null, mine: "Lift pass is 450 a day" }] })) }) };
    expect((await cli("study")).stdout).toContain("Style for groups: rejected (it held a number from the chats)");
    expect(existsSync(changesFile())).toBe(false);
  });

  test("a second study replaces the rules the first wrote", async () => {
    const claude = fakeClaude(bins, [style(["Short."]), style(["Warm."])]);
    await start({ claude });
    studySettings();
    macs[AIR] = { study: read() };
    await cli("study");
    await cli("study");
    const groups = section(readFileSync(learnedFile(), "utf8"), "Groups");
    expect(groups).toContain("- Warm. <!-- id: s2;");
    expect(groups).not.toContain("Short.");
  });

  test("client chats teach Q and A, not twice", async () => {
    const qa = JSON.stringify({ qa: [{ heading: "What to bring", q: "What should I bring?", a: "Warm gloves and goggles." }] });
    const claude = fakeClaude(bins, [style(["Friendly."]), qa, style(["Friendly."]), qa]);
    await start({ claude });
    studySettings();
    real("dan-2026-12", "+9995550300");
    const clients = [
      { kind: "person" as const, phone: CARA, jid: `${CARA}@s.whatsapp.net`, title: null, names: ["Cara"], mine: 6, theirs: 3, firstAt: "2026-11-02T09:00:00.000Z", lastAt: "2026-12-03T10:00:00.000Z", samples: [{ before: "What should I bring?", mine: "Warm gloves and goggles." }] },
      { ...read().chats[2], mine: 6 },
    ];
    macs[AIR] = { study: read({ chats: clients }) };
    const out = await cli("study");
    expect(out.stdout).toContain("Style for new clients: 1 rule");
    expect(out.stdout).toContain("Teaching from new clients: 1 answer");
    expect(readFileSync(join(dirname(claude), "stdin-1"), "utf8")).toContain('{"qa": [');
    await cli("study");
    const teaching = readFileSync(teachingFile(), "utf8");
    expect(teaching.match(/What should I bring\?/g)).toHaveLength(1);
    expect(section(teaching, "What to bring")).toContain("- **Q:** What should I bring? **A:** Warm gloves and goggles. <!-- id: t1 -->");
  });

  test("refuses while study_skip has a problem, and says why on the card", async () => {
    const claude = fakeClaude(bins, [style(["Short."])]);
    await start({ claude });
    studySettings("  on: false\n  study_skip: Ben\n");
    macs[AIR] = { study: read() };
    const out = await cli("study");
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toMatch(/^The study did not run: settings\.md's auto_drafts study_skip must be a list/);
    expect(hostCalls()).toEqual([]);
    expect(calls(claude)).toBe(0);
    expect((await list()).auto.study).toMatchObject({ running: false, error: out.stderr });
  });

  test("needs the auto_drafts block, and a Mac to read", async () => {
    await start();
    expect(await cli("study")).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("auto_drafts") });
    studySettings();
    expect(await cli("study")).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("No Mac could read WhatsApp") });
    await fake.harness.lifecycle.dispose();
    await start({ readMacs: "" });
    studySettings();
    expect(await cli("study")).toMatchObject({ exitCode: 1, stderr: WHATSAPP_OFF });
  });

  test("Run study during a learning run says so", async () => {
    const claude = fakeClaude(bins, [style(["Short."])]);
    await start({ claude });
    studySettings();
    // The learning run reads Cara's chat slowly: it is still going when Run study is pressed.
    macs[AIR] = { study: read(), delay: 600 };
    const learning = cli("auto", "learn");
    await sleep(150);
    await expect(call("study_start", {})).rejects.toThrow("A learning run is going now. Try again when it ends.");
    await learning;
    expect(calls(claude)).toBe(0);
    expect(hostCalls().filter((c) => c.method === "studyRead")).toEqual([]);
  });

  test("study_start runs it once in the background and the card shows its line", async () => {
    const claude = fakeClaude(bins, [style(["Short."])]);
    await start({ claude });
    studySettings();
    macs[AIR] = { study: read(), delay: 300 };
    expect(await call("study_start", {})).toEqual({ running: true });
    expect(await call("study_start", {})).toEqual({ running: true });
    expect((await list()).auto.study).toMatchObject({ running: true });
    expect(await cli("study")).toMatchObject({ exitCode: 1, stderr: "A study is running now. Try again when it ends." });
    const end = Date.now() + 3000;
    while ((await list()).auto.study?.running !== false && Date.now() < end) await sleep(20);
    expect((await list()).auto.study).toMatchObject({ running: false, line: expect.stringContaining("Style for groups: 1 rule"), error: null });
    expect(calls(claude)).toBe(1);
    expect(hostCalls().filter((c) => c.method === "studyRead")).toHaveLength(2);
  });
});
