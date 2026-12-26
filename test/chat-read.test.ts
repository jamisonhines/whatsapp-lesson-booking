// The chat reader against a made-up WhatsApp database with the real table shapes.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { APPLE_EPOCH, appleToIso, hostContract, macByName, parseMacs, pickRead, toMessage, type ChatRead, type MacRead } from "../src/chat";
import { lookupName, plainSqliteError, readChat, readGroup, roUri, sharedGroups, sqliteArgs } from "../src/wa-read";
import hostEntry from "../host";

let folder: string;
// WhatsApp keeps its database open while it runs, so its -wal and -shm files exist; so does this one.
let whatsapp: Database.Database;
const apple = (iso: string) => Date.parse(iso) / 1000 - APPLE_EPOCH;

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "wa db ")); // a space, like "Group Containers"
  const chat = new Database(join(folder, "ChatStorage.sqlite"));
  chat.pragma("journal_mode = WAL");
  chat.exec(`CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID TEXT, ZPARTNERNAME TEXT, ZSESSIONTYPE INTEGER);
             CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZMESSAGETYPE INTEGER, ZTEXT TEXT, ZMESSAGEDATE REAL, ZGROUPMEMBER INTEGER);
             CREATE TABLE ZWAGROUPMEMBER (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZMEMBERJID TEXT, ZCONTACTNAME TEXT, ZFIRSTNAME TEXT, ZISACTIVE INTEGER, ZISADMIN INTEGER, ZCONTACTIDENTIFIER TEXT);`);
  const s = chat.prepare("INSERT INTO ZWACHATSESSION VALUES (?, ?, ?, ?)");
  s.run(1, "15550001111@s.whatsapp.net", "Anna Phone", 0);
  s.run(2, "999000111@lid", "Anna", 0);
  s.run(3, "15550002222@s.whatsapp.net", null, 0);
  s.run(4, "120363000000@g.us", "Group with Anna", 1);
  s.run(5, "15550003333@s.whatsapp.net", "  ", 0);
  const m = chat.prepare("INSERT INTO ZWAMESSAGE (Z_PK, ZCHATSESSION, ZISFROMME, ZMESSAGETYPE, ZTEXT, ZMESSAGEDATE) VALUES (?, ?, ?, ?, ?, ?)");
  m.run(10, 1, 0, 0, "old phone-chat hello", apple("2026-01-01T10:00:00Z"));
  m.run(11, 2, 0, 10, "encryption notice", apple("2026-12-01T09:00:00Z"));
  m.run(12, 2, 0, 0, "lessons in Jan?", apple("2026-12-01T10:00:00Z"));
  m.run(13, 2, 1, 0, "sure!\nwhich dates?", apple("2026-12-01T11:00:00Z"));
  m.run(14, 2, 0, 1, null, apple("2026-12-01T12:00:00Z"));
  m.run(15, 2, 0, 27, '{"system":true}', apple("2026-12-01T12:30:00Z"));
  m.run(16, 2, 0, 0, "", apple("2026-12-01T12:40:00Z"));
  m.run(18, 3, 0, 0, "someone else", apple("2026-12-03T10:00:00Z"));
  // The group (session 4). Anna is in it only by her @lid; the instructor is in it by their own @lid (from the plist).
  const gm = chat.prepare("INSERT INTO ZWAGROUPMEMBER (Z_PK, ZCHATSESSION, ZMEMBERJID, ZCONTACTNAME, ZFIRSTNAME, ZISACTIVE) VALUES (?, ?, ?, ?, ?, ?)");
  gm.run(40, 4, "999000111@lid", "Anna Contact", null, 1);
  gm.run(41, 4, "15550002222@s.whatsapp.net", null, null, 1);
  gm.run(42, 4, "777000222@lid", null, null, 1);
  gm.run(43, 4, "15550009999@s.whatsapp.net", "Left Guy", null, 0);
  gm.run(44, 4, "111222333@lid", "Alex", null, 1);
  gm.run(45, 4, "888000333@lid", null, " Nino ", 1);
  const g = chat.prepare("INSERT INTO ZWAMESSAGE (Z_PK, ZCHATSESSION, ZISFROMME, ZMESSAGETYPE, ZTEXT, ZMESSAGEDATE, ZGROUPMEMBER) VALUES (?, ?, ?, ?, ?, ?, ?)");
  g.run(17, 4, 0, 0, "group text, never in Anna's private chat", apple("2026-12-02T10:00:00Z"), 40);
  g.run(19, 4, 0, 6, "15550002222@s.whatsapp.net joined", apple("2026-12-02T10:30:00Z"), 41);
  g.run(20, 4, 0, 0, "hi all", apple("2026-12-02T11:00:00Z"), 41);
  g.run(21, 4, 1, 0, "welcome!", apple("2026-12-02T12:00:00Z"), null);
  g.run(22, 4, 0, 10, "security code changed", apple("2026-12-02T12:10:00Z"), null);
  g.run(23, 4, 0, 1, null, apple("2026-12-02T13:00:00Z"), 42);
  g.run(24, 4, 0, 0, "bye", apple("2026-12-02T14:00:00Z"), 43);
  g.run(25, 4, 0, 0, "see you on the slope", apple("2026-12-02T15:00:00Z"), 45);
  whatsapp = chat;
  const lid = new Database(join(folder, "LID.sqlite"));
  lid.exec("CREATE TABLE ZWAZACCOUNT (Z_PK INTEGER PRIMARY KEY, ZIDENTIFIER TEXT, ZPHONENUMBER TEXT)");
  lid.prepare("INSERT INTO ZWAZACCOUNT (ZIDENTIFIER, ZPHONENUMBER) VALUES (?, ?)").run("999000111@lid", "15550001111");
  lid.prepare("INSERT INTO ZWAZACCOUNT (ZIDENTIFIER, ZPHONENUMBER) VALUES (?, ?)").run("x' OR 1=1 --@lid", "15550001111");
  lid.close();
  writeOwnIds(folder, "15550000000@s.whatsapp.net", "111222333@lid");
});

