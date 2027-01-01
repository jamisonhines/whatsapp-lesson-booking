import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { eventFor, frozen, inWindow, markerOf, MARKER, WINDOW_AHEAD_DAYS, WINDOW_BACK_DAYS, wanted, whyNot } from "../src/lesson-event";
import { listBookings } from "../src/store";
import { addDays } from "../src/tz";
import { pb, TEST_RULES } from "./helpers/rules";

const PLACE = { name: "Alex", place: "Zermatt", timeZone: "Asia/Dubai" };
const TODAY = "2026-12-24";
const ID = "tom-brandt-2027-01";
const NONE: ReadonlySet<string> = new Set();
const id = (x: string) => x;

const TOM = { id: "g1", name: "Tom Brandt", whatsapp: null, level: "beginner" };
const NINO = { id: "g2", name: "Nino", whatsapp: null, level: null };
const LESSON = { id: "l1", date: "2027-01-22", start: "10:00", status: "booked", sport: "snowboard", guests: ["g1", "g2"], meeting_point: "Gondola 1", base: 90 };

/** A booking of Tom's with one lesson; `lesson` overrides its fields (undefined drops one). */
const booking = (lesson: Record<string, unknown> = {}, extra = "", guests: unknown[] = [TOM, NINO]) =>
  pb(ID, `---\nformat: 2\nclient: "Tom Brandt"\nwhatsapp: null\nsport: "snowboard"\nguests: ${JSON.stringify(guests)}\nslots: ${JSON.stringify([{ ...LESSON, ...lesson }])}\n${extra}---\n\n## Notes\n\n- a private note\n`);

const why = (b: ReturnType<typeof booking>) => whyNot(b, b.slots[0], TODAY, NONE, id);

describe("eventFor", () => {
  test("the event says sport, people and meeting point, and nothing private", () => {
    const b = booking();
    expect(eventFor(b, b.slots[0], PLACE, TEST_RULES.lessonMinutes)).toEqual({
      marker: "tom-brandt-2027-01/l1",
      title: "Snowboard lesson: Tom Brandt +1",
      startUtc: "2027-01-22T06:00:00Z",
      endUtc: "2027-01-22T08:00:00Z",
      timeZone: "Asia/Dubai",
      location: "Gondola 1",
      description: "Snowboard lesson\nWith: Tom Brandt, Nino\nMeeting point: Gondola 1\nLift pass and rental not included.",
    });
    const { marker, ...shown } = eventFor(b, b.slots[0], PLACE, TEST_RULES.lessonMinutes);
    const all = JSON.stringify(shown);
    for (const secret of ["90", "$", "level", "beginner", "commission", "private note", ID]) expect(all).not.toContain(secret);
    expect(marker).toBe(markerOf(ID, "l1"));
  });

  test("the event lasts the lesson's minutes from settings.md: 60 minutes ends one hour after the start", () => {
    const b = booking();
    expect(eventFor(b, b.slots[0], PLACE, 60)).toMatchObject({ startUtc: "2027-01-22T06:00:00Z", endUtc: "2027-01-22T07:00:00Z" });
    expect(eventFor(b, b.slots[0], PLACE, 90).endUtc).toBe("2027-01-22T07:30:00Z");
  });

  test("its own length wins, also past midnight", () => {
    const own = (over: Record<string, unknown>) => { const b = booking(over); return eventFor(b, b.slots[0], PLACE, 120); };
    expect(own({ start: "10:30", minutes: 150 })).toMatchObject({ startUtc: "2027-01-22T06:30:00Z", endUtc: "2027-01-22T09:00:00Z" });
    expect(own({ start: "23:00", minutes: 90 })).toMatchObject({ startUtc: "2027-01-22T19:00:00Z", endUtc: "2027-01-22T20:30:00Z" });
  });

  test("one person, no meeting point: title has no +n, location is the place, no meeting line", () => {
    const b = booking({ sport: "ski", guests: ["g1"], meeting_point: undefined });
    expect(eventFor(b, b.slots[0], PLACE, TEST_RULES.lessonMinutes)).toMatchObject({
      title: "Ski lesson: Tom Brandt",
      location: "Zermatt",
      description: "Ski lesson\nWith: Tom Brandt\nLift pass and rental not included.",
    });
  });

  test("no place either: location null", () => {
    const b = booking({ meeting_point: undefined });
    expect(eventFor(b, b.slots[0], { ...PLACE, place: null }, TEST_RULES.lessonMinutes).location).toBeNull();
  });

  test("a person taken off the booking is still named on their lesson", () => {
    const b = booking({ status: "done" }, `past_guests: ${JSON.stringify([{ id: "g2", name: "Nino", whatsapp: null }])}\n`, [TOM]);
    expect(eventFor(b, b.slots[0], PLACE, TEST_RULES.lessonMinutes).title).toBe("Snowboard lesson: Tom Brandt +1");
  });

  test("a lesson with nobody on it uses the client", () => {
    const b = booking({ guests: [] });
    const event = eventFor(b, b.slots[0], PLACE, TEST_RULES.lessonMinutes);
    expect(event.title).toBe("Snowboard lesson: Tom Brandt");
    expect(event.description).toContain("With: Tom Brandt\n");
  });
});

