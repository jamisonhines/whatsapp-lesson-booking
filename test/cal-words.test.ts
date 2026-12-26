import { describe, expect, test } from "vitest";
import { calendarLines } from "../src/cal-words";
import type { CalendarView, LessonCal } from "../src/calsync";
import type { Answer } from "../src/connector";
import { pb } from "./helpers/rules";

const NOW = "2027-01-10T12:00:00Z";
const ago = (hours: number) => new Date(Date.parse(NOW) - hours * 3_600_000).toISOString();
const booking = (over: { status?: string; email?: string | null } = {}) =>
  pb(
    "anna-2027-01",
    `---\nformat: 2\nclient: "Anna Berg"\nwhatsapp: null\nemail: ${JSON.stringify(over.email === undefined ? "anna@icloud.com" : over.email)}\nsport: "ski"\nguests: [{"id":"g1","name":"Anna Berg","whatsapp":null,"level":null}]\nslots: [{"id":"l1","date":"2027-01-22","start":"10:00","status":"${over.status ?? "offered"}","sport":"ski","guests":["g1"]}]\n---\n`,
  );
const view = (lesson: LessonCal | null, over: Partial<CalendarView> = {}): CalendarView => ({ on: true, why: null, lastRun: NOW, error: null, confirmHours: 24, lessons: lesson === null ? {} : { "anna-2027-01/l1": lesson }, ...over });
const LINK = "https://calendar.google.com/x";
const invited = (answer: Answer, hours = 3, over: { confirmed?: boolean; email?: string; link?: string | null } = {}): LessonCal => ({
  state: "in",
  link: over.link === undefined ? LINK : over.link,
  guests: [{ email: over.email ?? "anna@icloud.com", answer }],
  invitedAt: ago(hours),
  confirmed: over.confirmed ?? false,
});
const lines = (cal: LessonCal | null, b = booking(), over: Partial<CalendarView> = {}) => calendarLines(view(cal, over), b, b.slots[0], NOW);
const texts = (cal: LessonCal, b = booking()) => lines(cal, b).map((l) => l.text);
const IN = { text: "In your calendar", amber: false, link: LINK };

describe("the state line", () => {
  test("sync off: one quiet line with the reason", () => {
    expect(lines(null, booking(), { on: false, why: "Calendar sync is off (settings.md)" })).toEqual([{ text: "Calendar sync is off (settings.md)", amber: false }]);
  });

  test("off with no reason yet, or a lesson the last run did not see: no line", () => {
    expect(lines(null, booking(), { on: false })).toEqual([]);
    expect(lines(null)).toEqual([]);
  });

  test("in the calendar: 'In your calendar' with the event link, when there is one", () => {
    expect(lines({ state: "in", link: LINK, guests: [], invitedAt: null, confirmed: false })).toEqual([IN]);
    expect(lines({ state: "in", link: null, guests: [], invitedAt: null, confirmed: false })).toEqual([{ text: "In your calendar", amber: false }]);
  });

  test("not wanted: the whyNot words, quiet", () => {
    expect(lines({ state: "none", why: "Goes in your calendar once it's booked" })).toEqual([{ text: "Goes in your calendar once it's booked", amber: false }]);
  });

  test("failed: amber reason and 'Tries again by itself'", () => {
    expect(lines({ state: "failed", why: "Google answered 403." })).toEqual([{ text: "Couldn't put it in your calendar: Google answered 403. Tries again by itself.", amber: true }]);
    expect(lines({ state: "failed", why: "needs access" })[0].text).toBe("Couldn't put it in your calendar: needs access. Tries again by itself.");
  });

  test("frozen: amber, says the file has a problem", () => {
    const why = "This booking file has a problem: the calendar waits until it is fixed";
    expect(lines({ state: "frozen", why, event: null })).toEqual([{ text: why, amber: true }]);
  });

  test("frozen with an event: a quiet second line opens it", () => {
    const why = "This booking file has a problem: the calendar waits until it is fixed";
    expect(lines({ state: "frozen", why, event: { link: LINK } })).toEqual([{ text: why, amber: true }, { text: "Open the event", amber: false, link: LINK }]);
    expect(lines({ state: "frozen", why, event: { link: null } })).toEqual([{ text: why, amber: true }]);
  });

  test("waiting: one quiet line", () => {
    expect(lines({ state: "waiting" })).toEqual([{ text: "Going into your calendar", amber: false }]);
  });
});

