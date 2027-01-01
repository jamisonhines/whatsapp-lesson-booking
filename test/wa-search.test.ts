// searchChats: which private chats hold some words, against a made-up WhatsApp database. What goes out
// is a name, a number, a time and a count; never a text, and never a chat that doesn't match.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { beforeAll, describe, expect, test } from "vitest";
import { APPLE_EPOCH, hostContract, SEARCH_MAX, searchOut, searchWord } from "../src/chat";
import { mergeSearch } from "../src/people";
import { globPattern, searchChats, wordTest } from "../src/wa-read";

const NOW = new Date("2027-01-01T12:00:00Z");
const at = (iso: string) => Date.parse(iso) / 1000 - APPLE_EPOCH;
const DEC = "2026-12-20T10:00:00.000Z";

type Chat = { jid: string; name?: string | null; type?: number; removed?: number; texts: (string | [text: string | null, iso: string, type?: number])[] };
function makeFolder(chats: Chat[]): string {
  const dir = mkdtempSync(join(tmpdir(), "wa search "));
  const db = new Database(join(dir, "ChatStorage.sqlite"));
  db.exec(`CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID TEXT, ZPARTNERNAME TEXT, ZSESSIONTYPE INTEGER, ZLASTMESSAGEDATE REAL, ZREMOVED INTEGER);
           CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZMESSAGETYPE INTEGER, ZTEXT TEXT, ZMESSAGEDATE REAL);
           CREATE TABLE ZWAPROFILEPUSHNAME (Z_PK INTEGER PRIMARY KEY, ZJID TEXT, ZPUSHNAME TEXT);`);
  const s = db.prepare("INSERT INTO ZWACHATSESSION VALUES (?, ?, ?, ?, ?, ?)");
  const m = db.prepare("INSERT INTO ZWAMESSAGE (ZCHATSESSION, ZISFROMME, ZMESSAGETYPE, ZTEXT, ZMESSAGEDATE) VALUES (?, 0, ?, ?, ?)");
  chats.forEach((c, i) => {
    s.run(i + 1, c.jid, c.name ?? null, c.type ?? 0, at(DEC), c.removed ?? 0);
    for (const t of c.texts) {
      const [text, iso, type] = typeof t === "string" ? [t, DEC] : t;
      m.run(i + 1, type ?? 0, text, at(iso));
    }
  });
  db.close();
  const lid = new Database(join(dir, "LID.sqlite"));
  lid.exec("CREATE TABLE ZWAZACCOUNT (Z_PK INTEGER PRIMARY KEY, ZIDENTIFIER TEXT, ZPHONENUMBER TEXT, ZDISPLAYNAME TEXT); INSERT INTO ZWAZACCOUNT (ZIDENTIFIER, ZPHONENUMBER) VALUES ('111@lid', '999555010101')");
  lid.close();
  const prefs = join(dir, "Library", "Preferences");
  mkdirSync(prefs, { recursive: true });
  writeFileSync(
    join(prefs, "group.net.whatsapp.WhatsApp.shared.plist"),
    `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>OwnJabberID</key><string>999000000@s.whatsapp.net</string></dict></plist>`,
  );
  return dir;
}

let folder: string;
const look = (words: string[], days = 90) => searchChats(words, days, { folder, now: () => NOW });
const names = async (words: string[], days?: number) => (await look(words, days)).people.map((p) => p.name);

beforeAll(() => {
  folder = makeFolder([
    { jid: "999555010101@s.whatsapp.net", name: "Ana", texts: ["Hi, a ski lesson please", ["SKI again", "2026-12-22T10:00:00.000Z"]] },
    { jid: "111@lid", texts: [["two Lessons", "2026-12-23T10:00:00.000Z"]] },
    { jid: "999555010102@s.whatsapp.net", name: "Private Pat", texts: ["SECRET I was asking, skip it, whisky"] },
    { jid: "999555010103@s.whatsapp.net", name: "Petr", texts: ["ЛЫЖНЫЙ Урок завтра"] },
    { jid: "999555010104@s.whatsapp.net", name: "Zuzana", texts: ["Chci LYŽAŘSKÝ kurz".normalize("NFC")] },
    { jid: "999555010105@s.whatsapp.net", name: "Li", texts: ["我想学滑雪课"] },
    { jid: "999555010106@s.whatsapp.net", name: "Old Otto", texts: [["ski lesson", "2026-08-01T10:00:00.000Z"]] },
    { jid: "999555010107@s.whatsapp.net", name: "Odd Olga", texts: ["100% o'clock a_b c\\d private   lesson"] },
    { jid: "999000000@s.whatsapp.net", name: "Me", texts: ["ski lesson ideas"] },
    { jid: "999555010108@s.whatsapp.net", name: "Removed Rita", removed: 1, texts: ["ski lesson"] },
    { jid: "120363000001@g.us", name: "Ski group", type: 1, texts: ["ski lesson"] },
    { jid: "222@lid", name: "No Number Nell", texts: ["ski lesson"] },
    { jid: "999555010109@s.whatsapp.net", name: "Notice Nora", texts: [["ski lesson", DEC, 10], [null, DEC]] },
  ]);
});

