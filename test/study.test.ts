// The one-time study's pure part: the kind of each chat, the batches the model gets, the prompts, the
// check of an answer for names and numbers, the summary, and how its rules land in learned.md.
import { describe, expect, test } from "vitest";
import { formatLearned, formatTeaching, LEARNED_TEMPLATE, parseLearned, parseTeaching, replaceStudyRules, TEACHING_TEMPLATE } from "../src/auto/learned";
import {
  buildStudyPrompt,
  buildTeachingStudyPrompt,
  checkStudyAnswer,
  KIND_SECTION,
  kindOf,
  parseQaAnswer,
  parseStyleAnswer,
  STUDY_CAP,
  studyBatches,
  studySummary,
  studyTeachingEdits,
  type StudyBatch,
} from "../src/auto/study";
import type { StudyRead } from "../src/chat";
import { pb } from "./helpers/rules";

type Chat = StudyRead["chats"][number];
let n = 0;
const person = (over: Partial<Chat> = {}): Chat => ({
  kind: "person",
  phone: `999555${String(n++).padStart(4, "0")}`,
  jid: `999555${String(n).padStart(4, "0")}@s.whatsapp.net`,
  title: null,
  names: ["Someone"],
  mine: 10,
  theirs: 5,
  firstAt: "2026-11-01T10:00:00.000Z",
  lastAt: "2026-12-01T10:00:00.000Z",
  samples: [{ before: "Any time Monday?", mine: "Monday at 10 works." }],
  ...over,
});
const group = (over: Partial<Chat> = {}): Chat => person({ kind: "group", phone: null, jid: `120363${String(n++).padStart(6, "0")}@g.us`, title: "Snowpeak crew", names: ["Eve Stone"], ...over });
const studyOf = (chats: Chat[]): StudyRead => ({ chats, from: chats.length === 0 ? null : "2025-03-02T09:00:00.000Z", to: chats.length === 0 ? null : "2026-12-28T10:00:00.000Z", skipped: 4, total: chats.length });

const booking = (id: string, whatsapp: string, o: { created?: string; sample?: boolean; sport?: string; groups?: string } = {}) =>
  pb(
    id,
    `---\nformat: 2\nclient: "Anna Smith"\nwhatsapp: "${whatsapp}"\nsport: "${o.sport ?? "ski"}"\nguests: [{"id":"g1","name":"Anna Smith","whatsapp":"${whatsapp}","level":null},{"id":"g2","name":"Ben Jones","whatsapp":"+9995550200","level":null}]\nslots: []\n${o.groups ?? ""}sample: ${o.sample ?? false}\ncreated: "${o.created ?? "2026-12-01T08:00:00Z"}"\n---\n\n## Notes\n`,
  );

describe("kindOf", () => {
  test("a guest's number on one booking: a new client, with the booking's sport", () => {
    const chat = person({ phone: "9995550100" });
    expect(kindOf(chat, [booking("anna-2026-12", "+9995550100", { sport: "snowboard" })])).toEqual({ kind: "client-new", sport: "snowboard" });
    // A guest who is not the lead counts too.
    expect(kindOf(person({ phone: "9995550200" }), [booking("anna-2026-12", "+9995550100")]).kind).toBe("client-new");
  });

  test("on two bookings, or talking 120 days before the first: a returning client", () => {
    const chat = person({ phone: "9995550100" });
    expect(kindOf(chat, [booking("anna-2026-01", "+9995550100", { created: "2026-01-05T08:00:00Z" }), booking("anna-2026-12", "+9995550100")]).kind).toBe("client-returning");
    expect(kindOf(person({ phone: "9995550100", firstAt: "2026-08-02T08:00:00.000Z" }), [booking("anna-2026-12", "+9995550100")]).kind).toBe("client-returning");
    expect(kindOf(person({ phone: "9995550100", firstAt: "2026-08-04T08:00:00.000Z" }), [booking("anna-2026-12", "+9995550100")]).kind).toBe("client-new");
  });

  test("a sample booking makes no client", () => {
    expect(kindOf(person({ phone: "9995550100", theirs: 1, mine: 5 }), [booking("anna-2026-12", "+9995550100", { sample: true })])).toEqual({ kind: "stranger", sport: null });
  });

  test("a long history both ways: someone you know", () => {
    const known = { theirs: 15, mine: 25, firstAt: "2026-01-01T00:00:00.000Z", lastAt: "2026-03-02T00:00:00.000Z" };
    expect(kindOf(person(known), [])).toEqual({ kind: "known", sport: null });
    expect(kindOf(person({ ...known, theirs: 14, mine: 26 }), []).kind).toBe("stranger");
    expect(kindOf(person({ ...known, mine: 24 }), []).kind).toBe("stranger");
    expect(kindOf(person({ ...known, lastAt: "2026-03-01T00:00:00.000Z" }), []).kind).toBe("stranger");
  });

  test("anyone else: a new contact or stranger; every group: a group", () => {
    expect(kindOf(person({ mine: 5, theirs: 2 }), [])).toEqual({ kind: "stranger", sport: null });
    const g = group();
    expect(kindOf(g, [])).toEqual({ kind: "group", sport: null });
    expect(kindOf(g, [booking("anna-2026-12", "+9995550100", { sport: "snowboard", groups: `groups: [{"id":"c1","jid":"${g.jid}","name":"Old"}]\n` })])).toEqual({ kind: "group", sport: "snowboard" });
  });

  test("each kind has its learned.md section", () => {
    expect(KIND_SECTION).toEqual({ "client-new": "Clients: new", "client-returning": "Clients: returning", known: "People I know", stranger: "New contacts and strangers", group: "Groups" });
  });
});

