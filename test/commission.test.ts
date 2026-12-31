import { describe, expect, test } from "vitest";
import { type Booking, type Lesson } from "../src/booking";
import { bookingCommission, ledger, lessonCut } from "../src/commission";
import type { InstructorBook } from "../src/instructors";
import { pb } from "./helpers/rules";

const L = (over: Partial<Lesson> = {}): Lesson => ({ id: "l1", date: "2027-01-05", start: "10:00", status: "booked", sport: "ski", guests: ["g1"], ...over });
const booking = (id: string, client: string, slots: Lesson[]): Booking =>
  pb(id, `---\nformat: 2\nclient: "${client}"\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":null,"level":null}]\nslots: ${JSON.stringify(slots)}\n---\n`);

const out = (percent = 20, settled?: string) => ({ way: "out" as const, instructor: "giorgi", percent, ...(settled === undefined ? {} : { settled }) });
const from = (settled?: string) => ({ way: "in" as const, instructor: "nika", percent: 20, ...(settled === undefined ? {} : { settled }) });

describe("lessonCut", () => {
  const cut = (over: Partial<Lesson>) => lessonCut(booking("tom", "Tom", [L(over)]), "l1");

  test("is the lesson's price times the percent, to the cent", () => {
    expect(cut({ base: 200, handoff: out(20) })).toEqual({
      bookingId: "tom", client: "Tom", lessonId: "l1", date: "2027-01-05", price: 200, way: "out", percent: 20, cut: 40, settled: null,
    });
    expect(cut({ base: 145, handoff: out(15) })?.cut).toBe(21.75);
    expect(cut({ base: 300, handoff: out(20) })?.cut).toBe(60);
  });

  test("nothing for an own, cancelled or unknown lesson", () => {
    expect(cut({ base: 200 })).toBeNull();
    expect(cut({ base: 200, status: "cancelled", handoff: out() })).toBeNull();
    expect(lessonCut(booking("tom", "Tom", [L({ handoff: out() })]), "l9")).toBeNull();
  });
});

describe("bookingCommission", () => {
  test("adds up only what is still open", () => {
    const b = booking("tom", "Tom", [
      L({ base: 200, handoff: out() }),
      L({ id: "l2", base: 140, handoff: from() }),
      L({ id: "l3", base: 100, handoff: out(20, "2027-01-09") }),
    ]);
    const c = bookingCommission(b);
    expect([c.toYou, c.youOwe]).toEqual([40, 28]);
    expect(c.open.map((i) => i.lessonId)).toEqual(["l1", "l2"]);
  });
});

describe("ledger", () => {
  const book: InstructorBook = {
    default_percent: 20,
    instructors: [
      { id: "nika", name: "Nika", percent: null, sample: true, whatsapp: null, google: null, their_calendar: null },
      { id: "giorgi", name: "Giorgi", percent: null, sample: false, whatsapp: null, google: null, their_calendar: null },
    ],
  };
  const tom = booking("tom", "Tom", [L({ base: 200, handoff: out() })]);
  const sara = (settled?: string) =>
    booking("sara", "Sara", [
      L({ id: "l1", date: null, start: null, status: "requested", base: 140, handoff: from() }),
      L({ id: "l2", date: "2027-01-07", base: 140, handoff: from(settled) }),
      L({ id: "l3", date: "2027-01-02", base: 140, status: "cancelled", handoff: from() }),
    ]);

  test("one row per instructor by name, with what was sent, received and the open balance", () => {
    const rows = ledger([tom, sara()], book);
    expect(rows.map((r) => [r.instructor.name, r.balance, r.open])).toEqual([["Giorgi", 40, true], ["Nika", -56, true]]);
    expect(rows[0].sent.map((i) => i.client)).toEqual(["Tom"]);
    expect(rows[0].received).toEqual([]);
    expect(rows[1].received.map((i) => i.date)).toEqual(["2027-01-07", null]);
  });

  test("a settled lesson leaves the balance and stays listed with its date", () => {
    const nika = ledger([tom, sara("2027-01-09")], book)[1];
    expect(nika.balance).toBe(-28);
    expect(nika.received.map((i) => i.settled)).toEqual(["2027-01-09", null]);
    expect(nika.open).toBe(true);
  });

  test("nobody's lessons still make a row; an id not in the list shows as itself", () => {
    expect(ledger([], book).map((r) => [r.instructor.id, r.balance, r.open])).toEqual([["giorgi", 0, false], ["nika", 0, false]]);
    const rows = ledger([tom], { default_percent: 20, instructors: [] });
    expect(rows[0].instructor).toEqual({ id: "giorgi", name: "giorgi", percent: null, sample: false, whatsapp: null, google: null, their_calendar: null });
  });
});