describe("searchChats", () => {
  test("names the chats with a word, newest hit first, a phone and @lid chat as one, and nothing else", async () => {
    const out = await look(["ski", "lesson*"]);
    expect(out).toEqual({
      people: [
        { phone: "999555010101", name: "Ana", nameKind: "saved", lastAt: "2026-12-23T10:00:00.000Z", hits: 3 },
        { phone: "999555010107", name: "Odd Olga", nameKind: "saved", lastAt: DEC, hits: 1 },
      ],
      dropped: 0,
      noNumber: 1,
    });
    expect(searchOut.parse(out)).toEqual(out);
    for (const gone of ["SECRET", "Private Pat", "Nell", "Rita", "group", "Me", "please"]) expect(JSON.stringify(out)).not.toContain(gone);
  });
  test("a word is found whole; a star finds words that start like it", async () => {
    expect(await names(["asking"])).toEqual(["Private Pat"]);
    expect(await names(["ask"])).toEqual([]);
    expect(await names(["ask*"])).toEqual(["Private Pat"]);
    expect(await names(["lesson"])).toEqual(["Ana", "Odd Olga"]);
  });
  test("other alphabets, in any case, composed or not, and scripts without spaces", async () => {
    expect(await names(["урок"])).toEqual(["Petr"]);
    expect(await names(["лыжн*"])).toEqual(["Petr"]);
    expect(await names(["лыж"])).toEqual([]);
    expect(await names(["lyžařský"])).toEqual(["Zuzana"]);
    expect(await names(["lyžařský".normalize("NFD")])).toEqual(["Zuzana"]);
    expect(await names(["滑雪"])).toEqual(["Li"]);
  });
  test("every text the word test accepts gets through to it, whatever its case or accents", async () => {
    const pairs = [
      ["сноуборд урок", "Хочу СНОУБОРД урок"], ["горные лыжи", "наши горные Лыжи"], ["санкт-петербург", "в Санкт-Петербург"], ["урок", "УРок"],
      ["lyžařský", "LYŽařský kurz"], ["tiếng", "ti\u00ea\u0301ng viet"], ["tiếng", "TI\u1ebeNG"], ["tiếng", "tie\u0302\u0301ng"], ["йога*", "Й\u043eгаx".normalize("NFD")], ["스키", "스키".normalize("NFD")],
    ] as const;
    const all = makeFolder(pairs.map(([, text], i) => ({ jid: `99955503${1000 + i}@s.whatsapp.net`, name: `P${i}`, texts: [text] })));
    for (const [i, [word, text]] of pairs.entries()) {
      expect(wordTest(word)(text), text).toBe(true);
      expect((await searchChats([word], 90, { folder: all, now: () => NOW })).people.map((p) => p.name), text).toContain(`P${i}`);
    }
  });
  test("only the days asked for", async () => {
    expect(await names(["ski"], 365)).toEqual(["Ana", "Old Otto"]);
    expect(await names(["ski"], 11)).toEqual(["Ana"]);
    expect(await names(["ski"], 1)).toEqual([]);
  });
  test("words are text, never SQL or a pattern", async () => {
    const before = readFileSync(join(folder, "ChatStorage.sqlite"));
    for (const w of ["abc') OR 1=1 --", "abc' OR '1'='1", "%abc%", "abc%", "a_c%xyz", "xyz\\", "xyz'", "abc'; DROP TABLE ZWAMESSAGE; --", "[a-z]+abc", "(abc|ski)", "abc.ski"]) {
      expect(searchWord.safeParse(w).success, w).toBe(true);
      expect(await names([w]), w).toEqual([]);
    }
    expect(await names(["o'clock"])).toEqual(["Odd Olga"]);
    expect(await names(["100% o'clock"])).toEqual(["Odd Olga"]);
    expect(await names(["o'clock a_b c\\d"])).toEqual(["Odd Olga"]);
    expect(await names(["o'clock aXb"])).toEqual([]);
    expect(await names(["private lesson"])).toEqual(["Odd Olga"]);
    expect(readFileSync(join(folder, "ChatStorage.sqlite")).equals(before)).toBe(true);
  });
  test("at most SEARCH_MAX chats, the rest counted", async () => {
    const many = makeFolder(Array.from({ length: SEARCH_MAX + 3 }, (_, i) => ({ jid: `9995550${10000 + i}@s.whatsapp.net`, texts: ["ski"] })));
    const out = await searchChats(["ski"], 90, { folder: many, now: () => NOW });
    expect([out.people.length, out.dropped]).toEqual([SEARCH_MAX, 3]);
  });
  test("no WhatsApp here is an error, and a broken database says nothing of the words", async () => {
    await expect(searchChats(["ski"], 90, { folder: join(folder, "none") })).rejects.toThrow("isn't on this Mac");
    const bad = mkdtempSync(join(tmpdir(), "wa-bad-"));
    writeFileSync(join(bad, "ChatStorage.sqlite"), "not a database, but long enough to be read as one".repeat(40));
    await expect(searchChats(["verysecret"], 90, { folder: bad })).rejects.toThrow(/^WhatsApp's database/);
  });
});

describe("the words", () => {
  const ok = (w: string) => searchWord.safeParse(w).success;
  test("too short, only signs, a star inside or a control character are refused", () => {
    for (const w of ["", "a", "ok", "%%%", "***", "___", "12345", "o*", "le*son", "les\nson", "ski\u0000", "x".repeat(41), "滑", "이".normalize("NFD"), "ế*".normalize("NFD")]) expect(ok(w), JSON.stringify(w)).toBe(false);
    for (const w of ["ski", "ski*", "лыж*", "滑雪", "스키", "private lesson"]) expect(ok(w), w).toBe(true);
    const input = hostContract.searchChats.input;
    expect(input.safeParse({ words: ["ski"], days: 90 }).success).toBe(true);
    for (const bad of [{ words: [], days: 90 }, { words: ["ski"], days: 0 }, { words: ["ski"], days: 366 }, { words: ["ski"], days: 1.5 }, { words: Array(31).fill("ski"), days: 1 }, { words: ["ab"], days: 1 }]) expect(input.safeParse(bad).success).toBe(false);
  });
  test("patterns escape what GLOB reads as a sign, and tests what a regex does", () => {
    expect(globPattern("a?[1]*")).toBe("*[aA][?][[]1]*");
    expect(globPattern("ур к")).toBe("*[уУ][рР]*[кК]*");
    expect(wordTest("a.c")("abc")).toBe(false);
    expect(wordTest("c++ lesson")("a C++  LESSON.")).toBe(true);
  });
});

test("the Macs' answers are one list: a number once, its most hits, its newest time and best name", () => {
  const row = (phone: string, name: string | null, nameKind: "saved" | "push" | "number", lastAt: string, hits: number) => ({ phone, name, nameKind, lastAt, hits });
  expect(
    mergeSearch([
      { mac: "Air", error: null, read: { people: [row("999555010101", "Ana", "saved", DEC, 5)], dropped: 2, noNumber: 0 } },
      { mac: "Pro", error: null, read: { people: [row("999555010102", null, "number", "2026-12-21T10:00:00.000Z", 1), row("999555010101", "A", "push", "2026-12-22T10:00:00.000Z", 4)], dropped: 0, noNumber: 0 } },
      { mac: "Mini", error: "asleep", read: null },
    ]),
  ).toEqual({ people: [row("999555010101", "Ana", "saved", "2026-12-22T10:00:00.000Z", 5), row("999555010102", null, "number", "2026-12-21T10:00:00.000Z", 1)], dropped: 2 });
});
