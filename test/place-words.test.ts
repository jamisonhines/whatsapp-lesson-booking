// Name, place and time zone come from settings.md: nothing in the words a user
// or the AI sees names one instructor, one resort or one time zone.
import { describe, expect, test } from "vitest";
import { dispatchBrief, readLog, turnsFrom, USER_MARK, appendThread } from "../src/dispatch";
import { buildPrompt, chatForPrompt, messageLine } from "../src/draft";
import { todayIn } from "../src/format";
import { isRotationHour, rotationDue } from "../src/rotate";
import { defaultGroupName, timeIn } from "../src/send-words";
import { settingsNotes, type PlaceSettings } from "../src/settings";
import { priceTable } from "../src/price";
import type { ChatTab } from "../src/chats";
import { pb, TEST_RULES } from "./helpers/rules";

const ANN: PlaceSettings = { name: "Ann", place: "Zermatt", timeZone: "Europe/Zurich" };
const NOBODY: PlaceSettings = { name: null, place: null, timeZone: "Europe/Zurich" };
const ROOM = "/home/ann/lessons";
const HE = /\b(he|his|him|himself)\b/i;

const ben = pb(
  "ben-jones-2027-01",
  `---\nformat: 2\nclient: "Ben Jones"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"Ben Jones","whatsapp":null,"level":null}]\nslots: []\n---\n`,
);
const LEAD: ChatTab = { key: "g1", kind: "person", name: "Ben Jones", phone: "999555000001", jid: null };

describe("the Agent brief", () => {
  const brief = dispatchBrief(ben, "2026-12-20", ANN, ROOM, priceTable(TEST_RULES));
  test("names the instructor and the place from settings.md, with no he or his", () => {
    expect(brief).toContain("Ann's assistant");
    expect(brief).toContain("in Zermatt");
    expect(brief).not.toMatch(HE);
  });
  test("without a name or place it says the instructor and the resort", () => {
    const plain = dispatchBrief(ben, "2026-12-20", NOBODY, ROOM, priceTable(TEST_RULES));
    expect(plain).toContain("the instructor's assistant");
    expect(plain).toContain("the resort");
    expect(plain).not.toMatch(HE);
  });
  test("today is in your time, and the room files are under the lessons folder", () => {
    expect(brief).toContain("Today is 2026-12-20 (your time).");
    expect(brief).toContain(`read ${ROOM}/CONTEXT.md first`);
    expect(brief).toContain(`${ROOM}/days-off.md`);
  });
  test("the no-markdown rule is about the Agent's replies and drafts, beside a markdown price table", () => {
    expect(brief).toContain("Your replies and drafts: plain text, no markdown (no ** or #); use - for a list.");
    expect(brief).not.toContain("Write plain text: no markdown");
  });
});

describe("the user's mark in a new Agent thread", () => {
  test("is Your message:, and an old log's named mark still drops the brief", () => {
    expect(USER_MARK).toBe("Your message:");
    const ev = (seq: number, text: string) => ({ seq, createdAt: 1797760000000 + seq, type: "client/turn/requested", data: { input: [{ type: "text", text }] } });
    const turns = turnsFrom([ev(1, `BRIEF\n\n${USER_MARK}\nWhat did she ask?`), ev(2, "BRIEF\n\nAnna's message:\nAnd the old one?")]);
    expect(turns.map((t) => t.text)).toEqual(["What did she ask?", "And the old one?"]);
  });
});

describe("today and the night hour in the instructor's time zone", () => {
  test("todayIn gives the date in that zone", () => {
    expect(todayIn("Pacific/Auckland", new Date("2026-12-25T12:00:00Z"))).toBe("2026-12-26");
    expect(todayIn("America/Denver", new Date("2026-12-25T03:00:00Z"))).toBe("2026-12-24");
  });
  test("isRotationHour is 03:00 to 03:59 local", () => {
    expect(isRotationHour(new Date("2026-12-20T10:30:00Z"), "America/Denver")).toBe(true); // 03:30 in Denver (UTC-7)
    expect(isRotationHour(new Date("2026-12-20T09:59:00Z"), "America/Denver")).toBe(false); // 02:59
    expect(isRotationHour(new Date("2026-12-20T11:00:00Z"), "America/Denver")).toBe(false); // 04:00
  });
  test("rotationDue gives that zone's date, once", () => {
    const at = new Date("2026-12-20T14:30:00Z"); // 03:30 on 2026-12-21 in Auckland (UTC+13)
    expect(rotationDue(at, null, "Pacific/Auckland")).toBe("2026-12-21");
    expect(rotationDue(at, "2026-12-21", "Pacific/Auckland")).toBeNull();
  });
  test("the Agent log dates each turn by the instructor's day", () => {
    const md = appendThread("", "thr_a", [{ who: "you", at: "2026-12-20T14:30:00.000Z", text: "Hi" }], "Pacific/Auckland");
    expect(md).toContain("## 2026-12-21 (thr_a)");
    expect(readLog(md).past).toEqual([{ who: "you", at: "2026-12-21", text: "Hi" }]);
  });
});

