// One auto run with fake deps around the real store: bookings are files in a temp folder, the model
// and the chats are fakes, the clock is fixed (Mon Jan 4 2027, 10:00 in Asia/Dubai).
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { privateSlots } from "../src/auto/inputs";
import { autoRun, type AutoDeps, type RunRecord } from "../src/auto/run";
import { undoNote, undoPlan } from "../src/auto/undo";
import type { WatchedChat } from "../src/auto/watch";
import { draftHash, draftSource } from "../src/draft-by";
import { partHash, addLesson, deleteLesson, updateLesson, type Part } from "../src/lessons";
import { addBookingNote, listBookings, patchBooking, readBooking, writeDraftIfUnchanged } from "../src/store";
import { CHANGED_MEANWHILE } from "../src/booking";
import { TEST_RULES } from "./helpers/rules";

const NOW = new Date("2027-01-04T06:00:00Z");
const TODAY = "2027-01-04";
const WHO = { name: "Ann", place: "Zermatt", timeZone: "Asia/Dubai" };
const CARA = "9995550101";
const CHAT: WatchedChat & { at: string } = { key: `p:${CARA}`, bookingId: "cara-2027-01", tab: "g1", kind: "person", phone: CARA, jid: null, at: "2027-01-04T05:55:00Z" };

let dir: string;
let outputs: string[];
let prompts: string[];
let calls: string[];
/** Runs just before the draft is written: a test can change the file there. */
let beforeDraft: () => void;
/** Earlier runs' records, as the server keeps them. */
let saved: RunRecord[];
/** What the chat says about the old auto draft: sent from WhatsApp, or not (or not readable). */
let sentAlready: boolean;
/** The lessons with a calendar invite. */
let invited: string[];

const fileText = (client: string, phone: string, extra = "") =>
  `---\nformat: 2\nclient: "${client}"\nwhatsapp: "+${phone}"\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":"+${phone}","level":null}]\nslots: [{"id":"l1","date":null,"start":null,"status":"requested","sport":"ski","guests":["g1"]}]\n${extra}email: null\nsample: false\ncreated: "2026-12-30T08:00:00Z"\nupdated: "2026-12-30T08:00:00Z"\n---\n\n## Notes\n`;
const read = (id = CHAT.bookingId) => readBooking(dir, id, TEST_RULES);
const answer = (o: object) => JSON.stringify({ reply: "Hi Cara! Jan 11 at 10:00 works. See you there?", no_reply_reason: null, lessons: [], note: null, left_for_you: null, ...o });
const OFFER = { action: "add", date: "2027-01-11", start: "10:00", sport: "ski", status: "offered" };

