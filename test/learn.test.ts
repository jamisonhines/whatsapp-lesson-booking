import { describe, expect, test } from "vitest";
import type { ArchiveEntry } from "../src/auto/archive";
import {
  buildCompactPrompt,
  buildLearnPrompt,
  editLeaks,
  MAX_PAIRS,
  parseCompacted,
  parseLearnAnswer,
  pickEntries,
  qaText,
  QA_CHARS,
  RESOLVE_AFTER_HOURS,
  resultLine,
  toEvidence,
  toPair,
  updateFile,
  type LearnPair,
} from "../src/auto/learn";
import { SEEN_ONCE } from "../src/auto/learned";
import { isoWeek } from "../src/auto/state";
import type { ChatMessage } from "../src/chat";

const NOW = Date.parse("2027-01-10T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
let n = 0;
const entry = (over: Partial<ArchiveEntry> = {}): ArchiveEntry => ({
  id: `e${"a".repeat(18)}${"abcdefghijklmnopqrstuvwxyz"[Math.floor(n / 26) % 26]}${"abcdefghijklmnopqrstuvwxyz"[n++ % 26]}`,
  bookingId: "anna-2027-01",
  chat: "g1",
  chatJid: null,
  conv: "c00000001",
  at: hoursAgo(20),
  source: "auto",
  text: "Hi Anna! How about 10:00 on Monday?",
  kind: "new client, ski, private chat",
  runId: null,
  files: null,
  outcome: { kind: "sent", text: "Hi Anna! How about 10:00 on Monday?", at: hoursAgo(19), via: "page" },
  learnedAt: null,
  ...over,
});
const who = { name: "Sam", place: "Snowpeak", timeZone: "UTC" };

describe("learn: pure parts", () => {
  test("resultLine says what was learned, in three wordings", () => {
    expect(resultLine({ learned: 2, drafts: 9, unchanged: 6 })).toBe("Learned 2 rules from 9 drafts; 6 sent unchanged");
    expect(resultLine({ learned: 0, drafts: 9, unchanged: 6 })).toBe("Nothing new from 9 drafts; 6 sent unchanged");
    expect(resultLine({ learned: 0, drafts: 0, unchanged: 0 })).toBe("No drafts to learn from");
    expect(resultLine({ learned: 1, drafts: 1, unchanged: 0 })).toBe("Learned 1 rule from 1 draft; 0 sent unchanged");
  });

  test("isoWeek", () => {
    expect(isoWeek("2026-12-31")).toBe("2026-W53");
    expect(isoWeek("2027-01-03")).toBe("2026-W53");
    expect(isoWeek("2027-01-04")).toBe("2027-W01");
    expect(isoWeek("2026-01-01")).toBe("2026-W01");
  });

  test("parseLearnAnswer refuses prose", () => {
    expect(() => parseLearnAnswer("I think the instructor likes short replies.")).toThrow();
    expect(parseLearnAnswer('```json\n{"rules":[],"teaching":[]}\n```')).toEqual({ rules: [], teaching: [] });
  });

  test("parseLearnAnswer drops edits it can't apply, never throws on them", () => {
    const out = parseLearnAnswer(
      JSON.stringify({
        rules: [
          { action: "add", section: "Groups", text: "Keep it short.", evidence: ["p1", "p2"] },
          { action: "add", section: "Groups", text: "No evidence." },
          { action: "add", section: "Groups", text: "Evidence not a list.", evidence: "p1" },
          { action: "add", section: 3, text: "Section not words.", evidence: ["p1"] },
          { action: "add", section: "Groups", text: ["not", "words"], evidence: ["p1"] },
          { action: "rewrite", id: "r1", evidence: ["p1"] },
          { action: "strengthen", id: "r2", evidence: ["p3", 4] },
          { action: "retire", evidence: ["p3"] },
          "nonsense",
        ],
        teaching: [
          { action: "add", heading: "Kids", q: "From what age?", a: "Five." },
          { action: "add", heading: null, q: "Q", a: "A" },
          { action: "refine", id: "t1", a: "Warm layers." },
          { action: "refine", id: "t1" },
          { action: "delete", id: "t2" },
        ],
      }),
    );
    expect(out.rules).toEqual([
      { action: "add", section: "Groups", text: "Keep it short.", evidence: ["p1", "p2"] },
      { action: "strengthen", id: "r2", evidence: ["p3"] },
    ]);
    expect(out.teaching).toEqual([
      { action: "add", heading: "Kids", q: "From what age?", a: "Five." },
      { action: "refine", id: "t1", a: "Warm layers." },
    ]);
    expect(parseLearnAnswer('{"rules":"none"}')).toEqual({ rules: [], teaching: [] });
  });

  test("pickEntries: resolved, not learned, not yours, older than 12 hours, oldest first, at most 40", () => {
    const old = entry({ at: hoursAgo(30) });
    const older = entry({ at: hoursAgo(40) });
    const young = entry({ at: hoursAgo(RESOLVE_AFTER_HOURS - 1) });
    const open = entry({ outcome: null });
    const learned = entry({ learnedAt: hoursAgo(1) });
    const yours = entry({ source: "you" });
    const ai = entry({ source: "ai", at: hoursAgo(25) });
    expect(pickEntries([old, older, young, open, learned, yours, ai], NOW).map((e) => e.id)).toEqual([older.id, old.id, ai.id]);
    const many = Array.from({ length: MAX_PAIRS + 5 }, (_, i) => entry({ at: hoursAgo(100 - i) }));
    expect(pickEntries(many, NOW)).toEqual(many.slice(0, MAX_PAIRS));
  });

  test("toPair classifies and diffs", () => {
    const e = entry({ outcome: { kind: "sent", text: "Hi Anna! How about 10:00 on Monday? Bring gloves.", at: hoursAgo(19), via: "chat" } });
    expect(toPair(e, "p1")).toEqual({
      id: "p1",
      entry: e.id,
      conv: "c00000001",
      kind: "new client, ski, private chat",
      source: "auto",
      draft: e.text,
      sent: "Hi Anna! How about 10:00 on Monday? Bring gloves.",
      class: "edited",
      diff: "+Bring gloves.",
    });
    expect(toPair(entry({ outcome: { kind: "not-used", at: hoursAgo(1), why: "cleared" } }), "p2")).toMatchObject({ sent: null, class: "not-used", diff: "" });
  });

  const pairs: LearnPair[] = [
    { id: "p1", entry: "eaaa", conv: "c1", kind: "new client, ski, private chat", source: "auto", draft: "Hello there.", sent: "Hi!", class: "replaced", diff: "-Hello there.\n+Hi!" },
    { id: "p2", entry: "ebbb", conv: "c2", kind: "returning client, snowboard, group", source: "auto", draft: "See you.", sent: "See you.", class: "unchanged", diff: "" },
    { id: "p3", entry: "eccc", conv: "c2", kind: "new client, ski, private chat", source: "ai", draft: "Not sent.", sent: null, class: "not-used", diff: "" },
  ];

  test("buildLearnPrompt: pairs by id, the files, strengthen by id, JSON only", () => {
    const prompt = buildLearnPrompt({ pairs, qa: "[2027-01-10 10:00] Client: Do I need a helmet?\n[2027-01-10 10:05] Sam: Yes, always.", learned: "## Groups\n- Short. <!-- id: r1; seen: c1 -->", teaching: "# Teaching", who });
    expect(prompt).toContain("p1 (conversation 1, new client, ski, private chat): replaced");
    expect(prompt).toContain("p2 (conversation 2, returning client, snowboard, group): sent unchanged");
    expect(prompt).toContain("p3 (conversation 2, new client, ski, private chat): not used");
    expect(prompt).toContain("    -Hello there.\n    +Hi!");
    expect(prompt).toContain("- Short. <!-- id: r1; seen: c1 -->");
    expect(prompt).toContain("Do I need a helmet?");
    expect(prompt).toMatch(/strengthen it by its id/i);
    expect(prompt).toMatch(/never add a repeat/i);
    expect(prompt).toMatch(/no names of people, no numbers/i);
    expect(prompt).toContain('"rules"');
    expect(prompt).toContain('"teaching"');
    expect(prompt).toContain("Clients: new");
    expect(prompt).toContain("What to bring");
    // Not the conversation ids: the model needs only which pairs share one.
    expect(prompt).not.toMatch(/\bc2\b/);
    expect(prompt).not.toMatch(/\u2014/);
  });

  test("toEvidence maps pair ids to entries; not-used pairs and unknown ids count for nothing", () => {
    const out = toEvidence({ rules: [{ action: "add", section: "Groups", text: "Short.", evidence: ["p1", "p3", "p9"] }], teaching: [] }, pairs);
    expect(out.rules).toEqual([{ action: "add", section: "Groups", text: "Short.", evidence: ["eaaa"] }]);
    expect([...out.convOf]).toEqual([
      ["eaaa", "c1"],
      ["ebbb", "c2"],
    ]);
  });

  test("editLeaks: booking names as words, chat titles as whole phrases, the instructor's name and place pass", () => {
    const guard = { names: ["Anna Smith", "Bo"], phrases: ["Anna Ski Lesson", "Monday Ski Gang", "Snowpeak", "Go"], numbers: ["+999 555 0101"], allowed: ["Sam", "Snowpeak"] };
    const rule = (text: string) => ({ action: "add" as const, section: "Groups", text, evidence: [] });
    expect(editLeaks(rule("Greet Anna warmly."), guard)).toBe(true);
    // A chat title bans itself as a whole, never its words one by one.
    expect(editLeaks(rule("Say what a ski lesson covers on a Monday."), guard)).toBe(false);
    expect(editLeaks(rule("Welcome them to the monday ski gang!"), guard)).toBe(true);
    expect(editLeaks(rule("Sign off as Sam from Snowpeak."), guard)).toBe(false);
    expect(editLeaks(rule("Say go when ready."), guard)).toBe(false);
    expect(editLeaks(rule("Share 555 0101 with them."), guard)).toBe(true);
    expect(editLeaks({ action: "add", heading: "Kids", q: "From what age?", a: "Ask Smith." }, guard)).toBe(true);
    expect(editLeaks({ action: "refine", id: "t1", a: "Tell the Monday  Ski gang first." }, guard)).toBe(true);
    expect(editLeaks({ action: "strengthen", id: "r1", evidence: ["p1"] }, guard)).toBe(false);
  });

  const msg = (fromMe: boolean, text: string, h: number, author?: string): ChatMessage => ({ id: n++, fromMe, at: hoursAgo(h), kind: "text", text, ...(author === undefined ? {} : { author }) });

  test("qaText: only chats where the instructor wrote own words in the last 24 hours; drafts and the invite template left out", () => {
    const own = [msg(false, "Do I need a helmet?", 3), msg(true, "Yes, always. We have some to lend.", 2.5)];
    const draftOnly = [msg(false, "Any time Monday?", 3), msg(true, "Hi Anna! How about 10:00 on Monday?", 2)];
    const template = [msg(false, "Thanks", 3), msg(true, "I just sent a calendar invite.", 2)];
    const stale = [msg(false, "Do kids need poles?", 30), msg(true, "No poles at first.", 29)];
    const out = qaText([own, draftOnly, template, stale], ["Hi Anna! How about 10:00 on Monday?", "I just sent a calendar invite."], who, NOW - 24 * 3_600_000);
    expect(out).toContain("Client: Do I need a helmet?");
    expect(out).toContain("Sam: Yes, always. We have some to lend.");
    expect(out).not.toContain("Any time Monday?");
    expect(out).not.toContain("calendar invite");
    expect(out).not.toContain("poles");
    // A sent draft inside a chat that has own words is marked, not shown.
    const mixed = qaText([[...own, msg(true, "Hi Anna! How about 10:00 on Monday?", 2)]], ["Hi Anna! How about 10:00 on Monday?"], who, NOW - 24 * 3_600_000);
    expect(mixed).toContain("(a sent draft, left out)");
    expect(mixed).not.toContain("How about 10:00");
  });

  test("qaText stays under QA_CHARS, keeping the newest lines", () => {
    const long = Array.from({ length: 200 }, (_, i) => msg(i % 2 === 1, `Line ${i} ${"word ".repeat(10)}`, 20 - i * 0.05));
    const out = qaText([long], [], who, NOW - 24 * 3_600_000);
    expect(out.length).toBeLessThanOrEqual(QA_CHARS);
    expect(out).toContain("Line 199 ");
    expect(out).not.toContain("Line 0 ");
  });

  test("the compaction prompt keeps id-less lines and adds none; its answer is the file in <file> tags", () => {
    const prompt = buildCompactPrompt("learned", "## Groups\n- Mine.\n", 4000);
    expect(prompt).toMatch(/copy every line without an id unchanged/i);
    expect(prompt).toMatch(/add none/i);
    expect(prompt).toContain("## Groups\n- Mine.");
    expect(parseCompacted("Here it is:\n<file>\n## Groups\n- Mine.\n</file>")).toBe("## Groups\n- Mine.\n");
    expect(parseCompacted("## Groups")).toBeNull();
  });

  test("updateFile: a compacted line whose for names a person is refused", async () => {
    const rules = Array.from({ length: 70 }, (_, i) => `- Keep replies friendly, warm and short in every chat. <!-- id: r${i + 1}; seen: c1,c2 -->`);
    // A for written by hand: a compaction may keep it only on a line it leaves as it was.
    const file = (joke: string) => `# Learned\n\n## Groups\n\n${rules.join("\n")}\n- Be brief. <!-- id: r100; seen: c1,c2 -->\n\n## ${SEEN_ONCE}\n\n${joke}\n`;
    const was = "- Tells a joke. <!-- id: r99; seen: c1; for: Cara -->";
    const out = await updateFile({
      kind: "learned",
      text: file(was).replace("- Be brief. <!-- id: r100; seen: c1,c2 -->\n", ""),
      rules: [{ action: "add", section: "Groups", text: "Be brief.", evidence: ["e1", "e2"] }],
      convOf: new Map([["e1", "c1"], ["e2", "c2"]]),
      stamp: { date: "2027-01-10", file: "ai/learned.md" },
      guard: { names: ["Cara"], phrases: [], numbers: [], allowed: ["Sam", "Snowpeak"] },
      compact: async () => `<file>\n${file("- Jokes. <!-- id: r99; seen: c1; for: Cara -->")}</file>`,
    });
    expect(out.compaction).toBe("refused");
  });
});
