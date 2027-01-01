import { describe, expect, test } from "vitest";
import type { RunRecord } from "../src/auto/state";
import { draftWasSent, undoNote, undoPlan } from "../src/auto/undo";
import { pb } from "./helpers/rules";

const booking = (slots: object[]) =>
  pb(
    "anna-smith-2027-01",
    `---\nformat: 2\nclient: "Anna Smith"\nwhatsapp: "+999 555 000 101"\nsport: "ski"\nguests: [{"id":"g1","name":"Anna Smith","whatsapp":"+999 555 000 101","level":null},{"id":"g2","name":"Ben Jones","whatsapp":null,"level":null}]\nslots: ${JSON.stringify(slots)}\n---\n`,
  );

const added = { lessonId: "l2", date: "2027-01-14", start: "10:00", status: "offered" as const, sport: "ski" as const, guests: ["g1", "g2"] };
const record = (over: Partial<RunRecord> = {}): RunRecord => ({
  id: "raaaaaaaaaaaaaaaaaaaa",
  bookingId: "anna-smith-2027-01",
  chatKey: "p:9995550001",
  tab: "g1",
  messageAt: "2027-01-01T10:00:00Z",
  at: "2027-01-01T10:03:00Z",
  outcome: "drafted",
  reason: null,
  added: [added],
  set: [],
  draftHash: "5:00000000",
  leftForYou: null,
  lines: [],
  kind: "new client, ski, private chat",
  files: { voice: null, teaching: null, learned: null },
  undone: null,
  ...over,
});
const NONE = new Set<string>();
const l1 = { id: "l1", date: null, start: null, status: "requested", sport: "ski", guests: ["g1"] };
const l2 = { id: "l2", date: "2027-01-14", start: "10:00", status: "offered", sport: "ski", guests: ["g1", "g2"] };

describe("undoPlan", () => {
  test("untouched added lesson is removed", () => {
    const plan = undoPlan(booking([l1, l2]), record(), NONE);
    expect(plan).toEqual({ remove: ["l2"], revert: [], kept: [] });
    expect(undoNote(record(), plan)).toBe("Auto: took back Jan 14 10:00, draft not used");
    expect(undoNote(record(), plan, "answered-elsewhere")).toBe("Auto: took back Jan 14 10:00, you answered in the chat");
  });

  test("moved by you is kept", () => {
    for (const moved of [{ start: "12:00" }, { date: "2027-01-15" }, { guests: ["g1"] }, { sport: "snowboard" }, { meeting_point: "Lift 2" }, { minutes: 180 }]) {
      const plan = undoPlan(booking([l1, { ...l2, ...moved }]), record(), NONE);
      expect(plan).toEqual({ remove: [], revert: [], kept: ["l2"] });
      expect(undoNote(record(), plan)).toBeNull();
    }
  });

  test("booked is kept", () => {
    expect(undoPlan(booking([l1, { ...l2, status: "booked" }]), record(), NONE).kept).toEqual(["l2"]);
    // Taken back to Requested by hand: also no longer what auto left.
    expect(undoPlan(booking([l1, { ...l2, status: "requested" }]), record(), NONE).kept).toEqual(["l2"]);
  });

  test("a price set by you keeps it", () => {
    expect(undoPlan(booking([l1, { ...l2, price: 99 }]), record(), NONE).kept).toEqual(["l2"]);
    expect(undoPlan(booking([l1, { ...l2, handoff: { way: "out", instructor: "ben", percent: 20 } }]), record(), NONE).kept).toEqual(["l2"]);
  });

  test("a lesson with a calendar invite is kept: taking it back would email the client", () => {
    expect(undoPlan(booking([l1, l2]), record(), new Set(["l2"]))).toEqual({ remove: [], revert: [], kept: ["l2"] });
    const set = [{ lessonId: "l1", before: { date: null, start: null, status: "requested" as const }, after: { date: "2027-01-15", start: "12:00", status: "offered" as const } }];
    expect(undoPlan(booking([{ ...l1, date: "2027-01-15", start: "12:00", status: "offered" }]), record({ added: [], set }), new Set(["l1"]))).toEqual({ remove: [], revert: [], kept: ["l1"] });
  });

  test("a lesson auto moved stays once you gave it its own length", () => {
    const set = [{ lessonId: "l1", before: { date: "2027-01-15", start: "10:00", status: "requested" as const }, after: { date: "2027-01-15", start: "12:00", status: "offered" as const } }];
    const moved = { ...l1, date: "2027-01-15", start: "12:00", status: "offered", minutes: 180 };
    expect(undoPlan(booking([moved]), record({ added: [], set }), NONE)).toEqual({ remove: [], revert: [], kept: ["l1"] });
  });

  test("a lesson already gone is neither removed nor kept", () => {
    expect(undoPlan(booking([l1]), record(), NONE)).toEqual({ remove: [], revert: [], kept: [] });
  });

  test("a set is reverted only while it holds auto's values", () => {
    const set = [{ lessonId: "l1", before: { date: null, start: null, status: "requested" as const }, after: { date: "2027-01-15", start: "12:00", status: "offered" as const } }];
    const r = record({ added: [], set });
    const holding = undoPlan(booking([{ ...l1, date: "2027-01-15", start: "12:00", status: "offered" }]), r, NONE);
    expect(holding).toEqual({ remove: [], revert: [{ lessonId: "l1", to: { date: null, start: null, status: "requested" } }], kept: [] });
    expect(undoNote(r, holding)).toBe("Auto: took back l1 at Jan 15 12:00 (now no date, Requested), draft not used");
    // Moved again, or booked, by you: kept.
    expect(undoPlan(booking([{ ...l1, date: "2027-01-15", start: "15:00", status: "offered" }]), r, NONE)).toEqual({ remove: [], revert: [], kept: ["l1"] });
    expect(undoPlan(booking([{ ...l1, date: "2027-01-15", start: "12:00", status: "booked" }]), r, NONE)).toEqual({ remove: [], revert: [], kept: ["l1"] });
  });
});

describe("draftWasSent", () => {
  const DRAFT = "Hi Cara! How about 10:00 that day?";
  const RUN_AT = "2027-01-04T06:00:00Z";
  const mine = (text: string | null, at = "2027-01-04T06:05:00Z") => ({ fromMe: true, at, text });

  test("the same words, spacing aside, count as sent", () => {
    expect(draftWasSent(DRAFT, [mine("Hi Cara!  How about\n10:00 that day? ")], RUN_AT)).toBe(true);
  });

  test("the draft with a line added counts as sent", () => {
    expect(draftWasSent(DRAFT, [mine(`Morning!\n${DRAFT}\nBring boots.`)], RUN_AT)).toBe(true);
  });

  test("other words, the client's copy, an older message or no text do not", () => {
    expect(draftWasSent(DRAFT, [mine("Let me check and come back to you.")], RUN_AT)).toBe(false);
    expect(draftWasSent(DRAFT, [{ fromMe: false, at: "2027-01-04T06:05:00Z", text: DRAFT }], RUN_AT)).toBe(false);
    expect(draftWasSent(DRAFT, [mine(DRAFT, "2027-01-04T05:00:00Z")], RUN_AT)).toBe(false);
    expect(draftWasSent(DRAFT, [mine(null)], RUN_AT)).toBe(false);
    expect(draftWasSent("  ", [mine("anything")], RUN_AT)).toBe(false);
  });
});