const deps = (): AutoDeps => ({
  now: () => NOW,
  today: async () => TODAY,
  rules: async () => TEST_RULES,
  who: async () => WHO,
  notes: async () => "",
  oneDay: async () => null,
  files: async () => [{ key: "voice", path: "/x/voice.md", text: "Short and warm.", state: "ok", chars: 15 }],
  readBooking: (id) => read(id),
  listBookings: () => listBookings(dir, TEST_RULES),
  readChats: async (_b, target) => [{ tab: target, messages: [{ id: 1, fromMe: false, at: CHAT.at, kind: "text", text: "Any time next Monday?" }], members: [] }],
  freeTimes: async (all, b, from, to) => ({ slots: privateSlots(all, b, [], from, to, TEST_RULES, null), checked: true }),
  invited: async () => new Set(invited),
  runModel: async (prompt) => {
    calls.push("model");
    prompts.push(prompt);
    const out = outputs.shift();
    if (out === undefined) throw new Error("The AI stopped with an error.");
    return out;
  },
  applyLessons: async (id, plan, baseHash) => {
    calls.push("lessons");
    const b = await read(id);
    if (partHash(b) !== baseHash) throw new Error(CHANGED_MEANWHILE);
    let p: Part = { guests: b.guests, slots: b.slots, client: b.client, whatsapp: b.whatsapp, past_guests: b.past_guests };
    for (const a of plan.adds) p = addLesson(p, { date: a.date, start: a.start, status: a.status, sport: a.sport, guests: a.guests }, TEST_RULES);
    for (const c of plan.sets) p = updateLesson(p, c.lesson, c.after, TEST_RULES);
    return patchBooking(dir, id, { slots: p.slots }, { baseHash, now: NOW }, TEST_RULES);
  },
  addNote: async (id, text) => {
    calls.push("note");
    await addBookingNote(dir, id, text, TODAY, NOW, TEST_RULES);
  },
  writeDraft: async (id, text, expected) => {
    calls.push("draft");
    beforeDraft();
    return writeDraftIfUnchanged(dir, id, text, expected, NOW, TEST_RULES, "auto");
  },
  takeBack: async (record: RunRecord, why) => {
    calls.push(`takeBack ${why}`);
    const b = await read(record.bookingId);
    const plan = undoPlan(b, record, new Set(invited));
    let p: Part = { guests: b.guests, slots: b.slots, client: b.client, whatsapp: b.whatsapp, past_guests: b.past_guests };
    for (const id of plan.remove) p = deleteLesson(p, id);
    await patchBooking(dir, record.bookingId, { slots: p.slots }, { baseHash: partHash(b), now: NOW }, TEST_RULES);
    const note = undoNote(record, plan);
    if (note !== null) await addBookingNote(dir, record.bookingId, note, TODAY, NOW, TEST_RULES);
    record.undone = why;
    return "done";
  },
  draftSent: async () => {
    calls.push("chat");
    return sentAlready;
  },
  runFor: async (id, hash) => saved.filter((r) => r.bookingId === id && r.draftHash === hash).at(-1) ?? null,
  clearDraft: async (id, text, why) => {
    calls.push(why === undefined ? "clear" : `clear ${why}`);
    const b = await read(id);
    if (b.draft !== text || draftSource(b) !== "auto") return false;
    await patchBooking(dir, id, { draft: null }, { baseDraft: text, now: NOW }, TEST_RULES);
    return true;
  },
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lessons-auto-run-"));
  writeFileSync(join(dir, "cara-2027-01.md"), fileText("Cara", CARA));
  outputs = [];
  prompts = [];
  calls = [];
  beforeDraft = () => {};
  saved = [];
  sentAlready = false;
  invited = [];
});

