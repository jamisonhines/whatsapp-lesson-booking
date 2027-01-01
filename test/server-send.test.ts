// send_check, send_start and send_checked through the plugin, with a fake host entry on each
// Mac: what each Mac says about itself, its chat read, the send call and the sender's result.
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import plugin from "../server";
import type { ChatRead, GroupRead } from "../src/chat";
import type { MacState, SendResult } from "../src/send-contract";
import { CHANGED_MEANWHILE } from "../src/booking";
import { SEND_NEW_CHAT_REPLY, SEND_REPLY_TEXT_ONLY, TEST_RUN_CLIENT_ONLY } from "../src/send-words";
import { newSendId, textHash, type SendRow } from "../src/sends";
import { testSettings } from "./helpers/rules";

const AIR = "host_air1";
const PRO = "host_pro1";
const JID = "999555010559@s.whatsapp.net";
const LID = "88880000111@lid";
const DRAFT = "Hi! What time suits you on the 14th?";
const OK: MacState = {
  idleSeconds: 600, locked: false, displayAsleep: false, onPower: true, whatsappRunning: true, whatsappVersion: "27.1.19",
  versionProven: true, senderInstalled: true, senderFresh: true, senderBusy: false, axTrusted: true, allowJids: [JID, LID], groups: false, allowGroups: null, create: false, createProven: false,
};
const read = (jid: string | null, newestAt = "2026-12-20T10:00:00.000Z"): ChatRead => ({
  chats: [{ jid: JID, name: "SNOWBOX" }, { jid: LID, name: "SNOWBOX" }],
  messages: [{ id: 1, fromMe: false, at: newestAt, kind: "text", text: "Ok" }],
  total: 1,
  newestAt,
  newestJid: jid,
  readAt: "2026-12-20T12:00:00.000Z",
});

// chats: a chat read by phone digits (a booking's other people); chat: any other number.
type Mac = { group?: GroupRead | Error; status?: MacState | Error; chat?: ChatRead | Error; chats?: Record<string, ChatRead>; send?: Error | "hang"; result?: SendResult | Error };
let root: string;
let data: string;
let fake: ReturnType<typeof createFakePluginHost>;
let macs: Record<string, Mac>;