describe("the draft prompt", () => {
  const mine = { id: 1, fromMe: true, at: "2026-12-18T09:14:00.000Z", kind: "text" as const, text: "See you at 10" };
  test("a message from the instructor reads with their name, in their time", () => {
    expect(messageLine(mine, ANN)).toBe("[2026-12-18 10:14] Ann: See you at 10");
    expect(chatForPrompt([mine], ANN)).toContain("] Ann: ");
  });
  test("without a name, the instructor's lines read Instructor", () => {
    expect(messageLine(mine, NOBODY)).toContain("] Instructor: ");
  });
  const prompt = (who = ANN, instructorNotes = "") =>
    buildPrompt({ booking: ben, today: "2026-12-18", rules: TEST_RULES, who, instructorNotes, chats: [{ tab: LEAD, messages: [mine] }], target: LEAD });
  test("names the instructor and place from settings.md, with no he or his", () => {
    const p = prompt();
    expect(p).toContain("for Ann, a private ski and snowboard instructor in Zermatt");
    expect(p).toContain("] Ann: See you at 10");
    expect(p).not.toMatch(HE);
    const plain = prompt(NOBODY);
    expect(plain).toContain("the instructor");
    expect(plain).not.toMatch(HE);
  });
  test("a tagged message from the instructor reads with their name", () => {
    const p = buildPrompt({ booking: ben, today: "2026-12-18", rules: TEST_RULES, who: ANN, chats: [{ tab: LEAD, messages: [] }], target: LEAD, replyTo: { from_me: true, at: mine.at, kind: "text", text: "hi" } });
    expect(p).toContain("<reply_to>\n[2026-12-18 10:14] Ann: hi\n</reply_to>");
  });
  test("the instructor's own notes from settings.md go in under their heading", () => {
    const p = prompt(ANN, "Lift pass and rental not included. Cash accepted.");
    expect(p).toContain("The instructor's own notes (from settings.md):\nLift pass and rental not included. Cash accepted.");
    expect(p).toContain("Facts about what the price includes come only from the price list below or the instructor's own notes.");
  });
  test("with no notes there is no notes heading", () => {
    const p = prompt(ANN, "");
    expect(p).not.toContain("The instructor's own notes");
    expect(p).toContain("Facts about what the price includes come only from the price list below.");
  });
});

describe("settingsNotes: settings.md's body", () => {
  test("is the markdown after the frontmatter, trimmed", () => {
    expect(settingsNotes("---\nname: Ann\n---\n\nCash only.\n\nNo rental.\n")).toBe("Cash only.\n\nNo rental.");
    expect(settingsNotes("---\r\nname: Ann\r\n---\r\nCash only.\r\n")).toBe("Cash only.");
  });
  test("is empty with no body, no file or no frontmatter", () => {
    expect(settingsNotes("---\nname: Ann\n---\n")).toBe("");
    expect(settingsNotes("---\nname: Ann\n---")).toBe("");
    expect(settingsNotes("")).toBe("");
    expect(settingsNotes("just words")).toBe("");
  });
});

describe("words the page shows", () => {
  test("timeIn is hh:mm in the given zone", () => {
    expect(timeIn("2026-12-20T10:02:01.000Z", "Europe/Zurich")).toBe("11:02");
    expect(timeIn("2026-12-20T10:02:01.000Z", "America/Denver")).toBe("03:02");
  });
  test("the default group name uses the place from settings.md", () => {
    expect(defaultGroupName("Anna Smith", "Zermatt")).toBe("Anna, Zermatt lessons");
    expect(defaultGroupName("  ", "Zermatt")).toBe("Zermatt lessons");
    expect(defaultGroupName("Anna Smith", null)).toBe("Anna, lessons");
    expect(defaultGroupName("  ", null)).toBe("Lessons");
  });
});