describe("autoRun", () => {
  test("offers an open time: lesson added Offered, dated note, draft saved last by auto, no stale-draft warning", async () => {
    outputs = [answer({ lessons: [OFFER], note: "Asked about next Monday." })];
    const r = await autoRun(deps(), CHAT);
    expect(r).toMatchObject({ outcome: "drafted", reason: null, bookingId: CHAT.bookingId, chatKey: CHAT.key, tab: "g1", messageAt: CHAT.at, at: NOW.toISOString(), undone: null });
    expect(r.id).toMatch(/^r[a-z2-7]{20}$/);
    expect(r.added).toEqual([{ lessonId: "l2", date: "2027-01-11", start: "10:00", status: "offered", sport: "ski", guests: ["g1"] }]);
    expect(r.lines).toEqual(["Auto added: Jan 11, 10:00, Offered"]);
    expect(r.kind).toBe("new client, ski, private chat");
    expect(r.files).toEqual({ voice: draftHash("Short and warm."), teaching: null, learned: null });
    expect(calls).toEqual(["model", "lessons", "note", "draft"]);
    const b = await read();
    expect(b.slots.find((l) => l.id === "l2")).toMatchObject({ date: "2027-01-11", start: "10:00", status: "offered" });
    expect(b.notes).toContain("- 2027-01-04: Auto: added Jan 11 10:00 (Offered). Asked about next Monday.");
    expect(b.draft).toBe("Hi Cara! Jan 11 at 10:00 works. See you there?");
    expect(draftSource(b)).toBe("auto");
    expect(r.draftHash).toBe(draftHash(b.draft!));
    expect(b.draftWarning).toBeNull();
  });

  test("reply null: nothing applied, no draft, outcome no-reply", async () => {
    const before = readFileSync(join(dir, "cara-2027-01.md"), "utf8");
    outputs = [answer({ reply: null, no_reply_reason: "They only said thanks.", lessons: [OFFER], note: "x" })];
    const r = await autoRun(deps(), CHAT);
    expect(r).toMatchObject({ outcome: "no-reply", reason: "They only said thanks.", added: [], draftHash: null });
    expect(calls).toEqual(["model"]);
    expect(readFileSync(join(dir, "cara-2027-01.md"), "utf8")).toBe(before);
  });

  test("refused plan: nothing applied, no draft, skipped with the reason", async () => {
    const before = readFileSync(join(dir, "cara-2027-01.md"), "utf8");
    outputs = [answer({ lessons: [{ ...OFFER, start: "11:00" }] })];
    const r = await autoRun(deps(), CHAT);
    expect(r).toMatchObject({ outcome: "skipped", reason: "Lessons start at 10:00, 12:00 or 15:00 only." });
    expect(calls).toEqual(["model"]);
    expect(readFileSync(join(dir, "cara-2027-01.md"), "utf8")).toBe(before);
  });

  test("a start today that has begun is never offered", async () => {
    outputs = [answer({ lessons: [{ ...OFFER, date: TODAY }] })];
    const r = await autoRun(deps(), CHAT);
    expect(r).toMatchObject({ outcome: "skipped", reason: "Jan 4 10:00 is in the past." });
    expect(prompts[0]).toContain("Mon 4 Jan: 10:00 taken, 12:00 open, 15:00 open");
  });

  test("unreadable answer: nothing applied", async () => {
    const before = readFileSync(join(dir, "cara-2027-01.md"), "utf8");
    outputs = ["Sure, here you go: no JSON at all"];
    const r = await autoRun(deps(), CHAT);
    expect(r).toMatchObject({ outcome: "skipped", reason: "The AI's answer could not be read." });
    expect(readFileSync(join(dir, "cara-2027-01.md"), "utf8")).toBe(before);
  });

  test("the draft write is refused (you saved meanwhile): the run's lesson is taken back and your draft kept", async () => {
    outputs = [answer({ lessons: [OFFER] })];
    beforeDraft = () => {
      const path = join(dir, "cara-2027-01.md");
      writeFileSync(path, readFileSync(path, "utf8").replace("email: null\n", 'draft: "My own words"\nemail: null\n'));
    };
    const r = await autoRun(deps(), CHAT);
    expect(r).toMatchObject({ outcome: "skipped", reason: "you saved a draft meanwhile", undone: "cleared" });
    expect(calls).toEqual(["model", "lessons", "note", "draft", "takeBack cleared"]);
    const b = await read();
    expect(b.draft).toBe("My own words");
    expect(b.slots.map((l) => l.id)).toEqual(["l1"]);
    expect(b.notes).toContain("Auto: took back Jan 11 10:00, draft not used");
  });

  test("the booking changed while drafting: skipped, nothing written", async () => {
    outputs = [answer({ lessons: [OFFER] })];
    const d = deps();
    const model = d.runModel;
    d.runModel = async (prompt) => {
      const path = join(dir, "cara-2027-01.md");
      writeFileSync(path, readFileSync(path, "utf8").replace('"date":null,"start":null', '"date":"2027-01-20","start":null'));
      return model(prompt);
    };
    const r = await autoRun(d, CHAT);
    expect(r).toMatchObject({ outcome: "skipped", reason: "the booking changed while drafting" });
    expect(calls).toEqual(["model", "lessons"]);
    expect((await read()).draft).toBeNull();
  });

  test("left for you kept on the record", async () => {
    outputs = [answer({ lessons: [OFFER, { action: "set", lesson: "l1", status: "booked" }], left_for_you: "They want a discount for three days." })];
    const r = await autoRun(deps(), CHAT);
    expect(r.outcome).toBe("drafted");
    expect(r.leftForYou).toBe("Wanted to book l1; They want a discount for three days.");
  });

  test("a lesson invited while the model thought is never moved: left for you", async () => {
    outputs = [answer({ lessons: [{ action: "set", lesson: "l1", date: "2027-01-11", start: "10:00", status: "offered" }] })];
    const d = deps();
    const model = d.runModel;
    d.runModel = async (prompt) => {
      invited = ["l1"];
      return model(prompt);
    };
    const r = await autoRun(d, CHAT);
    expect(r).toMatchObject({ outcome: "drafted", set: [], leftForYou: "Wanted to move l1, which has a calendar invite" });
    expect((await read()).slots[0]).toMatchObject({ date: null, start: null, status: "requested" });
  });

  test("a draft by you is never touched, and the model never runs", async () => {
    writeFileSync(join(dir, "cara-2027-01.md"), fileText("Cara", CARA, 'draft: "Mine"\n'));
    const r = await autoRun(deps(), CHAT);
    expect(r).toMatchObject({ outcome: "skipped", reason: "draft is yours" });
    expect(calls).toEqual([]);
  });

  test("an old-format or broken booking is refused before anything runs", async () => {
    writeFileSync(join(dir, "cara-2027-01.md"), fileText("Cara", CARA).replace('"status":"requested"', '"status":"maybe"'));
    const r = await autoRun(deps(), CHAT);
    expect(r).toMatchObject({ outcome: "skipped", reason: "the booking's people or lessons have a problem in the file" });
    expect(calls).toEqual([]);
  });

  test("a model error throws and writes nothing", async () => {
    const before = readFileSync(join(dir, "cara-2027-01.md"), "utf8");
    await expect(autoRun(deps(), CHAT)).rejects.toThrow("The AI stopped with an error.");
    expect(readFileSync(join(dir, "cara-2027-01.md"), "utf8")).toBe(before);
  });

  test("reply_to is never written", async () => {
    const tag = 'reply_to: {"from_me":false,"at":"2027-01-04T05:50:00Z","kind":"text","text":"Any time next Monday?"}\n';
    writeFileSync(join(dir, "cara-2027-01.md"), fileText("Cara", CARA, tag));
    const tagBefore = (await read()).reply_to;
    expect(tagBefore).not.toBeNull();
    outputs = [answer({ lessons: [OFFER] })];
    const r = await autoRun(deps(), CHAT);
    expect(r.outcome).toBe("drafted");
    expect((await read()).reply_to).toEqual(tagBefore);
    // The tag went to the model, as in Redraft.
    expect(prompts[0]).toContain("<reply_to>");
  });

  test("the prompt names no other client", async () => {
    writeFileSync(join(dir, "zed-other-2027-01.md"), fileText("Zed Other", "9995550109").replace('"date":null,"start":null', '"date":"2027-01-12","start":"10:00"'));
    outputs = [answer({})];
    const r = await autoRun(deps(), CHAT);
    expect(r.outcome).toBe("drafted");
    expect(prompts[0]).toContain("Cara");
    for (const word of ["Zed", "zed-other", "9995550109"]) expect(prompts[0]).not.toContain(word);
    // Zed's asked-for time shows without a name.
    expect(prompts[0]).toContain("10:00 open, also asked for by someone else");
  });

  test("a take back whose note can't be saved says the lessons went back", async () => {
    outputs = [answer({ lessons: [OFFER] })];
    beforeDraft = () => {
      const path = join(dir, "cara-2027-01.md");
      writeFileSync(path, readFileSync(path, "utf8").replace("email: null\n", 'draft: "My own words"\nemail: null\n'));
    };
    const d = deps();
    const takeBack = d.takeBack;
    d.takeBack = async (record, why) => {
      await takeBack(record, why);
      return "note-failed";
    };
    const r = await autoRun(d, CHAT);
    expect(r).toMatchObject({ outcome: "skipped", reason: "you saved a draft meanwhile; its lessons were taken back, but the note saying so could not be saved", undone: "cleared" });
  });

  test("a take back that fails leaves the run open", async () => {
    outputs = [answer({ lessons: [OFFER] })];
    beforeDraft = () => {
      const path = join(dir, "cara-2027-01.md");
      writeFileSync(path, readFileSync(path, "utf8").replace("email: null\n", 'draft: "My own words"\nemail: null\n'));
    };
    const d = deps();
    d.takeBack = async () => {
      throw new Error("disk full");
    };
    const r = await autoRun(d, CHAT);
    expect(r).toMatchObject({ outcome: "skipped", reason: "you saved a draft meanwhile; its lessons could not be taken back", undone: null });
  });
});