const booking = (id: string, draft: string | null, extra = "") =>
  writeFileSync(
    join(root, "bookings", `${id}.md`),
    `---\nformat: 2\nclient: "SNOWBOX.CO"\nwhatsapp: "+999 555 010 559"\nsport: "ski"\nguests: [{"id":"g1","name":"SNOWBOX.CO","whatsapp":"+999 555 010 559","level":null}]\nslots: []\ndraft: ${draft === null ? "null" : JSON.stringify(draft)}\nemail: null\nsample: false\n${extra}created: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
  );

async function start(readMacs = `${AIR}=MacBook Air,${PRO}=MacBook Pro`): Promise<void> {
  fake = createFakePluginHost({
    pluginId: "lessons",
    dataDir: data,
    settings: { lessonsPath: root, readMacs },
    experimental_callHostRpc: async (c: { method: string; hostId: string; input: unknown }) => {
      const m = macs[c.hostId];
      if (m === undefined) throw new Error("not connected");
      const phone = (c.input as { phone?: string } | null)?.phone;
      const v = c.method === "status" ? m.status : c.method === "readChat" ? (phone !== undefined ? m.chats?.[phone] : undefined) ?? m.chat : c.method === "readGroup" ? m.group : c.method === "sendResult" ? m.result ?? { state: "pending", code: null, pressed: null } : c.method === "send" ? m.send : undefined;
      if (v === "hang") return new Promise(() => undefined);
      if (v instanceof Error) throw v;
      if (c.method === "send") return { handed: true };
      if (v === undefined) throw new Error(`no fake for ${c.method}`);
      return v;
    },
  } as unknown as Parameters<typeof createFakePluginHost>[0]);
  await plugin(fake.bb);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "lessons-send-"));
  data = mkdtempSync(join(tmpdir(), "lessons-data-"));
  mkdirSync(join(root, "bookings"));
  writeFileSync(join(root, "settings.md"), testSettings());
  writeFileSync(join(root, "CONTEXT.md"), "# Room\n\n## Price list (locked)\n\n| 1 | $110 | $100 |\n");
  booking("van-2026-12", DRAFT, 'reply_to: {"id":1,"at":"2026-12-20T10:00:00.000Z","fromMe":false,"text":"Ok"}\n');
  macs = { [AIR]: { status: OK, chat: read(JID) }, [PRO]: { status: { ...OK, locked: true }, chat: read(JID) } };
  await start();
});

afterEach(async () => {
  await fake.harness.lifecycle.dispose();
});

const call = (method: string, input: unknown = null) => fake.harness.behavior.callRpc(method, input);
const sends = () => fake.harness.inspection.experimental_hostRpcCalls.filter((c) => c.method === "send");
const rows = (): SendRow[] => {
  try {
    return readdirSync(join(data, "plugins", "lessons", "data", "sends")).map((f) => JSON.parse(readFileSync(join(data, "plugins", "lessons", "data", "sends", f), "utf8")) as SendRow);
  } catch {
    return [];
  }
};
const file = () => readFileSync(join(root, "bookings", "van-2026-12.md"), "utf8");
const until = async (check: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};
const go = (over: Record<string, unknown> = {}) => call("send_start", { id: "van-2026-12", chat: "g1", text: DRAFT, baseDraft: DRAFT, ...over });

describe("send_start", () => {
  test("a Maybe sent lock left in the old folder still locks the chat", async () => {
    await fake.harness.lifecycle.dispose();
    // As before the first start of this version: nothing in the plugin's own folder yet.
    rmSync(join(data, "plugins"), { recursive: true, force: true });
    const id = newSendId();
    mkdirSync(join(data, "sends"));
    const old = { send_id: id, bookingId: "van-2026-12", chatJid: JID, hostId: AIR, mac: "MacBook Air", text: DRAFT, textHash: textHash(DRAFT), state: "unknown", code: "no_reply", dry: false, createdAt: new Date().toISOString() };
    writeFileSync(join(data, "sends", `${id}.json`), JSON.stringify(old));
    await start();
    const check = (await call("send_check", { id: "van-2026-12" })) as { locked: SendRow | null };
    expect(check.locked?.send_id).toBe(id);
    await expect(go()).rejects.toThrow("This chat has a send that may have gone out.");
    expect(sends()).toHaveLength(0);
  });

  test("happy path: one send to the Air, to the chat with the newest message, then sent clears the draft and adds a note; a tag that did not go with it stays", async () => {
    macs[AIR].chat = read(LID);
    macs[PRO].chat = read(LID);
    const out = (await go()) as { row: SendRow };
    expect(out.row).toMatchObject({ state: "handed", hostId: AIR, mac: "MacBook Air", chatJid: LID, text: DRAFT });
    expect(sends()).toHaveLength(1);
    expect(sends()[0]).toMatchObject({ hostId: AIR, input: { chat_jid: LID, text: DRAFT, dry: false } });
    expect((sends()[0].input as { send_id: string }).send_id).toBe(out.row.send_id);
    macs[AIR].result = { state: "sent", code: "ok", pressed: true };
    await until(() => rows()[0]?.state === "sent");
    await until(() => file().includes("Sent to SNOWBOX.CO from the MacBook Air: Hi! What time suits you on the 14th?"));
    expect(file()).toContain("draft: null");
    // 2f part 2: the tag is cleared only when the send replied to it. This one (an old shape the
    // page cannot read) was never on the sent chat, so nothing replied to it.
    expect(out.row.reply).toBe(false);
    expect(sends()[0].input).not.toHaveProperty("reply");
    expect(file()).toContain("reply_to: {");
  });

  test("a send that finishes while settings.md is missing prices still clears the draft and adds the note", async () => {
    await go();
    // The price table breaks while the Mac is sending.
    writeFileSync(join(root, "settings.md"), "---\ncurrency: USD\nlesson_minutes: 120\nstarts: [\"10:00\", \"12:00\", \"15:00\"]\n---\n");
    macs[AIR].result = { state: "sent", code: "ok", pressed: true };
    await until(() => rows()[0]?.state === "sent");
    await until(() => file().includes("Sent to SNOWBOX.CO from the MacBook Air: Hi! What time suits you on the 14th?"));
    expect(file()).toContain("draft: null");
    expect(file()).toContain("draft_for: null");
  });

  const NO_PRICES = "---\ncurrency: USD\nlesson_minutes: 120\nstarts: [\"10:00\", \"12:00\", \"15:00\"]\n---\n";
  const TEXT_TAG = 'reply_to: {"from_me":false,"at":"2026-12-20T10:00:00.000Z","kind":"text","text":"Ok, see you at the lift"}\n';

  test("a reply that finishes while settings.md is missing prices clears the draft and the tagged message", async () => {
    booking("van-2026-12", DRAFT, TEXT_TAG);
    expect(await go()).toMatchObject({ row: { state: "handed", reply: true } });
    writeFileSync(join(root, "settings.md"), NO_PRICES);
    macs[AIR].result = { state: "sent", code: "ok", pressed: true };
    await until(() => file().includes("Sent to SNOWBOX.CO from the MacBook Air, as a reply: Hi! What time suits you on the 14th?"));
    expect(file()).toContain("draft: null");
    expect(file()).not.toContain("see you at the lift");
  });

  test("a newer draft saved while a send runs is kept, even while settings.md is missing prices", async () => {
    booking("van-2026-12", DRAFT, TEXT_TAG);
    expect(await go()).toMatchObject({ row: { state: "handed", reply: true } });
    booking("van-2026-12", "A newer draft from the Agent", TEXT_TAG);
    writeFileSync(join(root, "settings.md"), NO_PRICES);
    macs[AIR].result = { state: "sent", code: "ok", pressed: true };
    await until(() => file().includes("Sent to SNOWBOX.CO from the MacBook Air, as a reply: Hi! What time suits you on the 14th?"));
    expect(file()).toContain('draft: "A newer draft from the Agent"');
    expect(file()).not.toContain("see you at the lift");
  });

  test("Review Focus 1: the send call fails: unknown, the Pro is never tried, the chat locks until I checked", async () => {
    macs[PRO].status = OK;
    macs[AIR].send = new Error("timed out");
    const out = (await go()) as { row: SendRow };
    expect(out.row.state).toBe("unknown");
    expect(sends().map((s) => s.hostId)).toEqual([AIR]);
    const check = (await call("send_check", { id: "van-2026-12" })) as { locked: SendRow | null };
    expect(check.locked?.send_id).toBe(out.row.send_id);
    await expect(go()).rejects.toThrow("This chat has a send that may have gone out. Check WhatsApp, then tap I checked.");
    // 7 minutes later (the job's life on the Mac is over), the check is accepted.
    const p = join(data, "plugins", "lessons", "data", "sends", `${out.row.send_id}.json`);
    writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, "utf8")), createdAt: new Date(Date.now() - 7 * 60_000).toISOString() }));
    await call("send_checked", { id: "van-2026-12", send_id: out.row.send_id });
    expect(rows()[0].state).toBe("checked");
    macs[AIR].send = undefined;
    await expect(go()).rejects.toThrow("The same message went to this chat less than 10 minutes ago.");
  });

  test("Review Focus 2: two taps at once: one row, one send, the other is told", async () => {
    const both = await Promise.allSettled([go(), go()]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(String((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toContain("Already sending.");
    expect(sends()).toHaveLength(1);
    expect(rows()).toHaveLength(1);
    await expect(go()).rejects.toThrow("Already sending.");
  });

  test("Review Focus 3: a newer draft landed since the page read it: refused, nothing handed", async () => {
    booking("van-2026-12", "A newer draft from the Agent");
    await expect(go()).rejects.toThrow(CHANGED_MEANWHILE);
    await expect(go({ text: "A newer draft from the Agent" })).rejects.toThrow(CHANGED_MEANWHILE);
    expect(sends()).toHaveLength(0);
  });

  test("failed: the draft stays and the row keeps the sender's code", async () => {
    await go();
    macs[AIR].result = { state: "failed", code: "chat_not_found", pressed: false };
    await until(() => rows()[0]?.state === "failed");
    expect(rows()[0].code).toBe("chat_not_found");
    expect(file()).toContain(JSON.stringify(DRAFT));
  });

  test("the two Macs disagree about the newest chat: refused, nothing handed", async () => {
    macs[AIR].chat = read(JID, "2026-12-20T09:00:00.000Z");
    macs[PRO].chat = read(LID, "2026-12-20T10:00:00.000Z");
    await expect(go()).rejects.toThrow("The two Macs disagree about which chat is newest. Nothing was sent.");
    expect(sends()).toHaveLength(0);
  });

  test("only a Mac in use is left: a question, no send; with confirm for that Mac it sends; confirm for another Mac asks again", async () => {
    macs[AIR].status = { ...OK, idleSeconds: 5 };
    expect(await go()).toEqual({ ask: { hostId: AIR, mac: "MacBook Air", question: "Send from the MacBook Air? It takes over WhatsApp for a few seconds." } });
    expect(sends()).toHaveLength(0);
    expect(await go({ confirm: PRO })).toMatchObject({ ask: { hostId: AIR } });
    expect(sends()).toHaveLength(0);
    expect(await go({ confirm: AIR })).toMatchObject({ row: { state: "handed", hostId: AIR } });
    expect(sends()).toHaveLength(1);
  });

  test("no Mac can send: the reason, nothing handed", async () => {
    delete macs[AIR];
    await expect(go()).rejects.toThrow("MacBook Air not connected, MacBook Pro locked.");
    expect(sends()).toHaveLength(0);
  });

  test("a draft naming another client is refused", async () => {
    writeFileSync(join(root, "bookings", "lena-2027-01.md"), readFileSync(join(root, "bookings", "van-2026-12.md"), "utf8").replaceAll("SNOWBOX.CO", "Lena Fischer").replaceAll("+999 555 010 559", "+49 151 2345 6789"));
    const text = "Lena Fischer is on the 14th too.";
    booking("van-2026-12", text);
    await expect(go({ text, baseDraft: text })).rejects.toThrow("This draft mentions another client: Lena Fischer");
    expect(sends()).toHaveLength(0);
  });

  test("sample bookings and bookings with no number can't send", async () => {
    writeFileSync(join(root, "bookings", "sam-2026-12.md"), file().replace("sample: false", "sample: true"));
    await expect(call("send_start", { id: "sam-2026-12", chat: "g1", text: DRAFT, baseDraft: DRAFT })).rejects.toThrow("Sample booking: nothing to send to.");
    writeFileSync(join(root, "bookings", "nonum-2026-12.md"), file().replaceAll('"+999 555 010 559"', "null"));
    await expect(call("send_start", { id: "nonum-2026-12", chat: "g1", text: DRAFT, baseDraft: DRAFT })).rejects.toThrow("No WhatsApp number with a country code on this booking.");
  });
});

describe("review fixes", () => {
  test("C1: after a send that may have gone, I checked is refused for 6 minutes, and the sender's late result still lands and unlocks", async () => {
    macs[AIR].send = new Error("timed out");
    const out = (await go()) as { row: SendRow };
    expect(out.row.state).toBe("unknown");
    await expect(call("send_checked", { id: "van-2026-12", send_id: out.row.send_id })).rejects.toThrow(/^Wait until \d\d:\d\d, then check WhatsApp\.$/);
    macs[AIR].result = { state: "sent", code: "ok", pressed: true };
    await until(() => rows()[0]?.state === "sent");
    expect(((await call("send_check", { id: "van-2026-12", rowsOnly: true })) as { locked: SendRow | null }).locked).toBeNull();
  });

  test("I2: the server stamps when it issued the send; the host refuses one older than 30 s", async () => {
    await go();
    const issued = (sends()[0].input as { issued_at: string }).issued_at;
    expect(Math.abs(Date.now() - Date.parse(issued))).toBeLessThan(5000);
  });

  test("I3: a test run that ended unknown never locks real sends", async () => {
    await fake.harness.lifecycle.dispose();
    mkdirSync(join(data, "plugins", "lessons", "data", "sends"), { recursive: true });
    const id = newSendId();
    writeFileSync(join(data, "plugins", "lessons", "data", "sends", `${id}.json`), JSON.stringify({ send_id: id, bookingId: "van-2026-12", hostId: PRO, mac: "MacBook Pro", chatJid: JID, text: "x", textHash: textHash("x"), dry: true, createdAt: new Date().toISOString(), handedAt: null, state: "unknown", code: "no_reply", finishedAt: null }));
    await start();
    expect(await go()).toMatchObject({ row: { state: "handed" } });
  });

  test("I4: the lock is per chat: another booking with the same number can't send while one may have gone", async () => {
    booking("van-2027-01", DRAFT);
    macs[AIR].send = new Error("timed out");
    await go();
    macs[AIR].send = undefined;
    await expect(call("send_start", { id: "van-2027-01", chat: "g1", text: DRAFT, baseDraft: DRAFT })).rejects.toThrow("This chat has a send that may have gone out. Check WhatsApp, then tap I checked.");
    expect(sends()).toHaveLength(1);
  });
});

describe("bb lessons send-test", () => {
  const NOT_ALLOWED = "MacBook Air not allowed to send to this chat yet.";
  test("a sender limited to other chats: the answer names the chat id to allow, as WhatsApp keeps it", async () => {
    macs[AIR] = { status: { ...OK, allowJids: [JID] }, chat: read(LID) };
    const r = await fake.harness.behavior.runCli(["send-test", "van-2026-12", "air"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(new RegExp(`^${NOT_ALLOWED}\\nChat id: ${LID}\\n`));
    expect(sends()).toHaveLength(0);
  });
  test("the page and a real send keep the short words, and other refusals name no id", async () => {
    for (const m of Object.values(macs)) m.chat = read(LID);
    macs[AIR].status = { ...OK, allowJids: [JID] };
    expect(await call("send_check", { id: "van-2026-12", chat: "g1" })).toMatchObject({ available: { kind: "none", reason: `${NOT_ALLOWED.slice(0, -1)}, MacBook Pro locked.` } });
    await expect(go()).rejects.toThrow(/^MacBook Air not allowed to send to this chat yet, MacBook Pro locked\.$/);
    expect((await fake.harness.behavior.runCli(["send-test", "van-2026-12", "pro"])).stderr).toBe("MacBook Pro locked.");
  });
  const cli = (...argv: string[]) => fake.harness.behavior.runCli(argv);
  test("a dry run on the named Mac only, with a fixed text, even when that Mac is in use or WhatsApp is new to it", async () => {
    macs[PRO].status = { ...OK, idleSeconds: 3, versionProven: false };
    const r = await cli("send-test", "van-2026-12", "pro");
    expect(r.exitCode).toBe(0);
    expect(sends()).toHaveLength(1);
    expect(sends()[0]).toMatchObject({ hostId: PRO, input: { dry: true, chat_jid: JID, text: "Lessons Sender test run. Nothing is sent." } });
    expect(r.stdout).toContain("Test run handed to the MacBook Pro");
    expect(rows()[0]).toMatchObject({ dry: true, state: "handed" });
  });
  test("never a real send, and an unknown Mac name is refused", async () => {
    const r = await cli("send-test", "van-2026-12", "imac");
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('No Mac called "imac" in "Macs to read WhatsApp from". Your Macs: MacBook Air, MacBook Pro.');
    expect(sends()).toHaveLength(0);
    await cli("send-test", "van-2026-12", "air");
    expect(sends().every((s) => (s.input as { dry: boolean }).dry === true)).toBe(true);
  });
  test("the Mac is found by its whole label or one word of it, whatever the case", async () => {
    macs[PRO].status = OK;
    const r = await cli("send-test", "van-2026-12", "macbook PRO");
    expect(r.exitCode).toBe(0);
    expect(sends()[0]).toMatchObject({ hostId: PRO });
  });
  test("a word both Macs have asks for the full name", async () => {
    const r = await cli("send-test", "van-2026-12", "macbook");
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('"macbook" matches more than one Mac: MacBook Air, MacBook Pro. Use the full name.');
    expect(sends()).toHaveLength(0);
  });
  test("no Mac named: it says which to give, with or without --probe reply", async () => {
    for (const argv of [["send-test", "van-2026-12"], ["send-test", "van-2026-12", "--probe", "reply"]]) {
      const r = await cli(...argv);
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('Say which Mac, for example "bb lessons send-test <id> air"');
    }
    expect(sends()).toHaveLength(0);
  });
  const SWITCH_FLAGS = [
    ["--no-search", "no_search"],
    ["--no-scroll", "no_scroll"],
    ["--close-window", "close_window"],
    ["--hard-recovery", "hard_recovery"],
  ];
  test("each test switch flag goes into the dry job's test", async () => {
    for (const [flag, key] of SWITCH_FLAGS) {
      const r = await cli("send-test", "van-2026-12", "air", flag);
      expect(r.exitCode).toBe(0);
      expect(sends().at(-1)!.input).toMatchObject({ dry: true, test: { [key]: true } });
      expect((sends().at(-1)!.input as { test: object }).test).toEqual({ [key]: true });
    }
    expect(sends()).toHaveLength(SWITCH_FLAGS.length);
  });
  test("switches go together with --probe search, which needs no tag; a plain run has neither", async () => {
    const r = await cli("send-test", "van-2026-12", "air", "--no-scroll", "--probe", "search", "--close-window");
    expect(r.exitCode).toBe(0);
    expect(sends()[0].input).toMatchObject({ dry: true, probe: "search", test: { no_scroll: true, close_window: true } });
    expect(sends()[0].input).not.toHaveProperty("reply");
    await cli("send-test", "van-2026-12", "air");
    expect(sends()[1].input).not.toHaveProperty("test");
    expect(sends()[1].input).not.toHaveProperty("probe");
  });
  test("a flag with no Mac named says which to give; an unknown flag or a probe with no word hands nothing", async () => {
    for (const flags of [...SWITCH_FLAGS.map(([f]) => [f]), ["--probe", "search"], ["--no-search", "--no-scroll"]]) {
      const r = await cli("send-test", "van-2026-12", ...flags);
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('Say which Mac, for example "bb lessons send-test <id> air"');
    }
    for (const flags of [["--no-send"], ["--probe"], ["--no-search", "extra"], ["--probe", "reply", "--probe", "search"]]) {
      expect((await cli("send-test", "van-2026-12", "air", ...flags)).exitCode).toBe(1);
    }
    expect(sends()).toHaveLength(0);
  });
  test("its result: send-test <id> --result <send id> prints the state and code", async () => {
    await cli("send-test", "van-2026-12", "air");
    macs[AIR].result = { state: "dry", code: "dry_stop", pressed: false };
    await until(() => rows()[0]?.state === "dry");
    const r = await cli("send-test", "van-2026-12", "--result", rows()[0].send_id);
    expect(r.stdout).toBe("dry dry_stop");
  });
  test("--result of a probe prints its state, code and the probe block from the Mac", async () => {
    await tagged({ ...TAG, chat: "g1" });
    await cli("send-test", "van-2026-12", "air", "--probe", "reply");
    const probe = { row: "ok", bubble: "ok", how: "menu", closed: false, left_open: true };
    macs[AIR].result = { state: "dry", code: "probe_left_open", pressed: false, probe } as SendResult;
    await until(() => rows()[0]?.state === "dry");
    const r = await cli("send-test", "van-2026-12", "--result", rows()[0].send_id);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.split("\n")).toEqual(["dry probe_left_open", JSON.stringify(probe)]);
    macs[AIR].result = new Error("not connected");
    const off = await cli("send-test", "van-2026-12", "--result", rows()[0].send_id);
    expect(off.stdout.split("\n")[0]).toBe("dry probe_left_open");
    expect(off.stdout).toContain("didn't answer");
  });
  const TAG = { from_me: false, at: "2026-12-20T10:00:00.000Z", kind: "text", text: "Ok, see you at the lift" };
  const tagged = async (tag: Record<string, unknown>) => {
    booking("van-2026-12", DRAFT, `reply_to: ${JSON.stringify(tag)}\n`);
  };
  test("--probe reply hands a dry job with probe and the tagged message as reply", async () => {
    await tagged({ ...TAG, chat: "g1" });
    const r = await cli("send-test", "van-2026-12", "air", "--probe", "reply");
    expect(r.exitCode).toBe(0);
    expect(sends()).toHaveLength(1);
    expect(sends()[0]).toMatchObject({ hostId: AIR, input: { dry: true, probe: "reply", chat_jid: JID, reply: { from_me: false, at: TAG.at, text: TAG.text } } });
    expect(Object.keys((sends()[0].input as { reply: object }).reply).sort()).toEqual(["at", "from_me", "text"]);
    expect(rows()[0]).toMatchObject({ dry: true });
  });
  test("--probe reply reads a tag with no chat as the lead's", async () => {
    await tagged(TAG);
    macs[PRO].status = OK;
    const r = await cli("send-test", "van-2026-12", "pro", "--probe", "reply");
    expect(r.exitCode).toBe(0);
    expect(sends()[0]).toMatchObject({ hostId: PRO, input: { probe: "reply", reply: { text: TAG.text } } });
  });
  test("--probe reply with no tag, a photo tag or a tag on another chat is refused, nothing handed", async () => {
    for (const tag of [null, { ...TAG, kind: "image", text: null }, { ...TAG, kind: "image", text: "a caption" }, { ...TAG, chat: "c1" }]) {
      booking("van-2026-12", DRAFT, tag === null ? "" : `reply_to: ${JSON.stringify(tag)}\n`);
      const r = await cli("send-test", "van-2026-12", "air", "--probe", "reply");
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain("Tag a text message on this chat first.");
    }
    expect(sends()).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });
  test("a send-test without --probe carries the tag as reply (a dry run proves a reply) and no probe; another probe word is refused", async () => {
    await tagged({ ...TAG, chat: "g1" });
    await cli("send-test", "van-2026-12", "air");
    expect(sends()[0].input).not.toHaveProperty("probe");
    expect((sends()[0].input as { reply: unknown }).reply).toEqual({ from_me: false, at: TAG.at, text: TAG.text });
    expect(rows()[0]).toMatchObject({ dry: true, reply: true });
    const r = await cli("send-test", "van-2026-12", "air", "--probe", "menu");
    expect(r.exitCode).toBe(1);
    expect(sends()).toHaveLength(1);
  });
});

describe("send_check", () => {
  test("says which Mac would send; rowsOnly skips asking the Macs", async () => {
    expect(await call("send_check", { id: "van-2026-12" })).toEqual({ available: { kind: "send", hostId: AIR, mac: "MacBook Air" }, locked: null, latest: null });
    const before = fake.harness.inspection.experimental_hostRpcCalls.length;
    expect(await call("send_check", { id: "van-2026-12", rowsOnly: true })).toEqual({ available: null, locked: null, latest: null });
    expect(fake.harness.inspection.experimental_hostRpcCalls.length).toBe(before);
  });
});

describe("a booking with several chats (2f part 1: Send goes to the open private tab)", () => {
  const LUKA_PHONE = "999599000002";
  const LUKA_JID = `${LUKA_PHONE}@s.whatsapp.net`;
  const ANA_PHONE = "999555000003";
  const ANA_JID = `${ANA_PHONE}@s.whatsapp.net`;
  const fam = (draft: string | null, draftChat: string | null, extra = "") =>
    writeFileSync(
      join(root, "bookings", "fam-2026-12.md"),
      `---\nformat: 2\nclient: "SNOWBOX.CO"\nwhatsapp: "+999 555 010 559"\nsport: "ski"\nguests: [{"id":"g1","name":"SNOWBOX.CO","whatsapp":"+999 555 010 559","level":null},{"id":"g2","name":"Luka","whatsapp":"+999 599 000002","level":null}]\nslots: []\npast_guests: [{"id":"g3","name":"Ana","whatsapp":"+${ANA_PHONE}"}]\ngroups: [{"id":"c1","jid":"120363000000000001@g.us","name":"Zermatt Jan"}]\ndraft: ${draft === null ? "null" : JSON.stringify(draft)}\ndraft_chat: ${draftChat === null ? "null" : JSON.stringify(draftChat)}\nemail: null\nsample: false\n${extra}created: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
    );
  const famFile = () => readFileSync(join(root, "bookings", "fam-2026-12.md"), "utf8");
  const send = (chat: string, over: Record<string, unknown> = {}) => call("send_start", { id: "fam-2026-12", chat, text: DRAFT, baseDraft: DRAFT, ...over });
  const readPhones = () => fake.harness.inspection.experimental_hostRpcCalls.filter((c) => c.method === "readChat").map((c) => (c.input as { phone: string }).phone);
  const readsWithChats = () => {
    for (const m of [macs[AIR], macs[PRO]]) {
      m.chats = { [LUKA_PHONE]: read(LUKA_JID), [ANA_PHONE]: read(ANA_JID) };
      m.status = { ...(m.status as MacState), allowJids: [JID, LID, LUKA_JID, ANA_JID] };
    }
  };

  test("send on Luka's tab sends to Luka's chat jid, not the lead's, and the note names Luka", async () => {
    fam(DRAFT, "g2");
    readsWithChats();
    const out = (await send("g2")) as { row: SendRow };
    expect(out.row).toMatchObject({ state: "handed", chatJid: LUKA_JID, chat: "g2", chatName: "Luka" });
    expect(sends()).toHaveLength(1);
    expect(sends()[0].input).toMatchObject({ chat_jid: LUKA_JID, text: DRAFT, dry: false });
    expect(new Set(readPhones())).toEqual(new Set([LUKA_PHONE]));
    macs[AIR].result = { state: "sent", code: "ok", pressed: true };
    await until(() => famFile().includes("Sent to Luka from the MacBook Air: Hi! What time suits you on the 14th?"));
    expect(famFile()).toContain("draft: null");
  });

  test("a past person's tab is a private chat: it sends to them", async () => {
    fam(DRAFT, "g3");
    readsWithChats();
    expect(await send("g3")).toMatchObject({ row: { state: "handed", chatJid: ANA_JID, chatName: "Ana" } });
    expect(sends()[0].input).toMatchObject({ chat_jid: ANA_JID });
  });

  test("Review Focus 3: send with a draft for the group while on Luka's tab is refused, nothing read or handed", async () => {
    fam(DRAFT, "c1");
    readsWithChats();
    await expect(send("g2")).rejects.toThrow("This draft is for Zermatt Jan. Nothing was sent.");
    expect(sends()).toHaveLength(0);
    expect(readPhones()).toEqual([]);
    expect(rows()).toHaveLength(0);
  });

  test("a draft for the lead (draft_chat null) is refused on Luka's tab, and a draft for Luka on the lead's tab", async () => {
    fam(DRAFT, null);
    readsWithChats();
    await expect(send("g2")).rejects.toThrow("This draft is for SNOWBOX.CO. Nothing was sent.");
    fam(DRAFT, "g2");
    await expect(send("g1")).rejects.toThrow("This draft is for Luka. Nothing was sent.");
    expect(sends()).toHaveLength(0);
  });

  describe("send as a reply (2f part 2)", () => {
    const TAG = { from_me: false, at: "2026-12-20T10:00:00.000Z", kind: "text", text: "Ok, see you at the lift" };
    const tag = (t: Record<string, unknown>) => `reply_to: ${JSON.stringify(t)}\n`;

    test("the tag on the sent tab goes in the job; sent clears it and the note says as a reply", async () => {
      fam(DRAFT, "g2", tag({ ...TAG, chat: "g2" }));
      readsWithChats();
      const out = (await send("g2")) as { row: SendRow };
      expect(out.row).toMatchObject({ state: "handed", chat: "g2", reply: true });
      expect((sends()[0].input as { reply: unknown }).reply).toEqual({ from_me: false, at: TAG.at, text: TAG.text });
      macs[AIR].result = { state: "sent", code: "ok", pressed: true };
      await until(() => famFile().includes("Sent to Luka from the MacBook Air, as a reply: Hi! What time suits you on the 14th?"));
      expect(famFile()).toContain("draft: null");
      expect(famFile()).not.toContain(TAG.text);
    });

    test("a tag on another tab is not in the job and stays on the booking after sent", async () => {
      fam(DRAFT, "g2", tag({ ...TAG, chat: "g1" }));
      readsWithChats();
      const out = (await send("g2")) as { row: SendRow };
      expect(out.row.reply).toBe(false);
      expect(sends()[0].input).not.toHaveProperty("reply");
      macs[AIR].result = { state: "sent", code: "ok", pressed: true };
      await until(() => famFile().includes("Sent to Luka from the MacBook Air: Hi! What time suits you on the 14th?"));
      expect(famFile()).toContain("draft: null");
      expect(famFile()).toContain(TAG.text);
    });

    test("a photo (or a text tag with no text) on the sent tab is refused, nothing read or handed", async () => {
      for (const t of [{ ...TAG, kind: "image", text: null }, { ...TAG, kind: "image", text: "a caption" }, { ...TAG, kind: "audio", text: null }, { ...TAG, text: null }]) {
        fam(DRAFT, "g2", tag({ ...t, chat: "g2" }));
        readsWithChats();
        await expect(send("g2")).rejects.toThrow(SEND_REPLY_TEXT_ONLY);
      }
      expect(sends()).toHaveLength(0);
      expect(readPhones()).toEqual([]);
      expect(rows()).toHaveLength(0);
    });

    test("a photo tag on another tab never stops a send on this one", async () => {
      fam(DRAFT, "g2", tag({ ...TAG, kind: "image", text: null, chat: "g1" }));
      readsWithChats();
      expect(await send("g2")).toMatchObject({ row: { state: "handed", reply: false } });
      expect(sends()[0].input).not.toHaveProperty("reply");
    });

    test("a tag with no chat is the lead's: it goes with a send on the lead's tab only", async () => {
      fam(null, null, tag(TAG));
      readsWithChats();
      const r = await fake.harness.behavior.runCli(["send-test", "fam-2026-12", "air"]);
      expect(r.exitCode).toBe(0);
      expect((sends()[0].input as { reply: unknown }).reply).toEqual({ from_me: false, at: TAG.at, text: TAG.text });
      fam(DRAFT, "g2", tag(TAG));
      expect(await send("g2")).toMatchObject({ row: { reply: false } });
      expect(sends()[1].input).not.toHaveProperty("reply");
    });
  });

  describe("send in a linked group (2f part 2)", () => {
    const GJ = "120363000000000001@g.us";
    const gread = (has = true): GroupRead => ({
      chats: has ? [{ jid: GJ, name: "Zermatt Jan" }] : [],
      messages: has ? [{ id: 9, fromMe: false, at: "2026-12-20T10:00:00.000Z", kind: "text", text: "Hi all", author: "Nino" }] : [],
      total: has ? 1 : 0,
      newestAt: has ? "2026-12-20T10:00:00.000Z" : null,
      newestJid: has ? GJ : null,
      readAt: "2026-12-20T12:00:00.000Z",
      members: [],
    });
    const groupsOn = () => {
      for (const m of [macs[AIR], macs[PRO]]) m.status = { ...(m.status as MacState), allowJids: null, groups: true, allowGroups: "all" };
    };
    const reads = (method: string) => fake.harness.inspection.experimental_hostRpcCalls.filter((c) => c.method === method);

    test("a group tab hands a job with the group jid to the picked Mac; one message read per Mac, 15 s each; the note names the group", async () => {
      fam(DRAFT, "c1");
      readsWithChats();
      groupsOn();
      macs[AIR].group = gread();
      macs[PRO].group = gread();
      const out = (await send("c1")) as { row: SendRow };
      expect(out.row).toMatchObject({ state: "handed", chatJid: GJ, chat: "c1", chatName: "Zermatt Jan", hostId: AIR });
      expect(sends()).toHaveLength(1);
      expect(sends()[0].input).toMatchObject({ chat_jid: GJ, text: DRAFT, dry: false });
      expect(reads("readGroup").map((c) => c.input)).toEqual([{ jid: GJ, limit: 1 }, { jid: GJ, limit: 1 }]);
      expect(readPhones()).toEqual([]);
      macs[AIR].result = { state: "sent", code: "ok", pressed: true };
      await until(() => famFile().includes("Sent to Zermatt Jan from the MacBook Air: Hi! What time"));
      expect(famFile()).toContain("draft: null");
    });

    test("a group no Mac has: refused, nothing handed, no row", async () => {
      fam(DRAFT, "c1");
      readsWithChats();
      groupsOn();
      macs[AIR].group = gread(false);
      macs[PRO].group = new Error("busy");
      await expect(send("c1")).rejects.toThrow("Couldn't find this group on either Mac. Nothing was sent.");
      expect(sends()).toHaveLength(0);
      expect(rows()).toHaveLength(0);
    });

    test("Review Focus 4: only the other Mac has the group: the group's own words, nothing handed, no row", async () => {
      fam(DRAFT, "c1");
      readsWithChats();
      groupsOn();
      macs[AIR].group = gread(false);
      macs[PRO].status = { ...(macs[PRO].status as MacState), locked: false, idleSeconds: 600, groups: true, allowGroups: "all", allowJids: null };
      macs[PRO].group = gread();
      // The Air is picked (first, free) but cannot see the group; the Pro can. A group has
      // its own words (final review): no "newest chat" for a group.
      await expect(send("c1")).rejects.toThrow("The MacBook Air doesn't have this group. Nothing was sent.");
      expect(sends()).toHaveLength(0);
      expect(rows()).toHaveLength(0);
    });

    test("a Mac not set up for groups is never picked; none left: the reason, nothing handed", async () => {
      fam(DRAFT, "c1");
      readsWithChats();
      macs[AIR].group = gread();
      macs[PRO].group = gread();
      await expect(send("c1")).rejects.toThrow("MacBook Air not set up to send in groups yet, MacBook Pro locked.");
      expect(sends()).toHaveLength(0);
      expect(rows()).toHaveLength(0);
    });

    test("a draft for c1 sends from c1; from g1 or g2 it is refused (today's rule)", async () => {
      fam(DRAFT, "c1");
      readsWithChats();
      groupsOn();
      macs[AIR].group = gread();
      await expect(send("g1")).rejects.toThrow("This draft is for Zermatt Jan. Nothing was sent.");
      expect(sends()).toHaveLength(0);
      expect(await send("c1")).toMatchObject({ row: { chat: "c1" } });
    });

    test("a draft for g2 sent from the group tab is refused", async () => {
      fam(DRAFT, "g2");
      readsWithChats();
      groupsOn();
      macs[AIR].group = gread();
      await expect(send("c1")).rejects.toThrow("This draft is for Luka. Nothing was sent.");
      expect(sends()).toHaveLength(0);
    });

    test("a tagged text message in the group goes as a reply; sent clears the tag", async () => {
      fam(DRAFT, "c1", `reply_to: ${JSON.stringify({ from_me: false, at: "2026-12-20T10:00:00.000Z", kind: "text", text: "Hi all", chat: "c1" })}\n`);
      readsWithChats();
      groupsOn();
      macs[AIR].group = gread();
      const out = (await send("c1")) as { row: SendRow };
      expect(out.row).toMatchObject({ reply: true });
      expect((sends()[0].input as { reply: unknown }).reply).toEqual({ from_me: false, at: "2026-12-20T10:00:00.000Z", text: "Hi all" });
      macs[AIR].result = { state: "sent", code: "ok", pressed: true };
      await until(() => famFile().includes("Sent to Zermatt Jan from the MacBook Air, as a reply:"));
    });

    test("the per-chat lock holds for the group", async () => {
      fam(DRAFT, "c1");
      readsWithChats();
      groupsOn();
      macs[AIR].group = gread();
      macs[AIR].send = new Error("timed out");
      expect(await send("c1")).toMatchObject({ row: { state: "unknown", chatJid: GJ } });
      macs[AIR].send = undefined;
      await expect(send("c1")).rejects.toThrow(SEND_LOCKED_TEXT);
      expect(sends()).toHaveLength(1);
    });

    test("send_check on a group tab names the Mac that could send, or says why none can, without reading", async () => {
      fam(DRAFT, "c1");
      readsWithChats();
      expect(await call("send_check", { id: "fam-2026-12", chat: "c1" })).toMatchObject({ available: { kind: "none", reason: "MacBook Air not set up to send in groups yet, MacBook Pro locked." } });
      groupsOn();
      expect(await call("send_check", { id: "fam-2026-12", chat: "c1" })).toMatchObject({ available: { kind: "send", hostId: AIR } });
      expect(readPhones()).toEqual([]);
    });

    test("bb lessons send-test with a group open goes to the client's own chat, never the group", async () => {
      fam(null, null, 'chat: "c1"\n');
      readsWithChats();
      groupsOn();
      macs[AIR].group = gread();
      const r = await fake.harness.behavior.runCli(["send-test", "fam-2026-12", "air"]);
      expect(r.exitCode).toBe(0);
      expect(sends()[0].input).toMatchObject({ chat_jid: JID, dry: true });
      expect(reads("readGroup")).toEqual([]);
    });
  });

  test("a chat key that isn't on the booking is refused; chat is required", async () => {
    fam(DRAFT, "g9");
    await expect(send("g9")).rejects.toThrow("That chat isn't on this booking. Nothing was sent.");
    await expect(call("send_start", { id: "fam-2026-12", text: DRAFT, baseDraft: DRAFT })).rejects.toThrow();
    expect(sends()).toHaveLength(0);
  });

  test("final review C1: a draft whose chat isn't on the booking is sent from no tab, never the lead's", async () => {
    fam(DRAFT, "c7");
    readsWithChats();
    for (const tab of ["g1", "g2", "g3"]) await expect(send(tab)).rejects.toThrow("This draft's chat is no longer on this booking. Nothing was sent.");
    expect(sends()).toHaveLength(0);
    expect(readPhones()).toEqual([]);
    expect(rows()).toHaveLength(0);
  });

  test("a person with no WhatsApp chat on either Mac: today's error, nothing handed", async () => {
    fam(DRAFT, "g2");
    for (const m of [macs[AIR], macs[PRO]]) m.chats = { [LUKA_PHONE]: read(null) };
    await expect(send("g2")).rejects.toThrow("Couldn't find this chat on either Mac. Nothing was sent.");
    expect(sends()).toHaveLength(0);
  });

  describe("Send starts a new private chat (2f part 2)", () => {
    const none = (): ChatRead => ({ chats: [], messages: [], total: 0, newestAt: null, newestJid: null, readAt: "2026-12-20T12:00:00.000Z" });
    const allowLuka = () => {
      for (const m of [macs[AIR], macs[PRO]]) m.status = { ...(m.status as MacState), allowJids: [JID, LID, LUKA_JID] };
    };

    test("both Macs read no chat: the job goes to the number's phone jid with new_chat", async () => {
      fam(DRAFT, "g2");
      allowLuka();
      for (const m of [macs[AIR], macs[PRO]]) m.chats = { [LUKA_PHONE]: none() };
      const out = (await send("g2")) as { row: SendRow };
      expect(out.row).toMatchObject({ state: "handed", hostId: AIR, chatJid: LUKA_JID, chat: "g2" });
      expect(sends()).toHaveLength(1);
      expect(sends()[0].input).toMatchObject({ chat_jid: LUKA_JID, text: DRAFT, dry: false, new_chat: true });
      expect(sends()[0].input).not.toHaveProperty("reply");
    });

    test("send_check on a person with no chat names the Mac that would send", async () => {
      fam(DRAFT, "g2");
      allowLuka();
      for (const m of [macs[AIR], macs[PRO]]) m.chats = { [LUKA_PHONE]: none() };
      expect(await call("send_check", { id: "fam-2026-12", chat: "g2" })).toMatchObject({ available: { kind: "send", hostId: AIR } });
    });

    test("one Mac's read fails: refused with words, nothing handed, no row", async () => {
      fam(DRAFT, "g2");
      allowLuka();
      macs[AIR].chats = { [LUKA_PHONE]: none() };
      macs[PRO].chats = undefined;
      macs[PRO].chat = new Error("sqlite3 timed out");
      await expect(send("g2")).rejects.toThrow("Couldn't read WhatsApp on the MacBook Pro, so Send can't tell if this chat is new. Nothing was sent.");
      expect(sends()).toHaveLength(0);
      expect(rows()).toHaveLength(0);
    });

    test("one Mac has the chat: today's path, no new_chat", async () => {
      fam(DRAFT, "g2");
      allowLuka();
      macs[AIR].chats = { [LUKA_PHONE]: read(LUKA_JID) };
      macs[PRO].chats = { [LUKA_PHONE]: none() };
      const out = (await send("g2")) as { row: SendRow };
      expect(out.row).toMatchObject({ chatJid: LUKA_JID, hostId: AIR });
      expect(sends()[0].input).toMatchObject({ chat_jid: LUKA_JID });
      expect(sends()[0].input).not.toHaveProperty("new_chat");
    });

    test("a tag on the tab of a new chat is refused: a job never carries reply and new_chat", async () => {
      fam(DRAFT, "g2", 'reply_to: {"from_me":false,"at":"2026-12-18T04:02:00.000Z","kind":"text","text":"Hi","chat":"g2"}\n');
      allowLuka();
      for (const m of [macs[AIR], macs[PRO]]) m.chats = { [LUKA_PHONE]: none() };
      await expect(send("g2")).rejects.toThrow(SEND_NEW_CHAT_REPLY);
      expect(sends()).toHaveLength(0);
      expect(rows()).toHaveLength(0);
    });

    // Review fix 2: a chat row with no visible messages (left by Open in WhatsApp, a dry run or a refused new chat) is no chat.
    const emptyRow = (): ChatRead => ({ chats: [{ jid: LUKA_JID, name: null }], messages: [], total: 0, newestAt: null, newestJid: null, readAt: "2026-12-20T12:00:00.000Z" });

    test("an empty chat row on one Mac: still a new chat, the job has new_chat", async () => {
      fam(DRAFT, "g2");
      allowLuka();
      macs[AIR].chats = { [LUKA_PHONE]: emptyRow() };
      macs[PRO].chats = { [LUKA_PHONE]: none() };
      const out = (await send("g2")) as { row: SendRow };
      expect(out.row).toMatchObject({ state: "handed", hostId: AIR, chatJid: LUKA_JID });
      expect(sends()[0].input).toMatchObject({ chat_jid: LUKA_JID, new_chat: true });
    });

    test("an empty chat row on both Macs: a new chat; send_check names the Mac; the page reads it as no chat", async () => {
      fam(DRAFT, "g2");
      allowLuka();
      for (const m of [macs[AIR], macs[PRO]]) m.chats = { [LUKA_PHONE]: emptyRow() };
      expect(await call("send_check", { id: "fam-2026-12", chat: "g2" })).toMatchObject({ available: { kind: "send", hostId: AIR } });
      expect(await call("chat_read", { id: "fam-2026-12", chat: "g2" })).toMatchObject({ state: "not-found", messages: [] });
      const out = (await send("g2")) as { row: SendRow };
      expect(out.row).toMatchObject({ state: "handed", chatJid: LUKA_JID });
      expect(sends()[0].input).toMatchObject({ chat_jid: LUKA_JID, new_chat: true });
    });

    test("an empty chat row on one Mac and a failed read on the other: refused, nothing handed", async () => {
      fam(DRAFT, "g2");
      allowLuka();
      macs[AIR].chats = { [LUKA_PHONE]: emptyRow() };
      macs[PRO].chats = undefined;
      macs[PRO].chat = new Error("sqlite3 timed out");
      await expect(send("g2")).rejects.toThrow("Couldn't read WhatsApp on the MacBook Pro, so Send can't tell if this chat is new. Nothing was sent.");
      expect(sends()).toHaveLength(0);
    });

    test("a linked group with no messages is still read as the group, never as no chat", async () => {
      fam(DRAFT, "c1");
      for (const m of [macs[AIR], macs[PRO]]) m.group = { ...emptyRow(), chats: [{ jid: "120363000000000001@g.us", name: "Zermatt Jan" }], members: [] };
      expect(await call("chat_read", { id: "fam-2026-12", chat: "c1" })).toMatchObject({ state: "ok", messages: [] });
    });

    test("bb lessons send-test on a new chat is a dry job with new_chat", async () => {
      fam(null, null);
      for (const m of [macs[AIR], macs[PRO]]) m.chat = none();
      const r = await fake.harness.behavior.runCli(["send-test", "fam-2026-12", "air"]);
      expect(r.exitCode).toBe(0);
      expect(sends()[0].input).toMatchObject({ chat_jid: JID, dry: true, new_chat: true });
    });
  });

  test("old booking sends to the lead exactly as before", async () => {
    const out = (await go()) as { row: SendRow };
    expect(out.row).toMatchObject({ chatJid: JID, chat: "g1", chatName: "SNOWBOX.CO", hostId: AIR });
    expect(new Set(readPhones())).toEqual(new Set(["999555010559"]));
    expect(sends()[0].input).toMatchObject({ chat_jid: JID, text: DRAFT });
  });

  test("the per-chat lock still holds across bookings with the same number", async () => {
    fam(DRAFT, "g2");
    readsWithChats();
    // Another booking whose lead is Luka.
    writeFileSync(join(root, "bookings", "luka-2027-01.md"), file().replaceAll("SNOWBOX.CO", "Luka").replaceAll("+999 555 010 559", "+999 599 000002"));
    macs[AIR].send = new Error("timed out");
    expect(await send("g2")).toMatchObject({ row: { state: "unknown", chatJid: LUKA_JID } });
    macs[AIR].send = undefined;
    await expect(call("send_start", { id: "luka-2027-01", chat: "g1", text: DRAFT, baseDraft: DRAFT })).rejects.toThrow(SEND_LOCKED_TEXT);
    expect(sends()).toHaveLength(1);
  });

  test("send_check reads the named tab's number; without a chat, the booking's open chat", async () => {
    fam(DRAFT, "g2", 'chat: "g3"\n');
    readsWithChats();
    await call("send_check", { id: "fam-2026-12", chat: "g2" });
    expect(new Set(readPhones())).toEqual(new Set([LUKA_PHONE]));
    await call("send_check", { id: "fam-2026-12" });
    expect(new Set(readPhones())).toEqual(new Set([LUKA_PHONE, ANA_PHONE]));
  });

  // 2026-12-30: a test booking's open chat had become a past guest, a real person.
  test("bb lessons send-test goes to the client's own chat, whatever chat is open", async () => {
    for (const open of ["g2", "g3", "c1", "g9"]) {
      fam(null, null, `chat: "${open}"\n`);
      readsWithChats();
      const r = await fake.harness.behavior.runCli(["send-test", "fam-2026-12", "air"]);
      expect(r.exitCode).toBe(0);
      expect(sends().at(-1)!.input).toMatchObject({ chat_jid: JID, dry: true });
      expect(rows().every((x) => x.chat === "g1" && x.chatJid === JID)).toBe(true);
    }
    expect(sends()).toHaveLength(4);
    expect(new Set(readPhones())).toEqual(new Set(["999555010559"]));
  });

  test("after a new lead, send-test goes to the booking's own number, now theirs, not to the old lead's open chat", async () => {
    fam(null, null, 'chat: "g1"\n');
    readsWithChats();
    expect((await fake.harness.behavior.runCli(["lead", "fam-2026-12", "g2"])).exitCode).toBe(0);
    expect((await fake.harness.behavior.runCli(["send-test", "fam-2026-12", "air"])).exitCode).toBe(0);
    expect(sends()[0].input).toMatchObject({ chat_jid: LUKA_JID, dry: true });
  });

  test("send-test is refused when the client's own chat can't be told for certain: nothing read or handed", async () => {
    const CLIENT = "+999 555 010 559";
    const cases: [string, (md: string) => string, string][] = [
      ["no number", (md) => md.replaceAll(`"${CLIENT}"`, "null"), "No WhatsApp number with a country code on this booking."],
      ["a number with no country code", (md) => md.replaceAll(CLIENT, "0555 010 559"), "No WhatsApp number with a country code on this booking."],
      ["another person first in the list", (md) => md.replace(`whatsapp: "${CLIENT}"`, 'whatsapp: "+999 599 000002"'), "The first person in the list must be the client"],
      ["a group with the client's id", (md) => md.replaceAll('"id":"g1"', '"id":"c1"'), TEST_RUN_CLIENT_ONLY],
    ];
    for (const [name, change, words] of cases) {
      fam(null, null, 'chat: "g3"\n');
      writeFileSync(join(root, "bookings", "fam-2026-12.md"), change(famFile()));
      readsWithChats();
      const r = await fake.harness.behavior.runCli(["send-test", "fam-2026-12", "air"]);
      expect([name, r.exitCode]).toEqual([name, 1]);
      expect(r.stderr).toContain(words);
    }
    expect(sends()).toHaveLength(0);
    expect(readPhones()).toEqual([]);
    expect(rows()).toHaveLength(0);
  });
});

