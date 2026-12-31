import { describe, expect, test } from "vitest";
import { type Booking, type Guest, type Lesson, type LessonStatus, type Sport } from "../src/booking";
import {
  LIST_GROUPS,
  bookingSeasons,
  bookingSteps,
  defaultFilters,
  filterBookings,
  listGroup,
  nextMove,
  rowNote,
  seasonOf,
  seasonOptions,
  handChips,
  type Filters,
} from "../src/board";
import type { InstructorBook } from "../src/instructors";
import { pb } from "./helpers/rules";

const TODAY = "2026-12-23";
const GUESTS: Guest[] = [
  { id: "g1", name: "Maya Torres", whatsapp: "+1 (555) 010-0101", level: "beginner" },
  { id: "g2", name: "Daniel Kim", whatsapp: null, level: null },
];

const lesson = (id: string, date: string | null, status: LessonStatus = "booked", sport: Sport = "ski", start: string | null = "10:00"): Lesson => ({
  id,
  date,
  start: date === null ? null : start,
  status,
  sport,
  guests: ["g1"],
});

type Opts = { slots?: Lesson[]; guests?: Guest[]; sport?: Sport; draft?: string; created?: string; past?: { id: string; name: string; whatsapp: string | null }[] };

const build = (opts: Opts = {}): Booking => {
  const guests = opts.guests ?? GUESTS;
  return pb(
    "maya-torres-2027-01",
    [
      "---",
      "format: 2",
      `client: ${JSON.stringify(guests[0].name)}`,
      `whatsapp: ${JSON.stringify(guests[0].whatsapp)}`,
      `sport: ${JSON.stringify(opts.sport ?? "ski")}`,
      `guests: ${JSON.stringify(guests)}`,
      `slots: ${JSON.stringify(opts.slots ?? [])}`,
      `draft: ${JSON.stringify(opts.draft ?? null)}`,
      `past_guests: ${JSON.stringify(opts.past ?? [])}`,
      `created: ${JSON.stringify(opts.created ?? null)}`,
      "---",
      "",
      "## Notes",
      "",
    ].join("\n"),
  );
};

describe("listGroup", () => {
  test.each([
    [[], "requests"],
    [[lesson("l1", "2027-01-14", "offered")], "requests"],
    [[lesson("l1", "2027-01-14", "booked")], "booked"],
    [[lesson("l1", "2027-01-14", "done")], "booked"],
    [[lesson("l1", "2027-01-14", "paid")], "paid"],
    [[lesson("l1", "2027-01-14", "cancelled")], "cancelled"],
  ] as const)("%j is in %s", (slots, group) => {
    expect(listGroup(build({ slots: [...slots] }))).toBe(group);
  });

  test("the groups, in order, with Paid and Cancelled folded", () => {
    expect(LIST_GROUPS).toEqual([
      { key: "requests", label: "Requests", folded: false },
      { key: "booked", label: "Booked", folded: false },
      { key: "paid", label: "Paid", folded: true },
      { key: "cancelled", label: "Cancelled", folded: true },
    ]);
  });
});

describe("seasonOf and bookingSeasons", () => {
  test("a season runs July to June and is named for the year it ends", () => {
    expect(seasonOf("2026-12-23")).toBe(2027);
    expect(seasonOf("2027-03-01")).toBe(2027);
    expect(seasonOf("2027-06-30")).toBe(2027);
    expect(seasonOf("2027-07-01")).toBe(2028);
  });

  test("from the dated lessons, else created, else today", () => {
    const two = build({ slots: [lesson("l1", "2027-12-02"), lesson("l2", "2027-01-05"), lesson("l3", "2027-01-06")], created: "2024-01-01T00:00:00Z" });
    expect(bookingSeasons(two, TODAY)).toEqual([2027, 2028]);
    expect(bookingSeasons(build({ slots: [lesson("l1", null, "requested")], created: "2025-12-18T09:00:00Z" }), TODAY)).toEqual([2026]);
    expect(bookingSeasons(build(), TODAY)).toEqual([2027]);
    expect(bookingSeasons(build({ created: "yesterday" }), TODAY)).toEqual([2027]);
  });
});

