// listPeople: every private WhatsApp chat's number, name and last message time, against a made-up database.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { APPLE_EPOCH, appleToIso, hostContract, PEOPLE_MAX, peopleOut, type PeopleRead } from "../src/chat";
import { listPeople } from "../src/wa-read";

const apple = (iso: string) => Date.parse(iso) / 1000 - APPLE_EPOCH;
const DAY = 86_400;
const A = apple("2026-11-01T10:00:00Z");
const B = apple("2026-12-01T10:00:00Z");
const T1 = apple("2026-12-10T10:00:00Z");
const T2 = apple("2026-12-11T10:00:00Z");

type Build = { contacts?: boolean; push?: boolean; lastColumn?: boolean };

/** A WhatsApp folder: ChatStorage, LID.sqlite, ContactsV2.sqlite and the own-ids plist. */
function makeFolder(name: string, opts: Build = {}): string {
  const { contacts = true, push = true, lastColumn = true } = opts;
  const dir = mkdtempSync(join(tmpdir(), name)); // a space in the name, like "Group Containers"
  const chat = new Database(join(dir, "ChatStorage.sqlite"));
  chat.exec(`CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID TEXT, ZPARTNERNAME TEXT, ZSESSIONTYPE INTEGER${lastColumn ? ", ZLASTMESSAGEDATE REAL" : ""}, ZREMOVED INTEGER);
             CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZMESSAGETYPE INTEGER, ZTEXT TEXT, ZMESSAGEDATE REAL);`);
  if (push) chat.exec("CREATE TABLE ZWAPROFILEPUSHNAME (Z_PK INTEGER PRIMARY KEY, ZJID TEXT, ZPUSHNAME TEXT);");
  const s = lastColumn
    ? chat.prepare("INSERT INTO ZWACHATSESSION (Z_PK, ZCONTACTJID, ZPARTNERNAME, ZSESSIONTYPE, ZLASTMESSAGEDATE, ZREMOVED) VALUES (?, ?, ?, ?, ?, ?)")
    : chat.prepare("INSERT INTO ZWACHATSESSION (Z_PK, ZCONTACTJID, ZPARTNERNAME, ZSESSIONTYPE, ZREMOVED) VALUES (?, ?, ?, ?, ?)");
  const session = (pk: number, jid: string, partner: string | null, type: number, last: number | null, removed: number | null = null) =>
    lastColumn ? s.run(pk, jid, partner, type, last, removed) : s.run(pk, jid, partner, type, removed);
  // One person: a phone chat (older) and an @lid chat (newer) that LID.sqlite ties to the same number.
  session(1, "999111222@s.whatsapp.net", null, 0, A);
  session(2, "12345@lid", "Merged Saved", 0, B);
  // An @lid chat with its number in LID.sqlite, and one with its number only in the address book.
  session(3, "22222@lid", null, 0, apple("2026-10-01T10:00:00Z"));
  session(4, "33333@lid", null, 0, apple("2026-09-01T10:00:00Z"));
  // An @lid chat with no number anywhere.
  session(5, "44444@lid", "No Number Nell", 0, apple("2026-08-01T10:00:00Z"));
  // Left out: a removed chat, a group, the instructor's own two ids, and an @lid chat holding the instructor's number.
  session(6, "999555666@s.whatsapp.net", "Removed Rita", 0, B, 1);
  session(7, "120363000001@g.us", "Ski group", 1, B);
  session(8, "999000000@s.whatsapp.net", "Me", 0, B);
  session(9, "99900@lid", "Me too", 0, B);
  session(10, "55555@lid", "Me again", 0, B);
  // A pinned chat: WhatsApp puts its last date far ahead.
  session(11, "999666777@s.whatsapp.net", "Pinned Pia", 0, Date.now() / 1000 - APPLE_EPOCH + 400 * DAY);
  // Names: saved, saved through the address book by +digits, push, and none.
  session(12, "999800001@s.whatsapp.net", "Saved Sam", 0, apple("2026-07-04T10:00:00Z"));
  session(13, "999800002@s.whatsapp.net", "+999 800 002", 0, apple("2026-07-03T10:00:00Z"));
  session(14, "80003@lid", null, 0, apple("2026-07-02T10:00:00Z"));
  session(15, "999800004@s.whatsapp.net", null, 0, null);
  // Not a person id: never read.
  session(16, "status@broadcast", "Status", 0, B);
  const m = chat.prepare("INSERT INTO ZWAMESSAGE (Z_PK, ZCHATSESSION, ZISFROMME, ZMESSAGETYPE, ZTEXT, ZMESSAGEDATE) VALUES (?, ?, ?, ?, ?, ?)");
  m.run(1, 11, 0, 0, "SECRET", T1);
  m.run(2, 11, 0, 10, "SECRET security code changed", T2);
  m.run(3, 1, 1, 0, "SECRET too", A);
  if (push) {
    const p = chat.prepare("INSERT INTO ZWAPROFILEPUSHNAME (ZJID, ZPUSHNAME) VALUES (?, ?)");
    p.run("999800003@s.whatsapp.net", "Pushy Pat");
    p.run("80003@lid", "Lid Push");
  }
  chat.close();

  const lid = new Database(join(dir, "LID.sqlite"));
  lid.exec("CREATE TABLE ZWAZACCOUNT (Z_PK INTEGER PRIMARY KEY, ZIDENTIFIER TEXT, ZPHONENUMBER TEXT, ZDISPLAYNAME TEXT)");
  const l = lid.prepare("INSERT INTO ZWAZACCOUNT (ZIDENTIFIER, ZPHONENUMBER, ZDISPLAYNAME) VALUES (?, ?, ?)");
  l.run("12345@lid", "999111222", null);
  l.run("22222@lid", "999222333", null);
  l.run("99900@lid", "999000000", null);
  l.run("55555@lid", "999000000", null);
  l.run("80003@lid", "999800003", "Lid Lou");
  lid.close();

  if (contacts) {
    const book = new Database(join(dir, "ContactsV2.sqlite"));
    book.exec("CREATE TABLE ZWAADDRESSBOOKCONTACT (Z_PK INTEGER PRIMARY KEY, ZLID TEXT, ZFULLNAME TEXT, ZPHONENUMBER TEXT)");
    const c = book.prepare("INSERT INTO ZWAADDRESSBOOKCONTACT (ZLID, ZFULLNAME, ZPHONENUMBER) VALUES (?, ?, ?)");
    c.run("33333@lid", "Book Person", "+999333444");
    // A number-only address book name is never a saved name: the next name, or the push name, wins.
    c.run(null, "+999 800 002", "+999800002");
    c.run(null, "Book Bea", "+999800002");
    c.run("80003@lid", "+999 800 003", "+999800003");
    book.close();
  }
  writeOwnIds(dir, "999000000@s.whatsapp.net", "99900@lid");
  return dir;
}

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