describe("the daily check and Send", () => {
  const WORDS = "The daily check is running on the MacBook Air. Try again in a minute.";
  /** The health check's own dry run row on the Air. */
  const healthRow = (state: "handing" | "handed") => {
    const id = newSendId();
    const dir = join(data, "plugins", "lessons", "data", "sends");
    mkdirSync(dir, { recursive: true });
    const row = { send_id: id, bookingId: "check-2026-12", hostId: AIR, mac: "MacBook Air", chatJid: JID, text: "Lessons Sender test run. Nothing is sent.", textHash: textHash("Lessons Sender test run. Nothing is sent."), dry: true, health: true, state, code: null, createdAt: new Date().toISOString(), handedAt: state === "handed" ? new Date().toISOString() : null, finishedAt: null };
    writeFileSync(join(dir, `${id}.json`), JSON.stringify(row));
  };

  test("the only able Mac busy with the daily check: the Send line says so", async () => {
    macs[AIR].status = { ...OK, senderBusy: true };
    healthRow("handed");
    expect(await call("send_check", { id: "van-2026-12" })).toMatchObject({ available: { kind: "none", reason: WORDS } });
  });

  test("send_start refuses with the same words and hands nothing", async () => {
    macs[AIR].status = { ...OK, senderBusy: true };
    healthRow("handed");
    await expect(go()).rejects.toThrow(WORDS);
    expect(sends()).toHaveLength(0);
  });

  test("a Mac running the check is left out when the other can send", async () => {
    macs[PRO].status = OK;
    healthRow("handing");
    expect(await call("send_check", { id: "van-2026-12" })).toMatchObject({ available: { kind: "send", hostId: PRO } });
    expect(await go()).toMatchObject({ row: { state: "handed", hostId: PRO } });
    expect(sends().map((s) => s.hostId)).toEqual([PRO]);
  });

  test("a group tab: send_check says the check is running", async () => {
    const group = "120363000000000001@g.us";
    booking("van-2026-12", DRAFT, `groups: [{"id":"c1","jid":"${group}","name":"Van family"}]\n`);
    macs[AIR].status = { ...OK, senderBusy: true, groups: true, allowJids: [group] };
    healthRow("handed");
    expect(await call("send_check", { id: "van-2026-12", chat: "c1" })).toMatchObject({ available: { kind: "none", reason: WORDS } });
  });

  test("without a health row the words are today's", async () => {
    macs[AIR].status = { ...OK, senderBusy: true };
    const out = (await call("send_check", { id: "van-2026-12" })) as { available: { reason: string } };
    expect(out.available.reason).toContain("busy sending");
  });

  /** The check starts while the Air's chat is being read, after the send has read the rows. */
  const checkStartsDuringRead = () => {
    let started = false;
    Object.defineProperty(macs[AIR], "chat", {
      get: () => {
        if (!started) healthRow("handing");
        started = true;
        return read(JID);
      },
    });
  };

  test("a check that starts while the Macs are read: send_start does not hand the job to that Mac", async () => {
    checkStartsDuringRead();
    await expect(go()).rejects.toThrow(WORDS);
    expect(sends()).toHaveLength(0);
  });

  test("a check that starts while the Macs are read: send_check says so", async () => {
    checkStartsDuringRead();
    expect(await call("send_check", { id: "van-2026-12" })).toMatchObject({ available: { kind: "none", reason: WORDS } });
  });

  test("a Mac running the check that can't send anyway keeps its own reason", async () => {
    await fake.harness.lifecycle.dispose();
    await start(`${AIR}=MacBook Air`);
    macs[AIR].status = { ...OK, whatsappRunning: false };
    healthRow("handed");
    const reason = "MacBook Air WhatsApp closed.";
    expect(await call("send_check", { id: "van-2026-12" })).toMatchObject({ available: { kind: "none", reason } });
    await expect(go()).rejects.toThrow(reason);
    expect(sends()).toHaveLength(0);
  });

  test("send-test is not held by the check rule", async () => {
    healthRow("handed");
    const r = await fake.harness.behavior.runCli(["send-test", "van-2026-12", "air"]);
    expect(r.exitCode).toBe(0);
    expect(sends()).toMatchObject([{ hostId: AIR, input: { dry: true } }]);
  });
});