describe("studyBatches", () => {
  test("a kind with one chat gives no batch", () => {
    const batches = studyBatches(studyOf([group(), group(), person({ mine: 5, theirs: 1 })]), []);
    expect(batches.map((b) => [b.kind, b.chats.length])).toEqual([["group", 2]]);
  });

  test("batch capped at 20000", () => {
    const long = Array.from({ length: 20 }, (_, i) => ({ before: `${"q".repeat(290)} ${i}`, mine: `${"a".repeat(290)} ${i}` }));
    const chats = Array.from({ length: 5 }, () => group({ samples: long }));
    const [batch] = studyBatches(studyOf(chats), []);
    expect(STUDY_CAP).toBe(20_000);
    expect(batch.text.length).toBeLessThanOrEqual(STUDY_CAP);
    expect(batch.text.length).toBeGreaterThan(STUDY_CAP - 700);
    // Only the chats that made it in count as its conversations.
    expect(batch.chats).toEqual(chats.slice(0, batch.chats.length).map((c) => c.jid));
    expect(batch.chats.length).toBeLessThan(5);
  });

  test("the text pairs each message before with yours, as Them and You", () => {
    const [batch] = studyBatches(studyOf([group({ samples: [{ before: "Who is in?", mine: "Me!" }, { before: null, mine: "Hi all" }] }), group()]), []);
    expect(batch.text).toContain("Chat 1:\n  Them: Who is in?\n  You: Me!\n  You: Hi all");
  });

  test("names: people's names, title words only when a person has them; numbers: the chats' and the samples' digits", () => {
    const anna = group({ title: "Anna Ski Lesson", names: ["Eve Stone"], samples: [{ before: "Call 0123456", mine: "Ok 4567" }] });
    const b = studyBatches(studyOf([anna, group(), person({ names: ["Anna Smith"], mine: 5, theirs: 1 })]), [booking("x-2026-12", "+9995550999")])[0];
    expect(b.names.map((x) => x.toLowerCase())).toEqual(expect.arrayContaining(["eve stone", "anna"]));
    expect(b.names.join(" ")).not.toMatch(/ski|lesson/i);
    expect(b.numbers).toEqual(expect.arrayContaining(["0123456", "4567"]));
    const client = person({ phone: "9995550999", names: ["Anna Smith"] });
    const clients = studyBatches(studyOf([client, person({ phone: "9995550200" })]), [booking("x-2026-12", "+9995550999")]);
    expect(clients[0].kind).toBe("client-new");
    expect(clients[0].numbers).toEqual(expect.arrayContaining(["9995550999", "9995550200"]));
  });
});