/** WhatsApp's own preferences file, holding the instructor's own ids. */
function writeOwnIds(dir: string, phoneJid: string, lidJid: string): void {
  const prefs = join(dir, "Library", "Preferences");
  mkdirSync(prefs, { recursive: true });
  writeFileSync(
    join(prefs, "group.net.whatsapp.WhatsApp.shared.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>OwnJabberID</key><string>${phoneJid}</string><key>lid</key><string>${lidJid}</string></dict></plist>
`,
  );
}

afterAll(() => whatsapp.close());

const fileHash = (f: string) => createHash("sha256").update(readFileSync(join(folder, f))).digest("hex");

describe("readChat", () => {
  test("merges the phone chat and the @lid chat, oldest first, hiding WhatsApp's own rows", async () => {
    const r = await readChat("15550001111", 60, { folder, now: () => new Date("2026-12-18T12:00:00Z") });
    expect(r.chats).toEqual([
      { jid: "15550001111@s.whatsapp.net", name: "Anna Phone" },
      { jid: "999000111@lid", name: "Anna" },
    ]);
    expect(r.messages.map((m) => [m.id, m.fromMe, m.kind, m.text])).toEqual([
      [10, false, "text", "old phone-chat hello"],
      [12, false, "text", "lessons in Jan?"],
      [13, true, "text", "sure!\nwhich dates?"],
      [14, false, "image", null],
    ]);
    expect(r.newestAt).toBe("2026-12-01T12:00:00.000Z");
    expect(r.readAt).toBe("2026-12-18T12:00:00.000Z");
  });

  test("newestJid is the chat holding the newest shown message: the @lid chat for Anna, the phone chat for the other number, null with no chat", async () => {
    expect((await readChat("15550001111", 60, { folder })).newestJid).toBe("999000111@lid");
    expect((await readChat("15550002222", 60, { folder })).newestJid).toBe("15550002222@s.whatsapp.net");
    expect((await readChat("15559999999", 60, { folder })).newestJid).toBeNull();
  });

  test("the host contract: send is never retried by bb; status, sendResult and reads may be", () => {
    expect(hostContract.send.experimental_retryable).not.toBe(true);
    expect(hostContract.status.experimental_retryable).toBe(true);
    expect(hostContract.sendResult.experimental_retryable).toBe(true);
    expect(hostContract.readChat.experimental_retryable).toBe(true);
  });

  test("limit keeps the newest messages; total counts them all", async () => {
    const r = await readChat("15550001111", 2, { folder });
    expect(r.messages.map((m) => m.id)).toEqual([13, 14]);
    expect(r.total).toBeGreaterThanOrEqual(4);
  });

  test("a number with no chat: empty, not an error; group chats never count", async () => {
    const r = await readChat("15559999999", 60, { folder });
    expect(r).toMatchObject({ chats: [], messages: [], total: 0, newestAt: null });
  });

  test("a chat with no name and a blank name both read as null", async () => {
    expect((await readChat("15550002222", 60, { folder })).chats[0].name).toBeNull();
    expect((await readChat("15550003333", 60, { folder })).chats[0].name).toBeNull();
  });

  test("refuses anything that is not digits with a country code, before touching the database", async () => {
    for (const bad of ["0555123456", "+15550001111", "1555' OR 1=1 --", "12", ""]) {
      await expect(readChat(bad, 60, { folder })).rejects.toThrow("Not a phone number");
    }
  });

  test("a broken database file gives a fixed phrase, not SQLite's own words", async () => {
    const bad = mkdtempSync(join(tmpdir(), "wa-bad-"));
    writeFileSync(join(bad, "ChatStorage.sqlite"), "this is not a database, Anna's secret 1234");
    const err = await readChat("15550001111", 60, { folder: bad }).catch((e: Error) => e.message);
    expect(err).toMatch(/^WhatsApp's database (can't be opened on this Mac|could not be read)\.$/);
  });

  test("no database on this Mac says so in plain words", async () => {
    await expect(readChat("15550001111", 60, { folder: join(folder, "nope") })).rejects.toThrow("isn't on this Mac");
  });

  test("reading changes nothing in the database files", async () => {
    const before = fileHash("ChatStorage.sqlite");
    await readChat("15550001111", 60, { folder });
    expect(fileHash("ChatStorage.sqlite")).toBe(before);
  });

  test("each of the three read-only locks is passed to sqlite3", () => {
    const args = sqliteArgs("/x/ChatStorage.sqlite", "SELECT 1");
    expect(args[0]).toBe("-readonly");
    expect(args).toContain("PRAGMA query_only=1;");
    expect(args).toContain("file:/x/ChatStorage.sqlite?mode=ro");
    expect(args[args.length - 1]).toBe("SELECT 1");
  });

  test("SQLite errors become fixed phrases that never carry database text", () => {
    const secret = "Hi Alex, my card number is 1234";
    for (const raw of [`database is locked ${secret}`, `no such column: ${secret}`, `unable to open database ${secret}`, `near "${secret}": syntax error`]) {
      expect(plainSqliteError(raw)).not.toContain("1234");
    }
    expect(plainSqliteError("Error: database is locked")).toBe("WhatsApp's database is busy. Try again in a moment.");
  });

  test("the URI is read-only and survives spaces, ? and #", () => {
    expect(roUri("/a b/c?d#e.sqlite")).toBe("file:/a%20b/c%3Fd%23e.sqlite?mode=ro");
  });
});

describe("host entry", () => {
  test("readChat goes through the contract and refuses a bad number at the boundary", async () => {
    const h = experimental_createHostEntryHarness(hostEntry);
    await expect(h.experimental_call("readChat", { phone: "+1555", limit: 10 })).rejects.toThrow();
    await expect(h.experimental_call("readChat", { phone: "15550001111", limit: 500 })).rejects.toThrow();
    await h.experimental_dispose();
  });
});

describe("lookupName", () => {
  test("finds the partner name of the phone or @lid chat", async () => {
    expect(await lookupName("15550001111", { folder })).toEqual({ name: "Anna Phone" });
  });

  test("falls back to the push name; null when neither", async () => {
    const f = mkdtempSync(join(tmpdir(), "wa push "));
    const db = new Database(join(f, "ChatStorage.sqlite"));
    db.exec(`CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID TEXT, ZPARTNERNAME TEXT, ZSESSIONTYPE INTEGER);
             CREATE TABLE ZWAPROFILEPUSHNAME (Z_PK INTEGER PRIMARY KEY, ZJID TEXT, ZPUSHNAME TEXT);`);
    db.prepare("INSERT INTO ZWACHATSESSION VALUES (?, ?, ?, ?)").run(1, "15550004444@s.whatsapp.net", "  ", 0);
    db.prepare("INSERT INTO ZWAPROFILEPUSHNAME (ZJID, ZPUSHNAME) VALUES (?, ?)").run("15550004444@s.whatsapp.net", " Pushy ");
    db.close();
    expect(await lookupName("15550004444", { folder: f })).toEqual({ name: "Pushy" });
    expect(await lookupName("15550005555", { folder: f })).toEqual({ name: null });
    // No push-name table (an older WhatsApp): null, never an error.
    expect(await lookupName("15550002222", { folder })).toEqual({ name: null });
  });

  test("a Mac without WhatsApp's database gives null", async () => {
    expect(await lookupName("15550001111", { folder: mkdtempSync(join(tmpdir(), "empty ")) })).toEqual({ name: null });
  });

  test("the host entry offers lookupName and refuses a bad number", async () => {
    const h = experimental_createHostEntryHarness(hostEntry);
    expect(hostContract.lookupName).toBeDefined();
    await expect(h.experimental_call("lookupName", { phone: "+1555" })).rejects.toThrow();
    await h.experimental_dispose();
  });
});

const GROUP = "120363000000@g.us";

describe("readGroup", () => {
  test("readGroup returns messages oldest first with author names", async () => {
    const r = await readGroup(GROUP, 60, { folder, now: () => new Date("2026-12-18T12:00:00Z") });
    expect(r.chats).toEqual([{ jid: GROUP, name: "Group with Anna" }]);
    expect(r.messages.map((m) => [m.id, m.fromMe, m.kind, m.author])).toEqual([
      [17, false, "text", "Anna Contact"],
      [20, false, "text", "+15550002222"],
      [21, true, "text", null],
      [23, false, "image", "Someone"],
      [24, false, "text", "Left Guy"],
      [25, false, "text", "Someone"], // only a ZFIRSTNAME, which WhatsApp fills with a code: never a name
    ]);
    expect(r.total).toBe(6);
    expect(r.newestAt).toBe("2026-12-02T15:00:00.000Z");
    expect(r.newestJid).toBe(GROUP);
    expect(r.readAt).toBe("2026-12-18T12:00:00.000Z");
  });

  test("readGroup hides join/leave rows (types 6, 10)", async () => {
    const ids = (await readGroup(GROUP, 60, { folder })).messages.map((m) => m.id);
    expect(ids).not.toContain(19);
    expect(ids).not.toContain(22);
  });

  test("members: active people only, never the instructor themself", async () => {
    const r = await readGroup(GROUP, 60, { folder });
    expect(r.members).toEqual([
      { jid: "999000111@lid", name: "Anna Contact" },
      { jid: "15550002222@s.whatsapp.net", name: "+15550002222" },
      { jid: "777000222@lid", name: null },
      { jid: "888000333@lid", name: null },
    ]);
  });

  test("limit keeps the newest messages", async () => {
    expect((await readGroup(GROUP, 2, { folder })).messages.map((m) => m.id)).toEqual([24, 25]);
  });

  test("a group not on this Mac: empty, not an error", async () => {
    expect(await readGroup("120363999999@g.us", 60, { folder })).toMatchObject({ chats: [], messages: [], members: [], total: 0, newestAt: null, newestJid: null });
  });

  test("private chats never get an author", async () => {
    const r = await readChat("15550001111", 60, { folder });
    expect(r.messages.every((m) => !("author" in m))).toBe(true);
  });

  test("readGroup refuses a non-group jid", async () => {
    for (const bad of ["15550001111@s.whatsapp.net", "999000111@lid", "120363000000@g.us' OR 1=1 --", "abc@g.us", ""]) {
      await expect(readGroup(bad, 60, { folder })).rejects.toThrow("Not a WhatsApp group");
    }
    const h = experimental_createHostEntryHarness(hostEntry);
    await expect(h.experimental_call("readGroup", { jid: "15550001111@s.whatsapp.net", limit: 10 })).rejects.toThrow("Not a WhatsApp group id");
    await expect(h.experimental_call("readGroup", { jid: GROUP, limit: 0 })).rejects.toThrow(/Too small/);
    await expect(h.experimental_call("readGroup", { jid: GROUP, limit: 201 })).rejects.toThrow(/Too big/);
    await h.experimental_dispose();
  });
});

describe("sharedGroups", () => {
  test("a member only known as @lid is found by sharedGroups through LID.sqlite", async () => {
    // Anna is in the group only as 999000111@lid; her number reaches it through LID.sqlite.
    const r = await sharedGroups(["15550001111"], { folder });
    expect(r.groups).toEqual([
      { jid: GROUP, name: "Group with Anna", members: ["Anna Contact", "+15550002222"], memberCount: 4, lastAt: "2026-12-02T15:00:00.000Z" },
    ]);
  });

  test("an inactive member does not make a group shared; a number in no group gives none", async () => {
    expect((await sharedGroups(["15550009999"], { folder })).groups).toEqual([]);
    expect((await sharedGroups(["15558888888"], { folder })).groups).toEqual([]);
  });

  test("sharedGroups returns newest first, at most 20", async () => {
    const f = mkdtempSync(join(tmpdir(), "wa groups "));
    const db = new Database(join(f, "ChatStorage.sqlite"));
    db.exec(`CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID TEXT, ZPARTNERNAME TEXT, ZSESSIONTYPE INTEGER, ZREMOVED INTEGER);
             CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZMESSAGETYPE INTEGER, ZTEXT TEXT, ZMESSAGEDATE REAL, ZGROUPMEMBER INTEGER, ZPUSHNAME TEXT);
             CREATE TABLE ZWAGROUPMEMBER (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZMEMBERJID TEXT, ZCONTACTNAME TEXT, ZFIRSTNAME TEXT, ZISACTIVE INTEGER, ZISADMIN INTEGER, ZCONTACTIDENTIFIER TEXT);
             CREATE TABLE ZWAPROFILEPUSHNAME (Z_PK INTEGER PRIMARY KEY, ZJID TEXT, ZPUSHNAME TEXT);`);
    const s = db.prepare("INSERT INTO ZWACHATSESSION VALUES (?, ?, ?, ?, ?)");
    const gm = db.prepare("INSERT INTO ZWAGROUPMEMBER (ZCHATSESSION, ZMEMBERJID, ZISACTIVE) VALUES (?, ?, ?)");
    const m = db.prepare("INSERT INTO ZWAMESSAGE (ZCHATSESSION, ZISFROMME, ZMESSAGETYPE, ZTEXT, ZMESSAGEDATE, ZGROUPMEMBER, ZPUSHNAME) VALUES (?, ?, ?, ?, ?, ?, ?)");
    const day = (n: number) => apple(`2026-11-${String(n).padStart(2, "0")}T10:00:00Z`);
    // Groups 1..20 share the number, each with one message on day n; group 21 has no messages;
    // 22 has the number only as a member who left; 23 was removed; 24 is a private chat.
    for (let n = 1; n <= 24; n++) {
      s.run(n, n === 24 ? "15550001111@s.whatsapp.net" : `12036300000${String(n).padStart(2, "0")}@g.us`, `Group ${n}`, n === 24 ? 0 : 1, n === 23 ? 1 : 0);
      if (n <= 21 || n === 23) gm.run(n, "15550001111@s.whatsapp.net", 1);
      if (n === 22) gm.run(n, "15550001111@s.whatsapp.net", 0);
      if (n !== 21) m.run(n, 0, 0, `hello ${n}`, day(n), null, null);
    }
    // A newer join row in group 1 does not make it newer.
    m.run(1, 0, 6, "joined", day(25), null, null);
    // Group 20: the instructor, and eight more people: Luka by his profile push name; the rest carry a
    // push name only on their messages, which WhatsApp 26.49/27.1 fill with a code: never shown.
    gm.run(20, "111222333@lid", 1);
    for (let i = 1; i <= 8; i++) {
      const pk = Number(gm.run(20, `55500000${i}@lid`, 1).lastInsertRowid);
      if (i > 1) m.run(20, 0, 0, `hi from ${i}`, apple("2026-11-20T09:00:00Z"), pk, `P${i}`);
    }
    db.prepare("INSERT INTO ZWAPROFILEPUSHNAME (ZJID, ZPUSHNAME) VALUES (?, ?)").run("555000001@lid", "Luka");
    db.close();
    writeOwnIds(f, "15550000000@s.whatsapp.net", "111222333@lid");

    const r = await sharedGroups(["15550001111"], { folder: f });
    expect(r.groups).toHaveLength(20);
    expect(r.groups.map((g) => g.name)).toEqual(Array.from({ length: 20 }, (_, i) => `Group ${20 - i}`));
    expect(r.groups[19]).toMatchObject({ jid: "1203630000001@g.us", lastAt: "2026-11-01T10:00:00.000Z" });
    expect(r.groups[0]).toMatchObject({ memberCount: 9, members: ["Group 24", "Luka"] }); // Group 24 is the instructor's private chat with 15550001111
    expect(r.groups[1]).toMatchObject({ members: ["Group 24"], memberCount: 1 });
    // A newer system row does not count as the group's last message.
    expect(r.groups.find((g) => g.name === "Group 1")?.lastAt).toBe("2026-11-01T10:00:00.000Z");
    // readGroup never names a writer by the push name on their messages.
    const g20 = await readGroup("1203630000020@g.us", 60, { folder: f });
    expect(g20.messages.filter((x) => x.text?.startsWith("hi from")).map((x) => x.author)).toEqual(Array(7).fill("Someone"));
  });

  test("the host contract checks the numbers", async () => {
    const h = experimental_createHostEntryHarness(hostEntry);
    await expect(h.experimental_call("sharedGroups", { phones: [] })).rejects.toThrow(/Too small/);
    await expect(h.experimental_call("sharedGroups", { phones: ["+1555"] })).rejects.toThrow("Not a phone number");
    await expect(h.experimental_call("sharedGroups", { phones: Array.from({ length: 21 }, (_, i) => `1555000${String(i).padStart(4, "0")}`) })).rejects.toThrow(/Too big/);
    await h.experimental_dispose();
    await expect(sharedGroups(["1555' OR 1=1 --"], { folder })).rejects.toThrow("Not a phone number");
  });

  test("a group made on WhatsApp 26.49/27.1: names come from the instructor's chat with the member's number, never from the coded columns", async () => {
    // Live, 2026-12-22 (the Lessons-made group): members are @lid only, ZCONTACTNAME is '',
    // ZFIRSTNAME holds a code like "+GKHRqdkG" and every group message's ZPUSHNAME a base64 blob.
    const f = mkdtempSync(join(tmpdir(), "wa lid group "));
    const db = new Database(join(f, "ChatStorage.sqlite"));
    db.exec(`CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID TEXT, ZPARTNERNAME TEXT, ZSESSIONTYPE INTEGER, ZREMOVED INTEGER);
             CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZMESSAGETYPE INTEGER, ZTEXT TEXT, ZMESSAGEDATE REAL, ZGROUPMEMBER INTEGER, ZPUSHNAME TEXT);
             CREATE TABLE ZWAGROUPMEMBER (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZMEMBERJID TEXT, ZCONTACTNAME TEXT, ZFIRSTNAME TEXT, ZISACTIVE INTEGER, ZISADMIN INTEGER, ZCONTACTIDENTIFIER TEXT);
             CREATE TABLE ZWAPROFILEPUSHNAME (Z_PK INTEGER PRIMARY KEY, ZJID TEXT, ZPUSHNAME TEXT);`);
    const s = db.prepare("INSERT INTO ZWACHATSESSION VALUES (?, ?, ?, ?, ?)");
    s.run(1, "1203634000001@g.us", "Lessons group", 1, 0);
    s.run(2, "15557770001@s.whatsapp.net", "Snow Box", 0, 0); // the instructor's chat with member 1's number
    const gm = db.prepare("INSERT INTO ZWAGROUPMEMBER (Z_PK, ZCHATSESSION, ZMEMBERJID, ZCONTACTNAME, ZFIRSTNAME, ZISACTIVE) VALUES (?, ?, ?, ?, ?, ?)");
    gm.run(10, 1, "111222333@lid", "", "+GKHRqdkG", 1); // the instructor
    gm.run(11, 1, "700000001@lid", "", "+GKHRqdkG", 1); // has a chat with the instructor by number
    gm.run(12, 1, "700000002@lid", "", "CKHRqdkGIAA=", 1); // only a profile push name, on the number
    gm.run(13, 1, "700000003@lid", "", "CKLRqdkGIAA=", 1); // only a number in LID.sqlite
    gm.run(14, 1, "700000004@lid", "", "CJzSqdkGIAA=", 1); // nothing known
    const m = db.prepare("INSERT INTO ZWAMESSAGE (ZCHATSESSION, ZISFROMME, ZMESSAGETYPE, ZTEXT, ZMESSAGEDATE, ZGROUPMEMBER, ZPUSHNAME) VALUES (?, ?, ?, ?, ?, ?, ?)");
    for (const [i, pk] of [11, 12, 13, 14].entries()) m.run(1, 0, 0, `text ${i}`, apple(`2026-12-22T12:1${i}:00Z`), pk, "CJ3SqdkGIABIAZABAPABAtgChKi2k/7mmAM=");
    db.prepare("INSERT INTO ZWAPROFILEPUSHNAME (ZJID, ZPUSHNAME) VALUES (?, ?)").run("15557770002@s.whatsapp.net", "Nika");
    db.close();
    const lid = new Database(join(f, "LID.sqlite"));
    lid.exec("CREATE TABLE ZWAZACCOUNT (Z_PK INTEGER PRIMARY KEY, ZIDENTIFIER TEXT, ZPHONENUMBER TEXT)");
    const l = lid.prepare("INSERT INTO ZWAZACCOUNT (ZIDENTIFIER, ZPHONENUMBER) VALUES (?, ?)");
    l.run("700000001@lid", "15557770001");
    l.run("700000002@lid", "15557770002");
    l.run("700000003@lid", "15557770003");
    l.run("700000004@lid", "1' OR 1=1 --");
    lid.close();
    writeOwnIds(f, "15550000000@s.whatsapp.net", "111222333@lid");

    const r = await readGroup("1203634000001@g.us", 60, { folder: f });
    expect(r.messages.map((x) => x.author)).toEqual(["Snow Box", "Nika", "+15557770003", "Someone"]);
    expect(r.members.map((x) => x.name)).toEqual(["Snow Box", "Nika", "+15557770003", null]);
    const g = await sharedGroups(["15557770001"], { folder: f });
    expect(g.groups[0]).toMatchObject({ members: ["Snow Box", "Nika", "+15557770003"], memberCount: 4 });
  });

  test("readGroup and sharedGroups may be retried by bb", () => {
    expect(hostContract.readGroup.experimental_retryable).toBe(true);
    expect(hostContract.sharedGroups.experimental_retryable).toBe(true);
  });

  test("the DB file is unchanged after both reads", async () => {
    const before = [fileHash("ChatStorage.sqlite"), fileHash("LID.sqlite")];
    await readGroup(GROUP, 60, { folder });
    await sharedGroups(["15550001111", "15550002222"], { folder });
    expect([fileHash("ChatStorage.sqlite"), fileHash("LID.sqlite")]).toEqual(before);
  });
});

describe("toMessage", () => {
  test("hidden, empty and system-looking rows are dropped; unknown kinds show as Message", () => {
    expect(toMessage({ id: 1, fromMe: 0, type: 6, text: "joined", at: 0 })).toBeNull();
    expect(toMessage({ id: 1, fromMe: 0, type: 0, text: null, at: 0 })).toBeNull();
    expect(toMessage({ id: 1, fromMe: 0, type: 99, text: "x@s.whatsapp.net", at: 0 })).toBeNull();
    expect(toMessage({ id: 1, fromMe: 1, type: 99, text: "plain", at: 0 })).toEqual({ id: 1, fromMe: true, at: appleToIso(0), kind: "other", text: null });
    expect(toMessage({ id: 1, fromMe: 0, type: null, text: "hi", at: 0 })?.kind).toBe("text");
    expect(toMessage({ id: 1, fromMe: 0, type: 0, text: "x".repeat(5000), at: 0 })?.text?.length).toBe(4000);
  });
});

describe("pickRead", () => {
  const read = (newestAt: string | null, total: number): ChatRead => ({ chats: [{ jid: "1@lid", name: null }], messages: [], total, newestAt, newestJid: newestAt === null ? null : "1@lid", readAt: "" });
  const mac = (hostId: string, r: ChatRead | null, error: string | null = null): MacRead => ({ hostId, mac: hostId, read: r, error });

  test("the Mac with the newest message wins, even when it is second in the list", () => {
    expect(pickRead([mac("air", read("2026-12-17T10:00:00Z", 50)), mac("pro", read("2026-12-18T10:00:00Z", 7))])?.hostId).toBe("pro");
  });
  test("a tie goes to more messages, then to the first Mac", () => {
    expect(pickRead([mac("air", read("2026-12-18T10:00:00Z", 5)), mac("pro", read("2026-12-18T10:00:00Z", 7))])?.hostId).toBe("pro");
    expect(pickRead([mac("air", read("2026-12-18T10:00:00Z", 7)), mac("pro", read("2026-12-18T10:00:00Z", 7))])?.hostId).toBe("air");
  });
  test("failed reads and Macs without the chat are skipped; none found is null", () => {
    expect(pickRead([mac("air", null, "offline"), mac("pro", read("2026-12-18T10:00:00Z", 1))])?.hostId).toBe("pro");
    expect(pickRead([mac("air", { ...read(null, 0), chats: [] }), mac("pro", null, "offline")])).toBeNull();
  });
});

describe("parseMacs", () => {
  test("hostId=Name pairs in order; junk skipped; a missing name falls back to the id", () => {
    expect(parseMacs(" host_a=MacBook Air , host_b , bad=Thing, host_c= ")).toEqual([
      { hostId: "host_a", mac: "MacBook Air" },
      { hostId: "host_b", mac: "host_b" },
      { hostId: "host_c", mac: "host_c" },
    ]);
  });
});

describe("macByName", () => {
  const macs = parseMacs("host_a=MacBook Air,host_b=MacBook Pro,host_c=Air");
  const two = macs.slice(0, 2);
  test("one whole word of a label, whatever the case", () => {
    expect(macByName(two, "air").hostId).toBe("host_a");
    expect(macByName(two, "PRO").hostId).toBe("host_b");
    expect(macByName(two, "macbook air").hostId).toBe("host_a");
  });
  test("a whole label wins over a label that only has the word", () => {
    expect(macByName(macs, "air").hostId).toBe("host_c");
  });
  test("part of a word finds nothing, and the words list the Macs", () => {
    expect(() => macByName(two, "Ai")).toThrow('No Mac called "Ai" in "Macs to read WhatsApp from". Your Macs: MacBook Air, MacBook Pro.');
  });
  test("a word more than one label has", () => {
    expect(() => macByName(two, "MacBook")).toThrow('"MacBook" matches more than one Mac: MacBook Air, MacBook Pro. Use the full name.');
  });
});