describe("filters", () => {
  const skier = build({ slots: [lesson("l1", "2027-01-14")] });
  const boarder = build({
    guests: [{ id: "g1", name: "Anna Smith", whatsapp: "+999 599 12-34-56", level: null }],
    slots: [lesson("l1", "2027-12-14", "booked", "snowboard")],
    past: [{ id: "g9", name: "Old Friend", whatsapp: null }],
  });
  const empty = build({ guests: [{ id: "g1", name: "Ann Jones", whatsapp: null, level: null }], sport: "snowboard" });
  const rows = [skier, boarder, empty];
  const names = (f: Partial<Filters>) => filterBookings(rows, { sport: "all", season: "all", q: "", ...f }, TODAY).map((b) => b.client);

  test("the defaults are every sport, this season, no search", () => {
    expect(defaultFilters(TODAY)).toEqual({ sport: "all", season: 2027, q: "" });
  });

  test("by sport, including a booking with no lessons yet", () => {
    expect(names({ sport: "ski" })).toEqual(["Maya Torres"]);
    expect(names({ sport: "snowboard" })).toEqual(["Anna Smith", "Ann Jones"]);
  });

  test("by season", () => {
    expect(names({ season: 2027 })).toEqual(["Maya Torres", "Ann Jones"]);
    expect(names({ season: 2028 })).toEqual(["Anna Smith"]);
  });

  test("by client, guest and past guest name, in any case", () => {
    expect(names({ q: "anna" })).toEqual(["Anna Smith"]);
    expect(names({ q: "daniel K" })).toEqual(["Maya Torres"]);
    expect(names({ q: "old fri" })).toEqual(["Anna Smith"]);
    expect(names({ q: "  " })).toHaveLength(3);
    expect(names({ q: "zzz" })).toEqual([]);
  });

  test("by the digits of the WhatsApp number, however it is typed", () => {
    expect(names({ q: "599123" })).toEqual(["Anna Smith"]);
    expect(names({ q: "+999 599-12" })).toEqual(["Anna Smith"]);
    expect(names({ q: "0100101" })).toEqual(["Maya Torres"]);
    expect(names({ q: "nino 599" })).toEqual([]);
  });

  test("season options: those in the rows plus this and next, ascending", () => {
    expect(seasonOptions([], TODAY)).toEqual([2027, 2028]);
    expect(seasonOptions([build({ slots: [lesson("l1", "2025-01-14")] }), boarder], TODAY)).toEqual([2025, 2027, 2028]);
  });
});

describe("nextMove", () => {
  test("a draft waiting comes first", () => {
    expect(nextMove(build({ draft: "Hi" }))).toBe("Send the draft");
  });
  test("no lessons", () => {
    expect(nextMove(build())).toBe("Reply");
  });
  test("a requested lesson with no date", () => {
    expect(nextMove(build({ slots: [lesson("l1", "2027-01-14", "offered"), lesson("l2", null, "requested")] }))).toBe("Pick a date");
  });
  test("new", () => {
    expect(nextMove(build({ slots: [lesson("l1", "2027-01-14", "requested")] }))).toBe("Offer times");
  });
  test("offered", () => {
    expect(nextMove(build({ slots: [lesson("l1", "2027-01-14", "offered")] }))).toBe("Waiting on them");
  });
  test("nothing to do", () => {
    expect(nextMove(build({ slots: [lesson("l1", "2027-01-14", "booked")] }))).toBeNull();
  });
});

describe("rowNote", () => {
  const note = (...slots: Lesson[]) => rowNote(build({ slots }));

  test("a request shows the next move", () => {
    expect(rowNote(build())).toBe("Reply");
    expect(note(lesson("l1", "2027-01-14", "offered"))).toBe("Waiting on them");
  });
  test("one date", () => {
    expect(note(lesson("l1", "2027-01-22"))).toBe("Fri 22 Jan");
  });
  test("two lessons on one day are one date", () => {
    expect(note(lesson("l1", "2027-01-22"), lesson("l2", "2027-01-22", "booked", "ski", "12:00"))).toBe("Fri 22 Jan");
  });
  test("two dates in one month", () => {
    expect(note(lesson("l2", "2027-01-15"), lesson("l1", "2027-01-14"))).toBe("Jan 14 and 15");
  });
  test("two months, or three dates", () => {
    expect(note(lesson("l1", "2027-01-14"), lesson("l2", "2027-02-02"))).toBe("Jan 14 to Feb 2");
    expect(note(lesson("l1", "2027-01-14"), lesson("l2", "2027-01-15"), lesson("l3", "2027-02-02"))).toBe("Jan 14 to Feb 2");
  });
  test("cancelled lessons don't count; no dates is blank", () => {
    expect(note(lesson("l1", "2027-01-22"), lesson("l2", "2027-02-02", "cancelled"))).toBe("Fri 22 Jan");
    expect(note(lesson("l1", "2027-01-22", "cancelled"))).toBe("");
  });
});