describe("the answer", () => {
  const who = { name: "Sam", place: "Snowpeak", timeZone: "Asia/Dubai" };
  const batch = (over: Partial<StudyBatch> = {}): StudyBatch => ({ kind: "group", text: "Chat 1:\n  You: Hi", names: ["Anna Smith"], numbers: ["9995550100", "450"], chats: ["a", "b"], ...over });
  const allowed = ["Sam", "Snowpeak"];

  test("an answer naming a chat's person is rejected", () => {
    expect(checkStudyAnswer(["Greets anna by her first name."], batch(), allowed)).toBe(false);
    expect(checkStudyAnswer(["Greets people by their first name.", "Short replies."], batch(), allowed)).toBe(true);
  });

  test("an answer holding a number from the samples is rejected", () => {
    expect(checkStudyAnswer(["Quotes 450 for a lesson."], batch(), allowed)).toBe(false);
    expect(checkStudyAnswer(["Writes the number 5550100 in full."], batch(), allowed)).toBe(false);
  });

  test("the place passes", () => {
    expect(checkStudyAnswer(["Says see you in Snowpeak."], batch({ names: ["Snowpeak Rentals"] }), allowed)).toBe(true);
  });

  test("the prompts ask for style only, or for Q and A from client chats, as JSON", () => {
    const style = buildStudyPrompt("group", batch(), who);
    expect(style).toContain("Sam's own WhatsApp messages in groups");
    expect(style).toContain('{"style": [');
    expect(style).toMatch(/at most 8/);
    expect(style).toContain("greeting, length, warmth, jokes, punctuation, language switching, openings and closings, how prices and dates are answered");
    expect(style).toContain("<chats>\nChat 1:\n  You: Hi\n</chats>");
    const qa = buildTeachingStudyPrompt(batch({ kind: "client-new" }), who);
    expect(qa).toContain('{"qa": [');
    expect(qa).toMatch(/at most 15/);
    expect(qa).toContain("What a first lesson is like; Ski or snowboard for a beginner");
    expect(style + qa).not.toMatch(/\u2014/);
  });

  test("answers are read, cut to their limits, one line each", () => {
    expect(parseStyleAnswer(JSON.stringify({ style: ["One.", "", 3, ...Array.from({ length: 10 }, (_, i) => `Rule\n${i}.`)] }))).toEqual(["One.", ...Array.from({ length: 7 }, (_, i) => `Rule ${i}.`)]);
    expect(() => parseStyleAnswer("no json")).toThrow();
    const qa = Array.from({ length: 20 }, (_, i) => ({ heading: "Kids", q: `Q${i}?`, a: `A${i}.` }));
    expect(parseQaAnswer(JSON.stringify({ qa: [{ heading: "Kids" }, ...qa] }))).toHaveLength(15);
  });

  test("summary words", () => {
    expect(studySummary(studyOf(Array.from({ length: 143 }, () => person())))).toBe("Read 143 chats from 2025-03-02 to 2026-12-28; skipped 4.");
    expect(studySummary(studyOf([person()]))).toBe("Read 1 chat from 2025-03-02 to 2026-12-28; skipped 4.");
    expect(studySummary(studyOf([]))).toBe("Read 0 chats; skipped 4.");
  });
});

describe("into the files", () => {
  const stamp = { date: "2026-12-28", file: "ai/learned.md" };

  test("study rules go under their section as followed, with ids s1, s2", () => {
    const out = replaceStudyRules(parseLearned(LEARNED_TEMPLATE), "Groups", ["Short replies.", "Uses emoji."], ["cAAA", "cBBB"], stamp);
    const md = formatLearned(out.doc);
    expect(md).toContain("## Groups\n\n<!-- How you write in group chats. -->\n\n- Short replies. <!-- id: s1; seen: cAAA,cBBB -->\n- Uses emoji. <!-- id: s2; seen: cAAA,cBBB -->\n");
    expect(out.changes.map((c) => [c.before, c.after])).toEqual([
      ["", "- Short replies. <!-- id: s1; seen: cAAA,cBBB -->"],
      ["", "- Uses emoji. <!-- id: s2; seen: cAAA,cBBB -->"],
    ]);
  });

  test("a second study replaces its own rules in that section only, never an id twice", () => {
    const md = "## Groups\n- Mine.\n- Old. <!-- id: s1; seen: cAAA,cBBB -->\n- Learned. <!-- id: r1; seen: cAAA,cBBB -->\n- Merged. <!-- id: s2+r2; seen: cAAA,cBBB -->\n\n## People I know\n- Friends. <!-- id: s3; seen: cCCC,cDDD -->\n";
    const out = replaceStudyRules(parseLearned(md), "Groups", ["New."], ["cEEE", "cFFF"], stamp);
    expect(formatLearned(out.doc)).toBe("## Groups\n- Mine.\n- Learned. <!-- id: r1; seen: cAAA,cBBB -->\n- Merged. <!-- id: s2+r2; seen: cAAA,cBBB -->\n- New. <!-- id: s4; seen: cEEE,cFFF -->\n\n## People I know\n- Friends. <!-- id: s3; seen: cCCC,cDDD -->\n");
    expect(out.changes.map((c) => [c.before, c.after])).toEqual([
      ["- Old. <!-- id: s1; seen: cAAA,cBBB -->", ""],
      ["", "- New. <!-- id: s4; seen: cEEE,cFFF -->"],
    ]);
  });

  test("teaching: the same question is not added twice", () => {
    const doc = parseTeaching(`${TEACHING_TEMPLATE}\n## Kids\n- **Q:** From what age? **A:** From five. <!-- id: t1 -->\n`);
    const edits = studyTeachingEdits(doc, [
      { heading: "Kids", q: "From  what AGE?", a: "Four." },
      { heading: "What to bring", q: "Gloves?", a: "Yes, warm ones." },
      { heading: "Weather", q: "gloves?", a: "Twice." },
    ]);
    expect(edits).toEqual([{ action: "add", heading: "What to bring", q: "Gloves?", a: "Yes, warm ones." }]);
    expect(formatTeaching(doc)).toContain("From what age?");
  });
});