const SEND_LOCKED_TEXT = "This chat has a send that may have gone out. Check WhatsApp, then tap I checked.";

describe("after a restart (Review Focus 4)", () => {
  async function restartWith(r: SendRow): Promise<void> {
    await fake.harness.lifecycle.dispose();
    mkdirSync(join(data, "plugins", "lessons", "data", "sends"), { recursive: true });
    writeFileSync(join(data, "plugins", "lessons", "data", "sends", `${r.send_id}.json`), JSON.stringify(r));
    await start();
  }
  const handed = (msAgo: number): SendRow => ({
    send_id: newSendId(), bookingId: "van-2026-12", hostId: AIR, mac: "MacBook Air", chatJid: JID, text: DRAFT, textHash: textHash(DRAFT), dry: false,
    createdAt: new Date(Date.now() - msAgo).toISOString(), handedAt: new Date(Date.now() - msAgo).toISOString(), state: "handed", code: null, finishedAt: null,
  });

  test("a send handed 2 minutes ago is watched again and lands as sent; never sent again", async () => {
    macs[AIR].result = { state: "sent", code: "ok", pressed: true };
    await restartWith(handed(2 * 60_000));
    await until(() => rows()[0]?.state === "sent");
    expect(sends()).toHaveLength(0);
  });

  test("a send handed 7 minutes ago with no result becomes unknown, without a send", async () => {
    await restartWith(handed(7 * 60_000));
    await until(() => rows()[0]?.state === "unknown");
    expect(sends()).toHaveLength(0);
  });

  test("a row still handing (the server stopped mid-call) becomes unknown", async () => {
    await restartWith({ ...handed(60_000), state: "handing", handedAt: null });
    await until(() => rows()[0]?.state === "unknown");
    expect(sends()).toHaveLength(0);
  });
});