describe("the last read of the calendar failed", () => {
  const amber = { text: "Couldn't read your calendar: needs access. Tries again by itself.", amber: true };

  test("an amber line first, then the lesson's lines from the last good run", () => {
    expect(lines(invited("accepted"), booking(), { error: "needs access" })).toEqual([amber, IN, { text: "Anna accepted", amber: false }]);
  });

  test("a lesson the last good run did not see gets the line too; with the sync off it does not", () => {
    expect(lines(null, booking(), { error: "needs access" })).toEqual([amber]);
    expect(lines(null, booking(), { on: false, error: "needs access" })).toEqual([]);
  });
});

describe("the invite", () => {
  test("invited, no answer: 'Invited Anna (anna@icloud.com), no answer yet'", () => {
    expect(lines(invited("needsAction"))).toEqual([IN, { text: "Invited Anna (anna@icloud.com), no answer yet", amber: false }]);
  });

  test("answers: 'Anna accepted', 'Anna said maybe', 'Anna declined' (amber)", () => {
    expect(lines(invited("accepted"))).toEqual([IN, { text: "Anna accepted", amber: false }]);
    expect(lines(invited("tentative"))).toEqual([IN, { text: "Anna said maybe", amber: false }]);
    expect(lines(invited("declined"))).toEqual([IN, { text: "Anna declined", amber: true }]);
  });

  test("the guest with the booking's email wins, whatever its case; else the first guest", () => {
    const two: LessonCal = { state: "in", link: null, guests: [{ email: "tom@x.com", answer: "declined" }, { email: "Anna@iCloud.com", answer: "accepted" }], invitedAt: ago(1), confirmed: false };
    expect(texts(two)).toEqual(["In your calendar", "Anna accepted"]);
  });

  test("offered, invited 26 hours ago, no Yes, confirm_hours 24: amber 'Not confirmed: invited 26 hours ago'", () => {
    expect(lines(invited("needsAction", 26.9)).at(-1)).toEqual({ text: "Not confirmed: invited 26 hours ago", amber: true });
  });

  test("a maybe is no Yes; a Yes clears the flag", () => {
    expect(texts(invited("tentative", 26))).toEqual(["In your calendar", "Anna said maybe", "Not confirmed: invited 26 hours ago"]);
    expect(texts(invited("accepted", 26))).toEqual(["In your calendar", "Anna accepted"]);
  });

  test("an answer Google didn't give never raises the 24 h flag", () => {
    expect(texts(invited("unknown", 90))).toEqual(["In your calendar", "Couldn't read Anna's answer"]);
  });

  test("the flag starts at confirm_hours, and 48 hours and over reads in days", () => {
    expect(texts(invited("needsAction", 24)).at(-1)).toBe("Not confirmed: invited 24 hours ago");
    expect(texts(invited("needsAction", 47)).at(-1)).toBe("Not confirmed: invited 47 hours ago");
    expect(texts(invited("needsAction", 80)).at(-1)).toBe("Not confirmed: invited 3 days ago");
    expect(lines(invited("needsAction", 1), booking(), { confirmHours: 1 }).at(-1)!.text).toBe("Not confirmed: invited 1 hour ago");
  });

  test("offered, invited 3 hours ago: no amber flag", () => {
    expect(lines(invited("needsAction", 3)).some((l) => l.amber)).toBe(false);
  });

  test("booked, confirmed, answer reset to needsAction: 'New time sent; no answer to it yet', not amber", () => {
    expect(lines(invited("needsAction", 90, { confirmed: true }), booking({ status: "booked" }))).toEqual([IN, { text: "New time sent; no answer to it yet", amber: false }]);
  });

  test("booked by hand without a Yes: no deadline flag", () => {
    expect(texts(invited("needsAction", 90), booking({ status: "booked" }))).toEqual(["In your calendar", "Invited Anna (anna@icloud.com), no answer yet"]);
  });

  test("email changed after the invite: 'Invited old@x.com (the booking now says new@x.com)'", () => {
    expect(texts(invited("needsAction", 3, { email: "old@x.com" }), booking({ email: "new@x.com" }))).toEqual(["In your calendar", "Invited old@x.com (the booking now says new@x.com)", "Invited Anna (old@x.com), no answer yet"]);
  });

  test("an answer Google didn't give: 'Couldn't read Anna's answer', never 'no answer yet'", () => {
    const all = texts(invited("unknown"));
    expect(all).toEqual(["In your calendar", "Couldn't read Anna's answer"]);
    expect(all.join(" ")).not.toContain("no answer yet");
  });
});
