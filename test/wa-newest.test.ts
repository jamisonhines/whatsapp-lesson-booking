// The newest message of each watched chat, read in one go, against a made-up WhatsApp database.
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { hostContract } from "../src/chat";
import { newestMessages } from "../src/wa-read";
import { makeWaDb, type WaSpec } from "./helpers/wa-db";

const ANNA = "15550001111";
const BEN = "15550002222";
const CARA = "15550003333";
const UNKNOWN = "15559999999";
const GROUP = "120363000000@g.us";

const SPEC: WaSpec = {
  sessions: [
    { pk: 1, jid: `${ANNA}@s.whatsapp.net`, name: "Anna Smith", type: 0 },
    { pk: 2, jid: "999000111@lid", name: "Anna Smith", type: 0 },
    { pk: 3, jid: `${BEN}@s.whatsapp.net`, name: "Ben Jones", type: 0 },
    { pk: 4, jid: GROUP, name: "Snowpeak group", type: 1 },
    { pk: 5, jid: `${CARA}@s.whatsapp.net`, name: "Cara", type: 0 },
  ],
  messages: [
    { pk: 10, chat: 1, fromMe: true, text: "old hello", at: "2026-01-01T10:00:00Z" },
    { pk: 11, chat: 2, fromMe: false, text: "lessons in Jan?", at: "2026-12-01T10:00:00Z" },
    { pk: 12, chat: 3, fromMe: false, text: "can we ski Monday?", at: "2026-12-02T10:00:00Z" },
    { pk: 13, chat: 3, fromMe: true, text: "yes we can", at: "2026-12-02T11:00:00Z" },
    { pk: 14, chat: 3, fromMe: false, type: 10, text: "security code changed", at: "2026-12-02T12:00:00Z" },
    { pk: 15, chat: 3, fromMe: false, text: "", at: "2026-12-02T13:00:00Z" },
    { pk: 16, chat: 4, fromMe: false, text: "see you there", at: "2026-12-03T10:00:00Z", member: 1 },
    { pk: 17, chat: 5, fromMe: false, text: "hi", at: "2026-12-04T10:00:00Z" },
    { pk: 18, chat: 5, fromMe: false, type: 27, text: '{"system":true}', at: "2026-12-04T11:00:00Z" },
  ],
  lids: [["999000111@lid", ANNA]],
};

let folder: string;
beforeAll(() => {
  folder = makeWaDb(SPEC);
});

const NOW = () => new Date("2026-12-18T12:00:00Z");
const read = (phones: string[], groups: string[] = []) => newestMessages(phones, groups, { folder, now: NOW });