describe("bookingSteps", () => {
  const clean = (b: Booking) => {
    for (const s of bookingSteps(b, "USD")) expect(`${s.label} ${s.sub}`).not.toMatch(/null|undefined|NaN/);
  };

  test("a booking with nothing yet", () => {
    const b = build();
    expect(bookingSteps(b, "USD")).toEqual([
      { key: "new", label: "New", sub: "", state: "now", kind: "step" },
      { key: "offered", label: "Offered", sub: "", state: "todo", kind: "step" },
      { key: "confirmed", label: "Confirmed", sub: "", state: "todo", kind: "step" },
      { key: "paid", label: "Paid", sub: "$0 due", state: "todo", kind: "paid" },
    ]);
    clean(b);
  });

  test("confirmed with two lessons: in date order, the first is now", () => {
    const b = build({ slots: [lesson("l2", "2027-01-15", "booked", "ski", "12:00"), lesson("l1", "2027-01-14")], created: "2026-12-08T22:30:00Z" });
    const steps = bookingSteps(b, "USD");
    expect(steps.map((s) => [s.label, s.sub, s.state, s.kind])).toEqual([
      ["New", "8 Dec", "done", "step"],
      ["Offered", "", "done", "step"],
      ["Confirmed", "", "done", "step"],
      ["Thu 14", "10:00", "now", "lesson"],
      ["Fri 15", "12:00", "todo", "lesson"],
      ["Paid", "$220 due", "todo", "paid"],
    ]);
    expect(new Set(steps.map((s) => s.key)).size).toBe(steps.length);
    clean(b);
  });

  test("offered: Confirmed is now; cancelled and undated lessons have no step", () => {
    const b = build({ slots: [lesson("l1", "2027-01-14", "offered"), lesson("l2", "2027-01-15", "cancelled"), lesson("l3", null, "offered")] });
    expect(bookingSteps(b, "USD").map((s) => [s.key, s.state])).toEqual([
      ["new", "done"],
      ["offered", "done"],
      ["confirmed", "now"],
      ["lesson-l1", "todo"],
      ["paid", "todo"],
    ]);
    clean(b);
  });

  test("cancelled: only New is done, none now", () => {
    const b = build({ slots: [lesson("l1", "2027-01-14", "cancelled"), lesson("l2", "2027-01-15", "cancelled")] });
    expect(bookingSteps(b, "USD").map((s) => [s.key, s.state])).toEqual([
      ["new", "done"],
      ["offered", "todo"],
      ["confirmed", "todo"],
      ["paid", "todo"],
    ]);
    clean(b);
  });

  test("all paid: every step done, none now", () => {
    const b = build({ slots: [lesson("l1", "2027-01-14", "paid")] });
    expect(bookingSteps(b, "USD").map((s) => s.state)).toEqual(["done", "done", "done", "done", "done"]);
    expect(bookingSteps(b, "USD").at(-1)?.sub).toBe("paid");
  });
});

