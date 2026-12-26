import { describe, expect, test } from "vitest";
import { upgradeV1 } from "../src/legacy";
import { TEST_RULES } from "./helpers/rules";

const PAT = {
  client: "Pat",
  whatsapp: "+999555123456",
  sport: "ski",
  status: "offered",
  people: 2,
  lessons: 1,
  dates_wanted: ["Jan 10 to 12"],
  slots: [{ date: "2026-01-23", start: "10:00" }],
};

describe("upgradeV1", () => {
  test("the client becomes g1, a second person becomes Guest 2, every slot gets everyone", () => {
    const { front, datesNote } = upgradeV1(PAT, TEST_RULES);
    expect(front.format).toBe(2);
    expect(front.guests).toEqual([
      { id: "g1", name: "Pat", whatsapp: "+999555123456", level: null },
      { id: "g2", name: "Guest 2", whatsapp: null, level: null },
    ]);
    expect(front.slots).toEqual([{ id: "l1", date: "2026-01-23", start: "10:00", status: "offered", sport: "ski", guests: ["g1", "g2"] }]);
    for (const k of ["status", "people", "lessons", "dates_wanted"]) expect(front).not.toHaveProperty(k);
    expect(front).toMatchObject({ client: "Pat", whatsapp: "+999555123456", sport: "ski" });
    expect(datesNote).toBe("Dates wanted before the lesson cards: Jan 10 to 12");
  });

  test("no dates wanted gives no note", () => {
    expect(upgradeV1({ ...PAT, dates_wanted: [] }, TEST_RULES).datesNote).toBeNull();
  });

  const slotStatus = (booking: string, slot: string | undefined) => {
    const s = slot === undefined ? { date: "2027-01-10", start: "10:00" } : { date: "2027-01-10", start: "10:00", status: slot };
    return (upgradeV1({ ...PAT, status: booking, slots: [s] }, TEST_RULES).front.slots as { status: string }[])[0].status;
  };

  test.each([
    ["new", "planned", "offered"],
    ["offered", "planned", "offered"],
    ["offered", undefined, "offered"],
    ["confirmed", "planned", "booked"],
    // A done or paid booking's lessons carry its status, so nothing paid shows as due.
    ["done", "planned", "done"],
    ["paid", "planned", "paid"],
    ["paid", undefined, "paid"],
    ["confirmed", "done", "done"],
    ["paid", "done", "paid"],
    ["new", "cancelled", "cancelled"],
    ["paid", "cancelled", "cancelled"],
  ])("booking %s, slot %s becomes %s", (booking, slot, want) => {
    expect(slotStatus(booking, slot)).toBe(want);
  });

  test("a new or offered booking with fewer slots than lessons gets Requested lessons with no date for the rest", () => {
    const front = upgradeV1({ ...PAT, status: "new", people: 2, lessons: 3, slots: [] }, TEST_RULES).front;
    expect(front.slots).toEqual([
      { id: "l1", date: null, start: null, status: "requested", sport: "ski", guests: ["g1", "g2"] },
      { id: "l2", date: null, start: null, status: "requested", sport: "ski", guests: ["g1", "g2"] },
      { id: "l3", date: null, start: null, status: "requested", sport: "ski", guests: ["g1", "g2"] },
    ]);
    const offered = upgradeV1({ ...PAT, status: "offered", lessons: 2 }, TEST_RULES).front.slots as { id: string; status: string }[];
    expect(offered.map((s) => `${s.id} ${s.status}`)).toEqual(["l1 offered", "l2 requested"]);
  });

  test("a confirmed or later booking gets no filler lessons, and no lessons count gives none", () => {
    expect(upgradeV1({ ...PAT, status: "confirmed", lessons: 3 }, TEST_RULES).front.slots as unknown[]).toHaveLength(1);
    expect(upgradeV1({ ...PAT, status: "new", lessons: undefined, slots: [] }, TEST_RULES).front.slots).toEqual([]);
    expect(upgradeV1({ ...PAT, status: "new", lessons: 99, slots: [] }, TEST_RULES).front.slots as unknown[]).toHaveLength(20);
  });

  test("the price a filled booking was quoted stays the same", () => {
    const { front } = upgradeV1({ ...PAT, status: "offered", people: 2, lessons: 3, slots: [], draft: "Hi, $390", draft_for: { people: 2, lessons: 3, sport: "ski" } }, TEST_RULES);
    expect(front.draft_for).toBe("no date no time ski 2 $130 | no date no time ski 2 $130 | no date no time ski 2 $130");
  });

  test("a v1 draft_for that matched becomes the fingerprint of the upgraded lessons", () => {
    const { front } = upgradeV1({ ...PAT, draft: "Hi", draft_for: { people: 2, lessons: 1, sport: "ski" } }, TEST_RULES);
    // one lesson, 2 people, 1 active lesson: list base 110 + 30
    expect(front.draft_for).toBe("2026-01-23 10:00 ski 2 $140");
  });

  test("a v1 draft_for that no longer matched stays different from the fingerprint", () => {
    const { front } = upgradeV1({ ...PAT, draft: "Hi", draft_for: { people: 3, lessons: 3, sport: "ski" } }, TEST_RULES);
    expect(front.draft_for).toBe("written for 3 people, 3 lessons, ski");
  });

  test("people beyond 4 give 4 guests; no people gives only the client", () => {
    expect((upgradeV1({ ...PAT, people: 5 }, TEST_RULES).front.guests as unknown[]).length).toBe(4);
    expect((upgradeV1({ ...PAT, people: undefined }, TEST_RULES).front.guests as unknown[]).length).toBe(1);
  });
});