describe("newestMessages", () => {
  test("phone and @lid chats merge to the newer", async () => {
    expect(await read([ANNA])).toEqual({ chats: [{ key: ANNA, at: "2026-12-01T10:00:00.000Z", fromMe: false, mineAt: "2026-01-01T10:00:00.000Z" }], readAt: "2026-12-18T12:00:00.000Z", partial: false });
  });

  test("fromMe true when the instructor wrote last; hidden types and empty text skipped", async () => {
    expect((await read([BEN])).chats).toEqual([{ key: BEN, at: "2026-12-02T11:00:00.000Z", fromMe: true, mineAt: "2026-12-02T11:00:00.000Z" }]);
  });

  test("group key is its jid", async () => {
    expect((await read([], [GROUP])).chats).toEqual([{ key: GROUP, at: "2026-12-03T10:00:00.000Z", fromMe: false, mineAt: null }]);
  });

  test("trailing rows WhatsApp never shows don't hide an older client message", async () => {
    const at = (h: number) => `2026-12-05T${String(h).padStart(2, "0")}:00:00Z`;
    const trailing = makeWaDb({
      sessions: [
        { pk: 1, jid: `${ANNA}@s.whatsapp.net`, name: "Anna Smith", type: 0 },
        { pk: 2, jid: `${BEN}@s.whatsapp.net`, name: "Ben Jones", type: 0 },
        { pk: 3, jid: `${CARA}@s.whatsapp.net`, name: "Cara", type: 0 },
      ],
      messages: [
        { pk: 1, chat: 1, fromMe: false, text: "is Monday free?", at: at(9) },
        { pk: 2, chat: 1, fromMe: true, type: 6, text: "group event", at: at(10) },
        { pk: 3, chat: 2, fromMe: false, text: "see you", at: at(9) },
        // More than a handful of system-looking rows of an unknown type, which toMessage drops.
        ...Array.from({ length: 8 }, (_, i) => ({ pk: 10 + i, chat: 2, fromMe: true, type: 27, text: '{"system":true}', at: at(10 + i) })),
        { pk: 30, chat: 3, fromMe: false, type: 27, text: '{"system":true}', at: at(9) },
      ],
    });
    expect((await newestMessages([ANNA, BEN, CARA], [], { folder: trailing })).chats).toEqual([
      { key: ANNA, at: "2026-12-05T09:00:00.000Z", fromMe: false, mineAt: null },
      { key: BEN, at: "2026-12-05T09:00:00.000Z", fromMe: false, mineAt: null },
      { key: CARA, at: null, fromMe: null, mineAt: null },
    ]);
  });

  test("unknown number answers at: null, one entry per asked key", async () => {
    const r = await read([UNKNOWN, ANNA, UNKNOWN], ["120363999999@g.us"]);
    expect(r.chats.map((c) => [c.key, c.at === null])).toEqual([
      [UNKNOWN, true],
      [ANNA, false],
      ["120363999999@g.us", true],
    ]);
  });

  test("a group id asked as a person, or anything else, never reaches SQL", async () => {
    await expect(read(["1555' OR 1=1 --"])).rejects.toThrow("Not a phone number");
    await expect(read([], ["x' OR 1=1 --@g.us"])).rejects.toThrow("Not a WhatsApp group id");
  });

  test("LID.sqlite that can't be read: the answer says partial (a person's @lid chat may be missing)", async () => {
    const broken = makeWaDb(SPEC);
    writeFileSync(join(broken, "LID.sqlite"), "not a database");
    const r = await newestMessages([ANNA], [GROUP], { folder: broken, now: NOW });
    expect(r.partial).toBe(true);
    // Only the phone chat was read: the older message there.
    expect(r.chats[0]).toEqual({ key: ANNA, at: "2026-01-01T10:00:00.000Z", fromMe: true, mineAt: "2026-01-01T10:00:00.000Z" });
    // Groups alone never need LID.sqlite.
    expect((await newestMessages([], [GROUP], { folder: broken, now: NOW })).partial).toBe(false);
  });

  test("no database on this Mac says so in plain words", async () => {
    await expect(newestMessages([ANNA], [], { folder: join(folder, "nope") })).rejects.toThrow("isn't on this Mac");
  });

  test("at most two sqlite3 runs for 50 chats", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wa-count-"));
    const log = join(dir, "runs.log");
    const wrapper = join(dir, "sqlite3");
    writeFileSync(wrapper, `#!/bin/sh\necho run >> '${log}'\nexec /usr/bin/sqlite3 "$@"\n`);
    chmodSync(wrapper, 0o755);
    const phones = [ANNA, BEN, ...Array.from({ length: 47 }, (_, i) => `1555001${String(i).padStart(4, "0")}`)];
    const r = await newestMessages(phones, [GROUP], { folder, sqlite3: wrapper });
    expect(r.chats).toHaveLength(50);
    expect(r.chats.filter((c) => c.at !== null)).toHaveLength(3);
    expect(readFileSync(log, "utf8").trim().split("\n").length).toBeLessThanOrEqual(2);
  });

  test("database bytes unchanged after the read", async () => {
    const hash = () => ["ChatStorage.sqlite", "ChatStorage.sqlite-wal", "LID.sqlite"].map((f) => createHash("sha256").update(readFileSync(join(folder, f))).digest("hex"));
    const before = hash();
    await read([ANNA, BEN], [GROUP]);
    expect(hash()).toEqual(before);
  });
});

describe("host entry", () => {
  test("host entry answers newest", async () => {
    // The host entry reads the WhatsApp folder under HOME, so point HOME at the made-up one first.
    const home = mkdtempSync(join(tmpdir(), "wa-home-"));
    mkdirSync(join(home, "Library", "Group Containers"), { recursive: true });
    symlinkSync(folder, join(home, "Library", "Group Containers", "group.net.whatsapp.WhatsApp.shared"));
    vi.stubEnv("HOME", home);
    vi.resetModules();
    try {
      const h = experimental_createHostEntryHarness((await import("../host")).default);
      const r = await h.experimental_call("newest", { phones: [ANNA], groups: [GROUP] });
      expect(r).toMatchObject({
        chats: [
          { key: ANNA, at: "2026-12-01T10:00:00.000Z", fromMe: false },
          { key: GROUP, at: "2026-12-03T10:00:00.000Z", fromMe: false },
        ],
      });
      await expect(h.experimental_call("newest", { phones: ["+1555"], groups: [] })).rejects.toThrow("Not a phone number");
      await expect(h.experimental_call("newest", { phones: [], groups: [`${ANNA}@s.whatsapp.net`] })).rejects.toThrow("Not a WhatsApp group id");
      await expect(h.experimental_call("newest", { phones: Array.from({ length: 201 }, () => ANNA), groups: [] })).rejects.toThrow(/Too big/);
      await expect(h.experimental_call("newest", { phones: [], groups: Array.from({ length: 101 }, () => GROUP) })).rejects.toThrow(/Too big/);
      await h.experimental_dispose();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  test("newest is retryable", () => {
    expect(hostContract.newest.experimental_retryable).toBe(true);
  });
});
