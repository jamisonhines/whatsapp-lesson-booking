// The one-time study's read of the whole WhatsApp history, against a made-up WhatsApp database.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { hostContract, MAX_CHATS, MIN_MINE, NAMES_MAX } from "../src/chat";
import { studyRead } from "../src/wa-read";
import { makeWaDb, type WaSpec } from "./helpers/wa-db";

const ANNA = "15550001111";
const BEN = "15550002222";
const CARA = "15550003333";
const DAN = "15550004444";
const GROUP = "120363000000@g.us";
const jid = (phone: string) => `${phone}@s.whatsapp.net`;

type Msg = WaSpec["messages"][number];
let pk = 100;
/** `n` messages in a chat, one a day from `from`. */
const many = (chat: number, n: number, fromMe: boolean, from: string, text = "Sounds good"): Msg[] =>
  Array.from({ length: n }, (_, i) => ({ pk: pk++, chat, fromMe, text: `${text} ${i + 1}`, at: new Date(Date.parse(from) + i * 86_400_000).toISOString() }));

const SPEC: WaSpec = {
  sessions: [
    { pk: 1, jid: jid(ANNA), name: "Anna Smith", type: 0 },
    { pk: 2, jid: "999000111@lid", name: null, type: 0 },
    { pk: 3, jid: jid(BEN), name: "Ben Jones", type: 0 },
    { pk: 4, jid: jid(CARA), name: "Cara", type: 0 },
    { pk: 5, jid: jid(DAN), name: "Dan Brown", type: 0 },
    { pk: 6, jid: GROUP, name: "Snowpeak crew", type: 1 },
    // The instructor's own chat (notes to self) is never studied.
    { pk: 7, jid: "15550000000@s.whatsapp.net", name: "Me", type: 0 },
  ],
  messages: [
    // Anna: her phone chat and her @lid chat are one chat; 5 text messages of yours in all.
    { pk: 1, chat: 1, fromMe: false, text: "Hi, are you the ski teacher?", at: "2025-03-02T09:00:00Z" },
    { pk: 2, chat: 1, fromMe: true, text: "Yes! Happy to help.", at: "2025-03-02T09:05:00Z" },
    { pk: 3, chat: 1, fromMe: true, text: "See you at 10.", at: "2026-01-10T09:00:00Z" },
    { pk: 4, chat: 1, fromMe: true, type: 1, text: "a photo caption", at: "2026-01-11T09:00:00Z" },
    { pk: 5, chat: 2, fromMe: false, text: "What should I bring?", at: "2026-12-01T10:00:00Z" },
    { pk: 6, chat: 2, fromMe: true, text: "Warm gloves and goggles.", at: "2026-12-01T10:05:00Z" },
    { pk: 7, chat: 2, fromMe: true, text: "x".repeat(400), at: "2026-12-02T10:00:00Z" },
    { pk: 8, chat: 2, fromMe: true, text: "Ok", at: "2026-12-03T10:00:00Z" },
    { pk: 9, chat: 2, fromMe: true, type: 6, text: "group event", at: "2026-12-04T10:00:00Z" },
    { pk: 10, chat: 2, fromMe: true, text: "", at: "2026-12-05T10:00:00Z" },
    // Ben: 8 of yours; Cara: 4 (left out); Dan: 6; the group: 7; your own chat: 6.
    { pk: 11, chat: 3, fromMe: false, text: "Hello", at: "2026-05-01T08:00:00Z" },
    ...many(3, 8, true, "2026-05-02T08:00:00Z"),
    ...many(4, 4, true, "2026-06-01T08:00:00Z"),
    ...many(4, 9, false, "2026-06-01T09:00:00Z"),
    ...many(5, 6, true, "2026-07-01T08:00:00Z"),
    { pk: 12, chat: 6, fromMe: false, text: "Who is in on Sunday?", at: "2026-12-10T08:00:00Z", member: 1 },
    ...many(6, 7, true, "2026-12-10T09:00:00Z", "Count me in"),
    { pk: 13, chat: 6, fromMe: false, text: "Great", at: "2026-12-20T08:00:00Z", member: 3 },
    ...many(7, 6, true, "2026-08-01T08:00:00Z"),
  ],
  lids: [["999000111@lid", ANNA]],
  members: [
    { pk: 1, chat: 6, jid: jid("15550005555"), contact: "Eve Stone" },
    { pk: 2, chat: 6, jid: "15550000000@s.whatsapp.net", contact: null },
    { pk: 3, chat: 6, jid: "777000111@lid", contact: null },
  ],
  pushNames: [
    ["999000111@lid", "Annie"],
    ["777000111@lid", "Finn"],
  ],
};