describe("wanted and whyNot", () => {
  test.each([
    ["booked", true],
    ["done", true],
    ["paid", true],
    ["offered", false],
    ["requested", false],
    ["cancelled", false],
  ])("status %s wanted: %s", (status, expected) => {
    const b = booking({ status });
    expect(wanted(b, b.slots[0], TODAY, NONE)).toBe(expected);
    expect(why(b) === null).toBe(expected);
  });

  test("offered with an invite sent is wanted", () => {
    const b = booking({ status: "offered" });
    const invited = new Set(["tom-brandt-2027-01/l1"]);
    expect(wanted(b, b.slots[0], TODAY, invited)).toBe(true);
    expect(whyNot(b, b.slots[0], TODAY, invited, id)).toBeNull();
  });

  test("an invite does not make a requested or cancelled lesson wanted", () => {
    for (const status of ["requested", "cancelled"]) {
      const b = booking({ status });
      expect(wanted(b, b.slots[0], TODAY, new Set([markerOf(ID, "l1")]))).toBe(false);
    }
  });

  test("handed out: not wanted, and says who teaches it", () => {
    const out = booking({ handoff: { way: "out", instructor: "nika", percent: 20 } });
    expect(wanted(out, out.slots[0], TODAY, NONE)).toBe(false);
    expect(whyNot(out, out.slots[0], TODAY, NONE, () => "Nika")).toBe("Nika teaches this one: not in your calendar");
  });

  test("handed in (you teach): wanted", () => {
    const b = booking({ handoff: { way: "in", instructor: "nika", percent: 20 } });
    expect(wanted(b, b.slots[0], TODAY, NONE)).toBe(true);
    expect(why(b)).toBeNull();
  });

  test("sample: never wanted", () => {
    const sample = booking({}, "sample: true\n");
    expect(wanted(sample, sample.slots[0], TODAY, new Set([markerOf(ID, "l1")]))).toBe(false);
    expect(why(sample)).toBe("Sample booking: never in your calendar");
  });

  test("window: 60 days back and 400 ahead are in, 61 and 401 are out", () => {
    expect([WINDOW_BACK_DAYS, WINDOW_AHEAD_DAYS]).toEqual([60, 400]);
    expect(inWindow(addDays(TODAY, -60), TODAY)).toBe(true);
    expect(inWindow(addDays(TODAY, -61), TODAY)).toBe(false);
    expect(inWindow(addDays(TODAY, 400), TODAY)).toBe(true);
    expect(inWindow(addDays(TODAY, 401), TODAY)).toBe(false);
  });

  test("whyNot words", () => {
    for (const status of ["requested", "offered"]) expect(why(booking({ status }))).toBe("Goes in your calendar once it's booked");
    expect(why(booking({ status: "cancelled" }))).toBe("Cancelled: not in your calendar");
    expect(why(booking({ status: "requested", date: null }))).toBe("Set the date and time first");
    expect(why(booking({ status: "requested", start: null }))).toBe("Set the date and time first");
    const far = booking({ date: addDays(TODAY, 401) });
    expect(wanted(far, far.slots[0], TODAY, NONE)).toBe(false);
    expect(why(far)).toBe("Too far from today for the calendar (60 days back to 400 ahead)");
    expect(why(booking({ status: "nonsense" }))).toBe("This booking file has a problem: the calendar waits until it is fixed");
  });
});

describe("frozen", () => {
  test("unreadable top, old format, or a lesson problem; a number with no country code is not", () => {
    expect(frozen(booking())).toBe(false);
    const broken = pb(ID, "---\nclient: [\n---\n");
    expect(broken.unreadable).toBe(true);
    expect(frozen(broken)).toBe(true);
    const old = pb(ID, '---\nclient: "Tom Brandt"\nsport: "ski"\npeople: 1\nlessons: 1\nstatus: "new"\n---\n');
    expect(old.legacy).toBe(true);
    expect(frozen(old)).toBe(true);
    expect(frozen(booking({ date: "22 January" }))).toBe(true);
    const noCode = booking({}, "", [TOM, { ...NINO, whatsapp: "599 12 34 56" }]);
    expect(noCode.problems.join(" ")).toContain("country code");
    expect(noCode.unreadable).toBe(false);
    expect(frozen(noCode)).toBe(false);
  });

  test("a file the store can't open at all is unreadable", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lesson-event-"));
    try {
      // A folder with a booking's name: reading it as a file fails.
      await mkdir(join(dir, `${ID}.md`));
      const [b] = await listBookings(dir, TEST_RULES);
      expect(b.unreadable).toBe(true);
      expect(frozen(b)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

test("a marker the calendar could not give back means no event, with the reason", () => {
  const b = booking({ id: "x1" });
  expect(wanted(b, b.slots[0], TODAY, NONE)).toBe(false);
  expect(why(b)).toBe("This booking's file name or lesson id can't be used in the calendar: rename it first");
  expect(MARKER.test(markerOf(ID, "l1"))).toBe(true);
  expect(MARKER.test(markerOf("Tom-2027-01", "l1"))).toBe(false);
});
