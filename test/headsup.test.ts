import { describe, expect, test } from "vitest";
import { type Booking } from "../src/booking";
import type { CalBlock } from "../src/busy";
import type { DayOff } from "../src/daysoff";
import { fillHeadsUp, headsUpText, type HeadsUpCalendar, type HeadsUpLine } from "../src/headsup";
import { pb, TEST_RULES } from "./helpers/rules";

type Slot = { date?: string | null; start?: string | null; minutes?: number; status?: string; base?: number; handoff?: { way: "out" | "in"; instructor: string; percent: number } };

/** A real booking with one person; slot ids l1, l2, ... Dates and starts default to Tue 12 Jan 2027 at 10:00. */
function booking(id: string, client: string, slots: Slot[], o: { sample?: boolean; whatsapp?: string; note?: string } = {}): Booking {
  const lessons = slots.map((s, i) => ({
    id: `l${i + 1}`,
    date: s.date === undefined ? "2027-01-12" : s.date,
    start: s.start === undefined ? "10:00" : s.start,
    ...(s.minutes === undefined ? {} : { minutes: s.minutes }),
    status: s.status ?? "requested",
    sport: "ski",
    guests: ["g1"],
    ...(s.handoff ? { handoff: s.handoff } : {}),
    ...(s.base === undefined ? {} : { base: s.base }),
  }));
  const guests = [{ id: "g1", name: client, whatsapp: o.whatsapp ?? null, level: null }];
  return pb(
    id,
    `---\nformat: 2\nclient: "${client}"\nwhatsapp: ${JSON.stringify(o.whatsapp ?? null)}\nsport: "ski"\nguests: ${JSON.stringify(guests)}\nslots: ${JSON.stringify(lessons)}\nsample: ${o.sample ?? false}\n---\n${o.note === undefined ? "" : `\n## Notes\n\n- 2026-12-17: ${o.note}\n`}`,
  );
}

const block = (o: Partial<CalBlock> = {}): CalBlock => ({ date: "2027-01-12", from: null, to: null, what: "Blocked: Weekend", kind: "blocked", title: "Weekend", ...o });
const NO_CAL: HeadsUpCalendar = null;
const cal = (blocks: CalBlock[] = [], unchecked = false): HeadsUpCalendar => ({ blocks, unchecked });
const off = (o: Partial<DayOff> = {}): DayOff => ({ date: "2027-01-12", from: null, to: null, what: "family day", ...o });

const me = (slot: Slot = {}) => booking("me-2026-12", "Me Client", [slot]);
const pavel = () => booking("pavel-2026-12", "Pavel", [{}]);
const lena = (extra: Slot[] = [{ date: "2027-01-13" }, { date: "2027-01-14" }]) =>
  booking(
    "lena-2026-12",
    "Lena Fischer",
    [{ start: "15:00" }, ...extra].map((s) => ({ status: "offered", ...s })),
  );