let folder: string;
let read: PeopleRead;
const row = (r: PeopleRead, phone: string) => r.people.find((p) => p.phone === phone);

beforeAll(async () => {
  folder = makeFolder("wa people ");
  read = await listPeople({ folder });
});

describe("listPeople", () => {
  test("a phone chat and its @lid chat are one row, with the newer date", () => {
    expect(read.people.filter((p) => p.phone === "999111222")).toEqual([{ phone: "999111222", name: "Merged Saved", nameKind: "saved", lastAt: appleToIso(B) }]);
  });

  test("an @lid chat takes its number from LID.sqlite, else the address book", () => {
    expect(row(read, "999222333")).toEqual({ phone: "999222333", name: null, nameKind: "number", lastAt: "2026-10-01T10:00:00.000Z" });
    expect(row(read, "999333444")).toEqual({ phone: "999333444", name: "Book Person", nameKind: "saved", lastAt: "2026-09-01T10:00:00.000Z" });
  });

  test("an @lid chat with no number anywhere is left out and counted", () => {
    expect(read.noNumber).toBe(1);
    expect(JSON.stringify(read)).not.toContain("No Number Nell");
  });

  test("removed chats, groups and own ids are left out", () => {
    // Every row, newest first, a null date last.
    expect(read.people.map((p) => p.phone)).toEqual(["999666777", "999111222", "999222333", "999333444", "999800001", "999800002", "999800003", "999800004"]);
    expect(read.dropped).toBe(0);
    for (const gone of ["Removed Rita", "Ski group", "Me", "Status"]) expect(read.people.map((p) => p.name)).not.toContain(gone);
    expect(peopleOut.parse(read)).toEqual(read);
  });

  test("a pinned chat's date comes from its newest visible message", () => {
    expect(row(read, "999666777")?.lastAt).toBe(appleToIso(T1));
  });

  test("names: saved, then address book, then push (no tilde), then number", () => {
    expect(["999800001", "999800002", "999800003", "999800004"].map((p) => row(read, p))).toEqual([
      { phone: "999800001", name: "Saved Sam", nameKind: "saved", lastAt: "2026-07-04T10:00:00.000Z" },
      { phone: "999800002", name: "Book Bea", nameKind: "saved", lastAt: "2026-07-03T10:00:00.000Z" },
      { phone: "999800003", name: "Pushy Pat", nameKind: "push", lastAt: "2026-07-02T10:00:00.000Z" },
      { phone: "999800004", name: null, nameKind: "number", lastAt: null },
    ]);
    expect(read.people.some((p) => p.name?.includes("~"))).toBe(false);
  });

  test("no message text is read", () => {
    expect(JSON.stringify(read)).not.toContain("SECRET");
  });

  test("a missing ContactsV2.sqlite or push-name table is not an error", async () => {
    const r = await listPeople({ folder: makeFolder("wa people bare ", { contacts: false, push: false }) });
    // The address book's number is gone with it; LID.sqlite's own display name still counts as a push name.
    expect(r.noNumber).toBe(2);
    expect(row(r, "999333444")).toBeUndefined();
    expect(row(r, "999800002")).toMatchObject({ name: null, nameKind: "number" });
    expect(row(r, "999800003")).toMatchObject({ name: "Lid Lou", nameKind: "push" });
  });

  test("a ContactsV2.sqlite that can't be read only drops the address book", async () => {
    const dir = makeFolder("wa people bad book ", { contacts: false });
    writeFileSync(join(dir, "ContactsV2.sqlite"), "not a database, just text that is long enough to be read as one");
    const r = await listPeople({ folder: dir });
    expect(r.noNumber).toBe(2);
    expect(row(r, "999333444")).toBeUndefined();
    expect(row(r, "999800002")).toMatchObject({ name: null, nameKind: "number" });
    expect(row(r, "999111222")).toMatchObject({ name: "Merged Saved", nameKind: "saved" });
  });

  test("a LID.sqlite that can't be read stops the read", async () => {
    const dir = makeFolder("wa people bad lid ");
    writeFileSync(join(dir, "LID.sqlite"), "not a database, just text that is long enough to be read as one");
    await expect(listPeople({ folder: dir })).rejects.toThrow("can't be opened");
  });

  test("a missing LID.sqlite is not an error, only fewer numbers", async () => {
    const dir = makeFolder("wa people no lid ");
    rmSync(join(dir, "LID.sqlite"));
    const r = await listPeople({ folder: dir });
    // 12345, 22222, 44444 and 55555 (the instructor's number) have none; 33333 and 80003 keep the address book's.
    expect(r.noNumber).toBe(4);
    expect(r.people.map((p) => p.phone)).toEqual(["999666777", "999111222", "999333444", "999800001", "999800002", "999800003", "999800004"]);
    expect(row(r, "999111222")).toMatchObject({ name: null, nameKind: "number", lastAt: appleToIso(A) });
  });

  test("a ChatStorage without ZLASTMESSAGEDATE gives the changed-shape words", async () => {
    await expect(listPeople({ folder: makeFolder("wa people old ", { lastColumn: false }) })).rejects.toThrow("changed shape");
  });

  test("no ChatStorage.sqlite says so in plain words", async () => {
    await expect(listPeople({ folder: join(folder, "nope") })).rejects.toThrow("isn't on this Mac");
  });

  test("more than PEOPLE_MAX keeps the newest and counts the rest", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wa people many "));
    const db = new Database(join(dir, "ChatStorage.sqlite"));
    db.exec(`CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID TEXT, ZPARTNERNAME TEXT, ZSESSIONTYPE INTEGER, ZLASTMESSAGEDATE REAL);
             CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZMESSAGETYPE INTEGER, ZTEXT TEXT, ZMESSAGEDATE REAL);`);
    const s = db.prepare("INSERT INTO ZWACHATSESSION VALUES (?, ?, ?, 0, ?)");
    db.transaction(() => {
      for (let i = 1; i <= PEOPLE_MAX + 2; i++) s.run(i, `${999_000_000 + i}@s.whatsapp.net`, null, A + i * 60);
    })();
    db.close();
    const r = await listPeople({ folder: dir });
    expect(r.people).toHaveLength(PEOPLE_MAX);
    expect(r.dropped).toBe(2);
    expect(r.people[0].phone).toBe(String(999_000_000 + PEOPLE_MAX + 2));
    expect(r.people.map((p) => p.phone)).not.toContain("999000001");
  });
});

describe("host entry", () => {
  test("the host entry answers listPeople through the contract", async () => {
    expect(hostContract.listPeople.experimental_retryable).toBe(true);
    const home = mkdtempSync(join(tmpdir(), "wa-home-"));
    mkdirSync(join(home, "Library", "Group Containers"), { recursive: true });
    symlinkSync(folder, join(home, "Library", "Group Containers", "group.net.whatsapp.WhatsApp.shared"));
    vi.stubEnv("HOME", home);
    vi.resetModules();
    try {
      const h = experimental_createHostEntryHarness((await import("../host")).default);
      expect(await h.experimental_call("listPeople", {})).toEqual(read);
      await expect(h.experimental_call("listPeople", { q: "x" } as never)).rejects.toThrow();
      await h.experimental_dispose();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
