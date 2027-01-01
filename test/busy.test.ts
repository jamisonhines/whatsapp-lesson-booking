import { describe, expect, test } from "vitest";
import { calendarBlocks } from "../src/busy";
import { calendarDays, daySlots } from "../src/free";
import type { OtherEvent } from "../src/connector";
import { FRIEND_RULES, TEST_RULES } from "./helpers/rules";

const S = { busyCalendars: ["primary"], allDayBlocks: ["primary"], blockedCalendars: [], timeZone: "Asia/Dubai" };
const FROM = "2026-12-29";
const TO = "2027-01-05";
const allDay = (title: string, start: string, end: string): OtherEvent => ({ title, allDay: true, start, end, busy: false, myAnswer: "none", ours: false });
/** Dubai is UTC+4: "11:00" there is 07:00Z. */
const timed = (from: string, to: string, o: Partial<OtherEvent> = {}): OtherEvent => ({ title: "Dentist", allDay: false, start: `2026-12-30T${from}:00Z`, end: `2026-12-30T${to}:00Z`, busy: true, myAnswer: "none", ours: false, ...o });
const on = (calendarId: string, ...events: OtherEvent[]) => [{ calendarId, events }];
const starts = (out: { from: string | null }[]) => out.map((d) => d.from);

describe("calendarBlocks", () => {
  test("the Laax trip: all-day, free (transparent), 30 Dec to 4 Jan end-exclusive, on primary: every day from 30 Dec to 3 Jan is busy", () => {
    const out = calendarBlocks(on("primary", allDay("Mia's trip with Fam in Laax", "2026-12-30", "2027-01-04")), S, FROM, TO);
    expect(out.map((d) => d.date)).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]);
    expect(out[0]).toEqual({ date: "2026-12-30", from: null, to: null, what: "busy: Mia's trip with Fam in Laax", kind: "busy", title: "Mia's trip with Fam in Laax" });
  });
  test("a long all-day event is cut to the days asked for", () => {
    const out = calendarBlocks(on("primary", allDay("Season", "2026-12-01", "2027-04-01")), S, FROM, TO);
    expect([out[0].date, out.at(-1)!.date, out.length]).toEqual([FROM, TO, 8]);
  });
  test("an all-day event on a calendar not in all_day_blocks blocks nothing", () => {
    expect(calendarBlocks(on("life", allDay("Holiday", "2026-12-30", "2026-12-31")), { ...S, busyCalendars: ["primary", "life"] }, FROM, TO)).toEqual([]);
  });
  /** What each usual start of 30 Dec is, with these blocks. */
  const day = (blocks: ReturnType<typeof calendarBlocks>, rules = TEST_RULES) => daySlots([], blocks, "2026-12-30", "2026-12-30", rules).slots.map((s) => `${s.start} ${s.state}`);
  test("a timed busy event keeps its own hours, and takes the starts it overlaps", () => {
    const early = calendarBlocks(on("primary", timed("07:00", "07:30")), S, FROM, TO);
    expect(early).toEqual([{ date: "2026-12-30", from: "11:00", to: "11:30", what: "busy: Dentist", kind: "busy", title: "Dentist" }]);
    expect(day(early)).toEqual(["10:00 off", "12:00 free", "15:00 free"]);
    expect(day(calendarBlocks(on("primary", timed("09:30", "11:30")), S, FROM, TO))).toEqual(["10:00 free", "12:00 off", "15:00 off"]);
  });
  test("a timed event over midnight, over whole days, and one with no length", () => {
    const hours = (start: string, end: string, from = FROM, to = TO) => calendarBlocks(on("primary", timed("", "", { start, end })), S, from, to).map((b) => [b.date, b.from, b.to]);
    // 22:00 on the 30th to 02:00 on the 31st, his clock.
    expect(hours("2026-12-30T18:00:00Z", "2026-12-30T22:00:00Z")).toEqual([["2026-12-30", "22:00", "00:00"], ["2026-12-31", "00:00", "02:00"]]);
    // Ends at midnight: nothing on the next day.
    expect(hours("2026-12-30T18:00:00Z", "2026-12-30T20:00:00Z")).toEqual([["2026-12-30", "22:00", "00:00"]]);
    // Begun before the days asked for, over after them.
    expect(hours("2026-12-28T06:00:00Z", "2027-01-02T06:00:00Z", "2026-12-30", "2026-12-31")).toEqual([["2026-12-30", "00:00", "00:00"], ["2026-12-31", "00:00", "00:00"]]);
    expect(hours("2026-12-30T07:00:00Z", "2026-12-30T07:00:00Z")).toEqual([["2026-12-30", "11:00", "11:01"]]);
    expect(day(calendarBlocks(on("primary", timed("", "", { start: "2026-12-29T18:00:00Z", end: "2026-12-30T07:00:00Z" })), S, FROM, TO))).toEqual(["10:00 off", "12:00 free", "15:00 free"]);
  });
  test("a lesson that ends at midnight or after it: its busy time is not free", () => {
    for (const [start, rest] of [["22:00", ["20:00", "22:00"]], ["23:00", ["20:00", "23:00"]]] as const) {
      const late = { ...TEST_RULES, starts: [...rest] };
      // 22:00 (23:00) to half an hour later in Dubai.
      const blocks = calendarBlocks(on("primary", start === "22:00" ? timed("18:00", "18:30") : timed("19:00", "19:30")), S, FROM, TO);
      expect(starts(blocks)).toEqual([start]);
      const { slots } = daySlots([], blocks, "2026-12-30", "2026-12-30", late);
      expect(slots.map((s) => [s.start, s.state])).toEqual([["20:00", "free"], [start, "off"]]);
      expect(calendarDays([], blocks, "2026-12-30", "2026-12-30", late).days[0]!.slots.map((s) => s.color)).toEqual(["free", "away"]);
    }
  });
  test("another table's starts and length: the same event takes other starts", () => {
    expect(day(calendarBlocks(on("primary", timed("09:00", "09:30")), S, FROM, TO), FRIEND_RULES)).toEqual(["10:00 free", "12:30 off", "14:30 free"]);
    // 60-minute lessons at 10:00 and 11:00: an event at 11:15 takes only the 11:00 start.
    expect(day(calendarBlocks(on("primary", timed("07:15", "07:30")), S, FROM, TO), { ...TEST_RULES, lessonMinutes: 60, starts: ["10:00", "11:00"] })).toEqual(["10:00 free", "11:00 off"]);
  });
  test("an event that only touches a slot's edge does not block it", () => {
    expect(day(calendarBlocks(on("primary", timed("10:00", "11:00")), S, FROM, TO))).toEqual(["10:00 free", "12:00 free", "15:00 free"]);
  });
  test("timed and transparent: not busy; declined: skipped; unanswered invite: busy; ours (lessons_app): skipped", () => {
    expect(calendarBlocks(on("primary", timed("07:00", "07:30", { busy: false })), S, FROM, TO)).toEqual([]);
    expect(calendarBlocks(on("primary", timed("07:00", "07:30", { myAnswer: "declined" })), S, FROM, TO)).toEqual([]);
    expect(calendarBlocks(on("primary", timed("07:00", "07:30", { myAnswer: "needsAction" })), S, FROM, TO)).toHaveLength(1);
    expect(calendarBlocks(on("primary", timed("07:00", "07:30", { ours: true })), S, FROM, TO)).toEqual([]);
  });
  test("a declined or our own all-day event blocks nothing", () => {
    const e = allDay("Trip", "2026-12-30", "2026-12-31");
    expect(calendarBlocks(on("primary", { ...e, myAnswer: "declined" }, { ...e, ours: true }), S, FROM, TO)).toEqual([]);
  });
  test("a timed event on a calendar not in busy_calendars blocks nothing", () => {
    expect(calendarBlocks(on("trips", timed("07:00", "07:30")), { ...S, allDayBlocks: ["primary", "trips"] }, FROM, TO)).toEqual([]);
  });
  test("the same event on two calendars is one reason", () => {
    const e = timed("07:00", "07:30");
    const out = calendarBlocks([...on("primary", e), ...on("life", e)], { ...S, busyCalendars: ["primary", "life"] }, FROM, TO);
    expect(out).toHaveLength(1);
  });
  test("an event with no title says so", () => {
    expect(calendarBlocks(on("primary", timed("07:00", "07:30", { title: "" })), S, FROM, TO)[0]).toMatchObject({ what: "busy: (no title)", kind: "busy", title: "(no title)" });
  });
  const NOLES = "noles@group.calendar.google.com";
  test("No lessons: a repeating all-day Weekend event (Free) blocks each of its days", () => {
    expect(calendarBlocks(on(NOLES, allDay("Weekend", "2027-01-02", "2027-01-04")), { ...S, blockedCalendars: [NOLES] }, FROM, TO)).toEqual([
      { date: "2027-01-02", from: null, to: null, what: "Blocked: Weekend", kind: "blocked", title: "Weekend" },
      { date: "2027-01-03", from: null, to: null, what: "Blocked: Weekend", kind: "blocked", title: "Weekend" },
    ]);
  });
  test("No lessons: a timed event marked Free still blocks its hours", () => {
    const out = calendarBlocks(on(NOLES, timed("07:00", "09:00", { title: "School pickup", busy: false })), { ...S, blockedCalendars: [NOLES] }, FROM, TO);
    expect(out.map((b) => [b.from, b.what])).toEqual([["11:00", "Blocked: School pickup"]]);
  });
  test("a calendar in blocked_calendars and busy_calendars counts as days off only", () => {
    const out = calendarBlocks(on(NOLES, timed("07:00", "07:30")), { ...S, busyCalendars: ["primary", NOLES], blockedCalendars: [NOLES] }, FROM, TO);
    expect(out.map((b) => b.kind)).toEqual(["blocked"]);
  });
});