describe("fillHeadsUp", () => {
  test("the spec's example: Pavel at the same time, Lena the same day with her 3 lessons", () => {
    const rows = [me(), lena(), pavel()];
    fillHeadsUp(rows, [], NO_CAL, TEST_RULES.lessonMinutes);
    expect(rows[0].headsUp.l1).toEqual([
      { kind: "same-time", text: "Pavel, 10:00 (1 lesson, requested)", bookingId: "pavel-2026-12" },
      { kind: "same-day", text: "Lena Fischer, 15:00 (3 lessons, offered)", bookingId: "lena-2026-12" },
    ]);
    expect(rows[2].headsUp.l1[0]).toEqual({ kind: "same-time", text: "Me Client, 10:00 (1 lesson, requested)", bookingId: "me-2026-12" });
  });

  test("the lesson count leaves out cancelled lessons", () => {
    const rows = [me(), lena([{ date: "2027-01-13", status: "cancelled" }, { date: "2027-01-14" }])];
    fillHeadsUp(rows, [], NO_CAL, TEST_RULES.lessonMinutes);
    expect(rows[0].headsUp.l1.map((l) => l.text)).toEqual(["Lena Fischer, 15:00 (2 lessons, offered)"]);
  });

  test("samples get no list and never count", () => {
    const rows = [me(), booking("s-2026-12", "Sample", [{}], { sample: true })];
    fillHeadsUp(rows, [off()], cal([block()]), TEST_RULES.lessonMinutes);
    expect(rows[1].headsUp).toEqual({});
    expect(rows[0].headsUp.l1.map((l) => l.kind)).toEqual(["blocked", "blocked"]);
  });

  test("a handed-out lesson gets no list and never counts; a handed-in one counts", () => {
    const rows = [
      me(),
      booking("out-2026-12", "Out", [{ handoff: { way: "out", instructor: "giorgi", percent: 20 } }]),
      booking("in-2026-12", "In", [{ handoff: { way: "in", instructor: "giorgi", percent: 20 } }]),
    ];
    fillHeadsUp(rows, [], NO_CAL, TEST_RULES.lessonMinutes);
    expect(rows[1].headsUp).toEqual({});
    expect(rows[0].headsUp.l1.map((l) => l.bookingId)).toEqual(["in-2026-12"]);
    expect(rows[2].headsUp.l1.map((l) => l.bookingId)).toEqual(["me-2026-12"]);
  });

  test("a cancelled lesson gets no list", () => {
    const rows = [me({ status: "cancelled" }), pavel()];
    fillHeadsUp(rows, [off()], NO_CAL, TEST_RULES.lessonMinutes);
    expect(rows[0].headsUp).toEqual({});
    expect(rows[1].headsUp.l1.map((l) => l.kind)).toEqual(["blocked"]);
  });

  test("a lesson with no date gets no list", () => {
    const rows = [me({ date: null }), pavel()];
    fillHeadsUp(rows, [off()], cal([block()], true), TEST_RULES.lessonMinutes);
    expect(rows[0].headsUp).toEqual({});
  });

  test("a date-only lesson: every lesson that day is same day, and another lesson with no time reads time not set", () => {
    const rows = [me({ start: null }), booking("nt-2026-12", "No Time", [{ start: null }]), pavel()];
    fillHeadsUp(rows, [], NO_CAL, TEST_RULES.lessonMinutes);
    expect(rows[0].headsUp.l1).toEqual([
      { kind: "same-day", text: "Pavel, 10:00 (1 lesson, requested)", bookingId: "pavel-2026-12" },
      { kind: "same-day", text: "No Time, time not set (1 lesson, requested)", bookingId: "nt-2026-12" },
    ]);
  });

  test("blocked: the Weekend event and a days-off line", () => {
    const rows = [booking("me-2026-12", "Me", [{}, { start: "12:00" }])];
    fillHeadsUp(rows, [off({ from: "09:00", to: "11:00", what: "doctor" })], cal(), TEST_RULES.lessonMinutes);
    expect(rows[0].headsUp).toEqual({ l1: [{ kind: "blocked", text: "doctor, 09:00 to 11:00" }] });
    fillHeadsUp(rows, [], cal([block()]), TEST_RULES.lessonMinutes);
    expect(rows[0].headsUp.l2).toEqual([{ kind: "blocked", text: "Weekend" }]);
  });

  test("a lesson with its own length: whoever it overlaps is at the same time, with its hours", () => {
    const rows = [me({ start: "12:00" }), booking("own-2026-12", "Own", [{ start: "10:30", minutes: 150 }]), booking("late-2026-12", "Late", [{ start: "15:00" }])];
    fillHeadsUp(rows, [], NO_CAL, TEST_RULES.lessonMinutes);
    expect(rows[0].headsUp.l1.map((l) => [l.kind, l.text])).toEqual([["same-time", "Own, 10:30 to 13:00 (1 lesson, requested)"], ["same-day", "Late, 15:00 (1 lesson, requested)"]]);
    expect(rows[1].headsUp.l1.map((l) => l.kind)).toEqual(["same-time", "same-day"]);
  });

  test("a calendar event's own hours count against the lesson's, at any time of day", () => {
    const early = (from: string, to: string) => {
      const rows = [me({ start: "07:00", minutes: 60 })];
      fillHeadsUp(rows, [], cal([block({ from, to, title: "School run" })]), TEST_RULES.lessonMinutes);
      return rows[0].headsUp.l1?.map((l) => l.text) ?? [];
    };
    for (const [from, to] of [["07:00", "07:30"], ["06:30", "07:15"], ["07:45", "00:00"]]) expect(early(from, to)).toEqual(["School run"]);
    for (const [from, to] of [["06:00", "07:00"], ["08:00", "09:00"]]) expect(early(from, to)).toEqual([]);
  });

  test("60-minute lessons: one at 10:00 and one at 11:00 are not Same time, and a day off from 11:00 does not block the 10:00 lesson", () => {
    const rows = [booking("me-2026-12", "Me", [{}]), booking("other-2026-12", "Other", [{ start: "11:00" }])];
    fillHeadsUp(rows, [off({ from: "11:00", to: "12:00", what: "doctor" })], cal(), 60);
    expect(rows[0].headsUp.l1).toEqual([{ kind: "same-day", text: "Other, 11:00 (1 lesson, requested)", bookingId: "other-2026-12" }]);
    // At 120 minutes the 10:00 lesson runs into the doctor.
    fillHeadsUp(rows, [off({ from: "11:00", to: "12:00", what: "doctor" })], cal(), 120);
    expect(rows[0].headsUp.l1).toContainEqual({ kind: "blocked", text: "doctor, 11:00 to 12:00" });
  });

  test("a calendar block at a time counts only at that start, and the same text shows once", () => {
    const rows = [booking("me-2026-12", "Me", [{}, { start: "12:00" }, { start: null }])];
    const timed = block({ from: "10:00", to: "12:00", title: "Dentist" });
    fillHeadsUp(rows, [off({ what: "Dentist" })], cal([timed, block({ date: "2027-01-13" })]), TEST_RULES.lessonMinutes);
    for (const id of ["l1", "l2", "l3"]) expect(rows[0].headsUp[id]).toEqual([{ kind: "blocked", text: "Dentist" }]);
    fillHeadsUp(rows, [], cal([timed]), TEST_RULES.lessonMinutes);
    expect(Object.keys(rows[0].headsUp)).toEqual(["l1"]);
  });

  test("a busy block (busy_calendars) never makes a heads-up line", () => {
    const rows = [me()];
    fillHeadsUp(rows, [], cal([block({ kind: "busy", what: "busy: Weekend" })], true), TEST_RULES.lessonMinutes);
    expect(rows[0].headsUp).toEqual({});
  });

  test("calendar off (null): only bookings and days-off lines", () => {
    const rows = [me(), pavel()];
    fillHeadsUp(rows, [off()], null, TEST_RULES.lessonMinutes);
    expect(rows[0].headsUp.l1.map((l) => l.kind)).toEqual(["same-time", "blocked"]);
  });

  test("unchecked is added only to a list that has another line", () => {
    const rows = [booking("me-2026-12", "Me", [{}, { date: "2027-01-20" }])];
    fillHeadsUp(rows, [off()], cal([], true), TEST_RULES.lessonMinutes);
    expect(rows[0].headsUp).toEqual({
      l1: [
        { kind: "blocked", text: "family day" },
        { kind: "unchecked", text: "Couldn't check your calendar" },
      ],
    });
  });

  test("the order is same time, same day, blocked, unchecked", () => {
    const rows = [
      me(),
      booking("late-2026-12", "Late", [{ start: null }]),
      booking("three-2026-12", "Three", [{ start: "15:00" }]),
      booking("noon-2026-12", "Noon", [{ start: "12:00" }]),
      pavel(),
    ];
    fillHeadsUp(rows, [off({ from: "11:00", to: "13:00", what: "doctor" })], cal([block()], true), TEST_RULES.lessonMinutes);
    expect(rows[0].headsUp.l1.map((l) => `${l.kind} ${l.text.split(" (")[0]}`)).toEqual([
      "same-time Pavel, 10:00",
      "same-day Noon, 12:00",
      "same-day Three, 15:00",
      "same-day Late, time not set",
      "blocked Weekend",
      "blocked doctor, 11:00 to 13:00",
      "unchecked Couldn't check your calendar",
    ]);
  });

  test("a line about another booking holds no money or number", () => {
    const other = booking("y-2026-12", "Pavel", [{ base: 170 }], { whatsapp: "+999 555 123456", note: "Pays cash at the lift." });
    // The other booking really holds them.
    expect(JSON.stringify(other)).toContain("170");
    expect(JSON.stringify(other)).toContain("Pays cash");
    const rows = [me(), other];
    fillHeadsUp(rows, [], NO_CAL, TEST_RULES.lessonMinutes);
    const json = JSON.stringify(rows[0].headsUp);
    expect(json).toContain("Pavel");
    expect(json).not.toContain("$");
    expect(json).not.toContain("170");
    expect(json).not.toContain("Pays cash");
    expect(json).not.toContain("123456");
    expect(json).not.toContain("999 555");
  });
});

describe("headsUpText", () => {
  test("headsUpText puts the label first", () => {
    const text = (line: HeadsUpLine) => headsUpText(line);
    expect(text({ kind: "same-time", text: "Pavel, 10:00 (1 lesson, requested)" })).toBe("Same time: Pavel, 10:00 (1 lesson, requested)");
    expect(text({ kind: "same-day", text: "Lena, 15:00 (3 lessons, offered)" })).toBe("Same day: Lena, 15:00 (3 lessons, offered)");
    expect(text({ kind: "blocked", text: "Weekend" })).toBe("Blocked: Weekend");
    expect(text({ kind: "unchecked", text: "Couldn't check your calendar" })).toBe("Couldn't check your calendar");
  });
});