let folder: string;
beforeAll(() => {
  folder = makeWaDb(SPEC);
});

const read = (skip: string[] = [], perChat = 20) => studyRead(skip, perChat, { folder });

describe("studyRead", () => {
  test("the limits", () => {
    expect([MIN_MINE, MAX_CHATS]).toEqual([5, 200]);
  });

  test("chats with fewer than 5 of your messages are left out", async () => {
    const r = await read();
    // Most of your messages first; text messages only; your own chat never.
    expect(r.chats.map((c) => [c.jid, c.mine, c.theirs])).toEqual([
      [jid(BEN), 8, 1],
      [GROUP, 7, 2],
      [jid(DAN), 6, 0],
      [jid(ANNA), 5, 2],
    ]);
    expect(r).toMatchObject({ skipped: 0, total: 4 });
  });

  test("a person's names, a group's title and its members' names", async () => {
    const r = await read();
    const anna = r.chats.find((c) => c.jid === jid(ANNA))!;
    expect(anna).toMatchObject({ kind: "person", phone: ANNA, title: null, names: ["Anna Smith", "Annie"] });
    const group = r.chats.find((c) => c.jid === GROUP)!;
    expect(group).toMatchObject({ kind: "group", phone: null, title: "Snowpeak crew", names: ["Eve Stone", "Finn"] });
  });

  test("skip by name and by number", async () => {
    const r = await read(["BEN JONES", "+1 555 000 4444", "crew", "555"]);
    expect(r.chats.map((c) => c.jid)).toEqual([jid(ANNA)]);
    expect(r).toMatchObject({ skipped: 3, total: 1 });
    // A name a push name holds; 7 digits or more that end a number.
    expect((await read(["annie", "0002222"])).chats.map((c) => c.jid)).toEqual([GROUP, jid(DAN)]);
    // Fewer than 7 digits match no number.
    expect((await read(["02222"])).chats).toHaveLength(4);
  });

  test("samples pair the message before with yours", async () => {
    const anna = (await read([], 20)).chats.find((c) => c.jid === jid(ANNA))!;
    expect(anna.samples).toEqual([
      { before: "x".repeat(300), mine: "Ok" },
      { before: "Warm gloves and goggles.", mine: "x".repeat(300) },
      { before: "What should I bring?", mine: "Warm gloves and goggles." },
      { before: "Yes! Happy to help.", mine: "See you at 10." },
      { before: "Hi, are you the ski teacher?", mine: "Yes! Happy to help." },
    ]);
    expect(anna).toMatchObject({ firstAt: "2025-03-02T09:00:00.000Z", lastAt: "2026-12-03T10:00:00.000Z" });
    // Newest first, at most perChat; the first message of a chat has none before it.
    expect((await read([], 2)).chats.find((c) => c.jid === jid(ANNA))!.samples.map((s) => s.mine)).toEqual(["Ok", "x".repeat(300)]);
    expect((await read()).chats.find((c) => c.jid === jid(DAN))!.samples.at(-1)).toEqual({ before: null, mine: "Sounds good 1" });
  });

  test("a skipped person's message in a shared group is never sent", async () => {
    const G = "120363000009@g.us";
    const shared = makeWaDb({
      sessions: [
        { pk: 1, jid: G, name: "Snowpeak crew", type: 1 },
        { pk: 2, jid: jid(BEN), name: "Ben Jones", type: 0 },
      ],
      messages: [
        // Ben by name, Dan by number (his @lid id), Eve kept; one writer with no member row.
        { pk: 1, chat: 1, fromMe: false, text: "Ben's secret", at: "2026-12-01T08:00:00Z", member: 1 },
        { pk: 2, chat: 1, fromMe: true, text: "Got it 1", at: "2026-12-01T09:00:00Z" },
        { pk: 3, chat: 1, fromMe: false, text: "Dan's secret", at: "2026-12-02T08:00:00Z", member: 2 },
        { pk: 4, chat: 1, fromMe: true, text: "Got it 2", at: "2026-12-02T09:00:00Z" },
        { pk: 5, chat: 1, fromMe: false, text: "Eve asks", at: "2026-12-03T08:00:00Z", member: 3 },
        { pk: 6, chat: 1, fromMe: true, text: "Got it 3", at: "2026-12-03T09:00:00Z" },
        { pk: 7, chat: 1, fromMe: false, text: "Who wrote this?", at: "2026-12-04T08:00:00Z", member: 99 },
        { pk: 8, chat: 1, fromMe: true, text: "Got it 4", at: "2026-12-04T09:00:00Z" },
        { pk: 9, chat: 1, fromMe: true, text: "Got it 5", at: "2026-12-05T09:00:00Z" },
      ],
      lids: [["888000111@lid", DAN]],
      members: [
        { pk: 1, chat: 1, jid: jid(BEN), contact: null },
        { pk: 2, chat: 1, jid: "888000111@lid", contact: null },
        { pk: 3, chat: 1, jid: jid("15550005555"), contact: "Eve Stone" },
      ],
    });
    const studied = await studyRead(["ben jones", "+1 555 000 4444"], 20, { folder: shared });
    const group = studied.chats.find((c) => c.jid === G)!;
    expect(group.samples.map((x) => x.before)).toEqual(["Got it 4", null, "Eve asks", null, null]);
    expect(JSON.stringify(studied)).not.toMatch(/secret/);
    // With no skip list, every message before is kept.
    expect((await studyRead([], 20, { folder: shared })).chats.find((c) => c.jid === G)!.samples.map((x) => x.before)).toEqual(["Got it 4", "Who wrote this?", "Eve asks", "Dan's secret", "Ben's secret"]);
  });

  test("a group writer whose push name is on the skip list is never sent, a private chat name aside", async () => {
    const G = "120363000011@g.us";
    const shared = makeWaDb({
      sessions: [
        { pk: 1, jid: G, name: "Snowpeak crew", type: 1 },
        { pk: 2, jid: jid(BEN), name: "Ben Jones", type: 0 },
        { pk: 3, jid: jid(DAN), name: "Dan Brown", type: 0 },
      ],
      messages: [
        { pk: 1, chat: 1, fromMe: false, text: "Ben's secret", at: "2026-12-01T08:00:00Z", member: 1 },
        { pk: 2, chat: 1, fromMe: true, text: "Got it 1", at: "2026-12-01T09:00:00Z" },
        { pk: 3, chat: 1, fromMe: false, text: "Dan's secret", at: "2026-12-02T08:00:00Z", member: 2 },
        { pk: 4, chat: 1, fromMe: true, text: "Got it 2", at: "2026-12-02T09:00:00Z" },
        { pk: 5, chat: 1, fromMe: false, text: "Eve asks", at: "2026-12-03T08:00:00Z", member: 3 },
        ...many(1, 4, true, "2026-12-03T09:00:00Z", "Got it more"),
      ],
      lids: [["888000111@lid", DAN]],
      members: [
        { pk: 1, chat: 1, jid: jid(BEN), contact: null },
        { pk: 2, chat: 1, jid: "888000111@lid", contact: null },
        { pk: 3, chat: 1, jid: jid("15550005555"), contact: "Eve Stone" },
      ],
      // Ben's push name under his phone id; Dan's under his phone id while he writes as @lid.
      pushNames: [
        [jid(BEN), "Benny"],
        [jid(DAN), "Danny"],
      ],
    });
    const studied = await studyRead(["benny", "danny"], 20, { folder: shared });
    expect(JSON.stringify(studied)).not.toMatch(/secret/);
    expect(studied.chats.find((c) => c.jid === G)!.samples.some((x) => x.before === "Eve asks")).toBe(true);
  });

  test("an @lid writer whose number is unknown is never sent while the skip list holds a number", async () => {
    const G = "120363000012@g.us";
    const shared = makeWaDb({
      sessions: [{ pk: 1, jid: G, name: "Snowpeak crew", type: 1 }],
      messages: [{ pk: 1, chat: 1, fromMe: false, text: "Who am I", at: "2026-12-01T08:00:00Z", member: 1 }, ...many(1, 5, true, "2026-12-01T09:00:00Z", "Got it")],
      members: [{ pk: 1, chat: 1, jid: "777000999@lid", contact: "Finn" }],
    });
    const before = async (skip: string[]) => (await studyRead(skip, 20, { folder: shared })).chats[0].samples.at(-1)!.before;
    expect(await before(["+1 555 000 4444"])).toBeNull();
    // Only names on the list: a name that does not match keeps it.
    expect(await before(["ben"])).toBe("Who am I");
  });

  describe("a skip list never fails open: a read that fails for any reason but a missing table stops the study", () => {
    const G = "120363000014@g.us";
    const UNREAD = "WhatsApp's database could not be read.";

    test("the push names of a private chat", async () => {
      // Anna is known as "Annie" only by the name she set for herself.
      const spec: WaSpec = { sessions: [{ pk: 1, jid: jid(ANNA), name: null, type: 0 }], messages: many(1, 5, true, "2026-12-01T08:00:00Z", "Anna's secret"), pushNames: [[jid(ANNA), "Annie"]] };
      expect((await studyRead(["annie"], 20, { folder: makeWaDb(spec) })).chats).toEqual([]);
      await expect(studyRead(["annie"], 20, { folder: makeWaDb({ ...spec, failing: ["pushNames"] }) })).rejects.toThrow(UNREAD);
    });

    test("the push names of a group's writers", async () => {
      const spec: WaSpec = {
        sessions: [{ pk: 1, jid: G, name: "Snowpeak crew", type: 1 }],
        messages: [{ pk: 1, chat: 1, fromMe: false, text: "Ben's secret", at: "2026-12-01T08:00:00Z", member: 1 }, ...many(1, 5, true, "2026-12-01T09:00:00Z", "Got it")],
        members: [{ pk: 1, chat: 1, jid: jid(BEN), contact: null }],
        pushNames: [[jid(BEN), "Benny"]],
      };
      expect(JSON.stringify(await studyRead(["benny"], 20, { folder: makeWaDb(spec) }))).not.toMatch(/secret/);
      await expect(studyRead(["benny"], 20, { folder: makeWaDb({ ...spec, failing: ["pushNames"] }) })).rejects.toThrow(UNREAD);
    });

    test("the number of an @lid chat", async () => {
      const spec: WaSpec = { sessions: [{ pk: 1, jid: "888000222@lid", name: null, type: 0 }], messages: many(1, 5, true, "2026-12-01T08:00:00Z", "Dan's secret"), lids: [["888000222@lid", DAN]] };
      expect((await studyRead(["+1 555 000 4444"], 20, { folder: makeWaDb(spec) })).chats).toEqual([]);
      await expect(studyRead(["+1 555 000 4444"], 20, { folder: makeWaDb({ ...spec, failing: ["lids"] }) })).rejects.toThrow(UNREAD);
    });

    test("a push-name table that is not there is no push names", async () => {
      const spec: WaSpec = { sessions: [{ pk: 1, jid: jid(ANNA), name: "Anna Smith", type: 0 }], messages: many(1, 5, true, "2026-12-01T08:00:00Z") };
      expect((await studyRead(["ben"], 20, { folder: makeWaDb(spec) })).chats.map((c) => c.names)).toEqual([["Anna Smith"]]);
    });
  });

  test("names a group's samples mention stay within the cap", async () => {
    const G = "120363000013@g.us";
    const letters = (i: number) => `Zo${"abcdefghijklmnopqrstuvwxyz"[Math.floor(i / 26) % 26]}${"abcdefghijklmnopqrstuvwxyz"[i % 26]}${"abcdefghijklmnopqrstuvwxyz"[Math.floor(i / 676)]}`;
    const big = makeWaDb({
      sessions: [{ pk: 1, jid: G, name: "Big group", type: 1 }],
      messages: [...many(1, 4, true, "2026-12-01T08:00:00Z"), { pk: 9999, chat: 1, fromMe: true, text: `Thanks ${letters(590)}!`, at: "2026-12-10T08:00:00Z" }],
      members: Array.from({ length: 600 }, (_, i) => ({ pk: i + 1, chat: 1, jid: jid(`1555100${String(i).padStart(4, "0")}`), contact: letters(i) })),
    });
    const names = (await studyRead([], 20, { folder: big })).chats[0].names;
    expect(names).toHaveLength(NAMES_MAX);
    expect(names).toContain(letters(590));
  });

  test("a group with more members than the cap still reads, its names capped", async () => {
    const G = "120363000010@g.us";
    const big = makeWaDb({
      sessions: [{ pk: 1, jid: G, name: "Big group", type: 1 }],
      messages: many(1, 5, true, "2026-12-01T08:00:00Z"),
      members: Array.from({ length: NAMES_MAX + 100 }, (_, i) => ({ pk: i + 1, chat: 1, jid: jid(`1555100${String(i).padStart(4, "0")}`), contact: `Person ${i}` })),
    });
    const studied = await studyRead([], 20, { folder: big });
    expect(studied.chats[0].names).toHaveLength(NAMES_MAX);
    expect(NAMES_MAX).toBe(500);
  });

  test("from and to span the history read", async () => {
    expect(await read()).toMatchObject({ from: "2025-03-02T09:00:00.000Z", to: "2026-12-20T08:00:00.000Z" });
    expect(await read(["anna", "ben", "dan", "crew"])).toMatchObject({ chats: [], from: null, to: null, skipped: 4, total: 0 });
  });

  test("database bytes unchanged", async () => {
    const hash = () => ["ChatStorage.sqlite", "ChatStorage.sqlite-wal", "LID.sqlite"].map((f) => createHash("sha256").update(readFileSync(join(folder, f))).digest("hex"));
    const before = hash();
    await read(["ben"]);
    expect(hash()).toEqual(before);
  });

  test("no database on this Mac says so in plain words", async () => {
    await expect(studyRead([], 20, { folder: join(folder, "nope") })).rejects.toThrow("isn't on this Mac");
  });
});

describe("host entry", () => {
  test("host entry answers studyRead, and it is retryable", async () => {
    expect(hostContract.studyRead.experimental_retryable).toBe(true);
    const home = mkdtempSync(join(tmpdir(), "wa-home-"));
    mkdirSync(join(home, "Library", "Group Containers"), { recursive: true });
    symlinkSync(folder, join(home, "Library", "Group Containers", "group.net.whatsapp.WhatsApp.shared"));
    vi.stubEnv("HOME", home);
    vi.resetModules();
    try {
      const h = experimental_createHostEntryHarness((await import("../host")).default);
      const r = await h.experimental_call("studyRead", { skip: ["ben"], perChat: 1 });
      expect(r).toMatchObject({ total: 3, skipped: 1 });
      await expect(h.experimental_call("studyRead", { skip: [], perChat: 21 })).rejects.toThrow(/Too big|less than or equal/);
      await expect(h.experimental_call("studyRead", { skip: ["x".repeat(121)], perChat: 1 })).rejects.toThrow(/Too big|at most/);
      await h.experimental_dispose();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