describe("commission in the steps", () => {
  const BOOK: InstructorBook = { default_percent: 20, instructors: [{ id: "giorgi", name: "Giorgi", percent: null, sample: false, whatsapp: null, google: null, their_calendar: null }] };
  const handed = (id: string, date: string, way: "out" | "in", instructor: string, settled?: string, status: LessonStatus = "booked"): Lesson => ({
    ...lesson(id, date, status),
    guests: ["g1", "g2"],
    handoff: { way, instructor, percent: 20, ...(settled === undefined ? {} : { settled }) },
  });

  test("handed out: lessons say who teaches, then a Commission step with what is owed to you", () => {
    const b = build({ slots: [lesson("l1", "2027-01-14"), handed("l2", "2027-01-15", "out", "giorgi")] });
    const steps = bookingSteps(b, "USD", BOOK);
    expect(steps.map((s) => [s.label, s.sub, s.kind])).toEqual([
      ["New", "", "step"],
      ["Offered", "", "step"],
      ["Confirmed", "", "step"],
      ["Thu 14", "you teach", "lesson"],
      ["Fri 15", "Giorgi", "lesson"],
      ["Paid", "$250 due", "paid"],
      ["Commission", "+$28", "commission"],
    ]);
    expect(steps.at(-1)).toMatchObject({ key: "commission", state: "todo", tone: "owed" });
    expect(steps.slice(3, 5).map((s) => s.time)).toEqual(["10:00", "10:00"]);
  });

  test("sent to you: you teach, and what you owe in orange", () => {
    const b = build({ slots: [handed("l1", "2027-01-20", "in", "nika"), handed("l2", "2027-01-21", "in", "nika")] });
    const steps = bookingSteps(b, "USD", BOOK);
    expect(steps.slice(3, 5).map((s) => s.sub)).toEqual(["you teach", "you teach"]);
    expect(steps.at(-1)).toMatchObject({ sub: "\u2212$56", tone: "owe", kind: "commission" });
  });

  test("Paid and Commission are in settings.md's currency", () => {
    const b = build({ slots: [lesson("l1", "2027-01-14"), handed("l2", "2027-01-15", "out", "giorgi")] });
    expect(bookingSteps(b, "GEL", BOOK).slice(-2).map((s) => s.sub)).toEqual(["250 GEL due", "+28 GEL"]);
  });

  test("an instructor missing from the book shows the id; with no book too", () => {
    const b = build({ slots: [handed("l1", "2027-01-15", "out", "luka")] });
    expect(bookingSteps(b, "USD", BOOK)[3].sub).toBe("luka");
    expect(bookingSteps(b, "USD")[3].sub).toBe("luka");
  });

  test("all settled: the step is done and says settled", () => {
    const b = build({ slots: [handed("l1", "2027-01-14", "out", "giorgi", "2027-01-16", "paid")] });
    const last = bookingSteps(b, "USD", BOOK).at(-1)!;
    expect(last).toMatchObject({ key: "commission", sub: "settled", state: "done", kind: "commission" });
    expect(last.tone).toBeUndefined();
  });

  test("Paid done but commission open: the commission step is now", () => {
    const b = build({ slots: [handed("l1", "2027-01-14", "out", "giorgi", undefined, "paid")] });
    expect(bookingSteps(b, "USD", BOOK).map((s) => s.state)).toEqual(["done", "done", "done", "done", "done", "now"]);
  });

  test("only a cancelled lesson is handed: no Commission step, and lesson subs stay times", () => {
    const b = build({ slots: [lesson("l1", "2027-01-14"), handed("l2", "2027-01-15", "out", "giorgi", undefined, "cancelled")] });
    const steps = bookingSteps(b, "USD", BOOK);
    expect(steps.some((s) => s.kind === "commission")).toBe(false);
    expect(steps[3].sub).toBe("10:00");
  });
});

describe("handChips", () => {
  const BOOK: InstructorBook = { default_percent: 20, instructors: [{ id: "giorgi", name: "Giorgi", percent: null, sample: false, whatsapp: null, google: null, their_calendar: null }, { id: "nika", name: "Nika", percent: null, sample: false, whatsapp: null, google: null, their_calendar: null }] };
  const h = (way: "out" | "in", instructor: string) => ({ handoff: { way, instructor, percent: 20 } });

  test("lessons handed out count per instructor; a client sent to you names who sent it; cancelled ones never count", () => {
    const b = build({
      slots: [
        { ...lesson("l1", "2027-01-14"), ...h("out", "giorgi") },
        { ...lesson("l2", "2027-01-15"), ...h("out", "giorgi") },
        { ...lesson("l3", "2027-01-16"), ...h("in", "nika") },
        { ...lesson("l4", "2027-01-17"), ...h("in", "nika") },
        { ...lesson("l5", "2027-01-18", "cancelled"), ...h("out", "luka") },
        lesson("l6", "2027-01-19"),
      ],
    });
    expect(handChips(b, BOOK)).toEqual([
      { kind: "hand", id: "giorgi", text: "2 to Giorgi" },
      { kind: "from", id: "nika", text: "from Nika" },
    ]);
    expect(handChips(build({ slots: [lesson("l1", "2027-01-14")] }), BOOK)).toEqual([]);
  });
});