describe("autoRun over an untouched auto draft", () => {
  /** A first run that drafted an offer for Jan 11, its record saved. */
  const first = async () => {
    outputs = [answer({ lessons: [OFFER] })];
    const r = await autoRun(deps(), CHAT);
    expect(r.outcome).toBe("drafted");
    saved.push(r);
    calls = [];
    return r;
  };

  test("the old draft is cleared and the earlier run taken back first, then the run drafts from a fresh read", async () => {
    const r1 = await first();
    outputs = [answer({ reply: "Hi Cara! Jan 12 at 10:00 then?", lessons: [{ ...OFFER, date: "2027-01-12" }] })];
    const d = deps();
    const model = d.runModel;
    let draftWhileThinking: string | null | undefined;
    d.runModel = async (prompt) => {
      draftWhileThinking = (await read()).draft;
      return model(prompt);
    };
    const r2 = await autoRun(d, CHAT);
    expect(r2).toMatchObject({ outcome: "drafted", added: [{ lessonId: "l2", date: "2027-01-12" }] });
    expect(calls).toEqual(["chat", "clear replaced", "takeBack replaced", "model", "lessons", "note", "draft"]);
    // Nothing sendable holds the taken back offer while the model thinks.
    expect(draftWhileThinking).toBeNull();
    expect(r1.undone).toBe("replaced");
    // The prompt came from the read after the take back: Jan 11 is open again.
    expect(prompts.at(-1)).toContain("Mon 11 Jan: 10:00 open");
    const b = await read();
    expect(b.slots.map((l) => [l.id, l.date])).toEqual([["l1", null], ["l2", "2027-01-12"]]);
    expect(b.draft).toBe("Hi Cara! Jan 12 at 10:00 then?");
  });

  test("ending without a draft clears the old auto draft too", async () => {
    await first();
    outputs = [answer({ reply: null, no_reply_reason: "They only said thanks." })];
    const r2 = await autoRun(deps(), CHAT);
    expect(r2).toMatchObject({ outcome: "no-reply" });
    expect(calls).toEqual(["chat", "clear replaced", "takeBack replaced", "model"]);
    const b = await read();
    expect(b.draft).toBeNull();
    expect(b.slots.map((l) => l.id)).toEqual(["l1"]);
  });

  test("a model error after the take back clears the old auto draft, then throws", async () => {
    await first();
    await expect(autoRun(deps(), CHAT)).rejects.toThrow("The AI stopped with an error.");
    expect(calls).toEqual(["chat", "clear replaced", "takeBack replaced", "model"]);
    expect((await read()).draft).toBeNull();
  });

  test("no record of the run that wrote it: skipped, nothing taken back", async () => {
    await first();
    saved = [];
    const r2 = await autoRun(deps(), CHAT);
    expect(r2).toMatchObject({ outcome: "skipped", reason: "the auto draft's run is not on record" });
    expect(calls).toEqual([]);
  });

  test("the take back fails: skipped, the old draft is gone and its lessons stay", async () => {
    await first();
    const d = deps();
    d.takeBack = async () => {
      throw new Error("disk full");
    };
    const r2 = await autoRun(d, CHAT);
    expect(r2).toMatchObject({ outcome: "skipped", reason: "the auto draft's lessons could not be taken back" });
    expect((await read()).slots.map((l) => l.id)).toEqual(["l1", "l2"]);
    expect((await read()).draft).toBeNull();
  });

  test("the old draft can't be cleared (a send on its way, typing, or it changed): skipped, nothing taken back, no model", async () => {
    const r1 = await first();
    const d = deps();
    d.clearDraft = async () => {
      calls.push("clear refused");
      return false;
    };
    const r2 = await autoRun(d, CHAT);
    expect(r2).toMatchObject({ outcome: "skipped", reason: "the old auto draft could not be cleared" });
    expect(calls).toEqual(["chat", "clear refused"]);
    expect(r1.undone).toBeNull();
    const b = await read();
    expect(b.slots.map((l) => l.id)).toEqual(["l1", "l2"]);
    expect(draftSource(b)).toBe("auto");
  });

  test("the chat can't be read to tell whether the old draft was sent: throws, nothing cleared or taken back", async () => {
    const r1 = await first();
    const d = deps();
    d.draftSent = async () => {
      calls.push("chat");
      throw new Error("Couldn't read the chat.");
    };
    await expect(autoRun(d, CHAT)).rejects.toThrow("Couldn't read the chat.");
    expect(calls).toEqual(["chat"]);
    expect(r1.undone).toBeNull();
    const b = await read();
    expect(b.slots.map((l) => l.id)).toEqual(["l1", "l2"]);
    expect(draftSource(b)).toBe("auto");
  });

  test("the old auto draft was sent from WhatsApp: nothing taken back, it is cleared and the run drafts as over none", async () => {
    const r1 = await first();
    sentAlready = true;
    outputs = [answer({ reply: "Hi Cara! Jan 12 at 10:00 too?", lessons: [{ ...OFFER, date: "2027-01-12" }] })];
    const r2 = await autoRun(deps(), CHAT);
    expect(r2).toMatchObject({ outcome: "drafted" });
    expect(calls).toEqual(["chat", "clear", "model", "lessons", "note", "draft"]);
    expect(r1.undone).toBeNull();
    const b = await read();
    expect(b.slots.map((l) => [l.id, l.date])).toEqual([["l1", null], ["l2", "2027-01-11"], ["l3", "2027-01-12"]]);
    expect(b.notes).not.toContain("took back");
    expect(b.draft).toBe("Hi Cara! Jan 12 at 10:00 too?");
  });
});

