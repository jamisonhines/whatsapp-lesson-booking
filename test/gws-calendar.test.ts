// The gws connector against a fake `gws`: a small program in a temp folder that
// notes every call and prints the next canned answer. The real gws never runs.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CalendarConnector } from "../src/connector";
import { gwsConnector } from "../src/gws-calendar";
import type { EventBody } from "../src/lesson-event";
import type { CalendarSettings } from "../src/settings";

const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
fs.appendFileSync(path.join(__dirname, "calls.ndjson"), JSON.stringify({ argv: process.argv.slice(2), env: process.env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR }) + "\\n");
const file = path.join(__dirname, "answers.json");
// Runs side by side take the answers in turn: one reading while another rewrites the file would read half of it.
const lock = path.join(__dirname, "answers.lock");
const pause = new Int32Array(new SharedArrayBuffer(4));
// A lock left behind (a run killed while holding it) must not hang the test: give up after 10 s.
const deadline = Date.now() + 10000;
for (;;) {
  try {
    fs.mkdirSync(lock);
    break;
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    if (Date.now() > deadline) {
      process.stderr.write("fake gws: answers.lock still held after 10 s (a run left it behind?)");
      process.exit(3);
    }
    Atomics.wait(pause, 0, 0, 2);
  }
}
let a;
try {
  const answers = JSON.parse(fs.readFileSync(file, "utf8"));
  a = answers.shift();
  fs.writeFileSync(file, JSON.stringify(answers));
} finally {
  fs.rmdirSync(lock);
}
if (a === undefined) { process.stderr.write("no canned answer left"); process.exit(2); }
if (a && typeof a.fail === "string") {
  if (a.out !== undefined) process.stdout.write(JSON.stringify(a.out));
  process.stderr.write(a.fail);
  process.exit(1);
}
if (a && typeof a.raw === "string") process.stdout.write(a.raw);
else process.stdout.write(JSON.stringify(a));
`;

let dir: string;
let settings: CalendarSettings;
let gws: CalendarConnector;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fake-gws-"));
  const gwsPath = join(dir, "gws");
  writeFileSync(gwsPath, FAKE);
  chmodSync(gwsPath, 0o755);
  settings = { connector: "gws", account: "/tmp/acct", calendarId: "cal@x", busyCalendars: ["primary"], allDayBlocks: ["primary"], blockedCalendars: [], colorId: null, gwsPath };
  gws = gwsConnector(settings);
  answer();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const answer = (...a: unknown[]) => writeFileSync(join(dir, "answers.json"), JSON.stringify(a));
type Call = { argv: string[]; env: string };
const calls = (): Call[] => (existsSync(join(dir, "calls.ndjson")) ? readFileSync(join(dir, "calls.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Call) : []);
const verb = (c: Call) => c.argv.slice(0, 3).join(" ");
const flag = (c: Call, name: string) => JSON.parse(c.argv[c.argv.indexOf(name) + 1]!) as Record<string, any>;
const params = (c: Call) => flag(c, "--params");
const body = (c: Call) => flag(c, "--json");

const mine = (extra: Record<string, string> = {}) => ({ private: { lessons_app: "1", lessons: "tom-brandt-2027-01/l1", ...extra } });
const event = (over: Record<string, unknown> = {}) => ({
  id: "ev1",
  status: "confirmed",
  summary: "Ski lesson: Tom Brandt",
  start: { dateTime: "2027-01-22T10:00:00+04:00", timeZone: "Asia/Dubai" },
  end: { dateTime: "2027-01-22T12:00:00+04:00", timeZone: "Asia/Dubai" },
  extendedProperties: mine(),
  ...over,
});
const lesson: EventBody = {
  marker: "tom-brandt-2027-01/l1",
  title: "Ski lesson: Tom Brandt",
  startUtc: "2027-01-22T06:00:00Z",
  endUtc: "2027-01-22T08:00:00Z",
  timeZone: "Asia/Dubai",
  location: "Base station",
  description: "Ski lesson\nWith: Tom Brandt",
};
const page = (items: unknown[], nextPageToken?: string) => ({ kind: "calendar#events", items, ...(nextPageToken ? { nextPageToken } : {}) });

describe("list", () => {
  test("asks only for marked single events in the window, pages, and drops an item without a readable marker", async () => {
    answer(
      page([event({ id: "a", extendedProperties: { private: { lessons_app: "1", lessons: "a-2027-01/l1" } } }), event({ id: "x", extendedProperties: { private: { lessons_app: "1" } } })], "p2"),
      page([
        event({ id: "b", extendedProperties: { private: { lessons_app: "1", lessons: "b-2027-01/l2" } } }),
        event({ id: "odd", extendedProperties: { private: { lessons_app: "1", lessons: "not a marker" } } }),
        event({ id: "noapp", extendedProperties: { private: { lessons: "c-2027-01/l1" } } }),
        event({ id: "old", status: "cancelled" }),
        { id: "bare" },
      ]),
    );
    const out = await gws.list("2026-10-25T20:00:00Z", "2028-01-28T20:00:00Z");
    expect(out.map((e) => e.marker)).toEqual(["a-2027-01/l1", "b-2027-01/l2"]);
    expect(verb(calls()[0]!)).toBe("calendar events list");
    expect(params(calls()[0]!)).toMatchObject({ calendarId: "cal@x", privateExtendedProperty: "lessons_app=1", singleEvents: true, maxResults: 250, timeMin: "2026-10-25T20:00:00Z", timeMax: "2028-01-28T20:00:00Z" });
    expect(params(calls()[0]!).pageToken).toBeUndefined();
    expect(params(calls()[1]!).pageToken).toBe("p2");
    expect(calls()[0]!.env).toBe("/tmp/acct");
  });

  test("turns Google's shape into ours", async () => {
    answer(page([event({ location: "", description: "d", htmlLink: "https://cal/ev1", extendedProperties: mine({ lessons_invited: "2026-12-24T10:00:00Z", lessons_confirmed: "1" }) })]));
    expect(await gws.list("a", "b")).toEqual([
      { id: "ev1", marker: "tom-brandt-2027-01/l1", title: "Ski lesson: Tom Brandt", startUtc: "2027-01-22T06:00:00Z", endUtc: "2027-01-22T08:00:00Z", location: null, description: "d", link: "https://cal/ev1", guests: [], invitedAt: "2026-12-24T10:00:00Z", confirmed: true },
    ]);
  });

  test("stops after 20 pages", async () => {
    answer(...Array.from({ length: 21 }, () => page([], "more")));
    await expect(gws.list("a", "b")).rejects.toThrow("more events than can be read");
    expect(calls()).toHaveLength(20);
  });

  test("an answer that is not a list of events is an error, not an empty calendar", async () => {
    answer({});
    await expect(gws.list("a", "b")).rejects.toThrow("did not give a list of events");
  });

  test("a calendar that isn't there says which one", async () => {
    answer({ fail: "error[api]: Not Found", out: { error: { code: 404, reason: "notFound" } } });
    await expect(gws.list("a", "b")).rejects.toThrow('can\'t read or write the calendar "cal@x"');
  });
});

describe("create", () => {
  test("writes wall time and zone, both markers, default reminders, color when set, sendUpdates none", async () => {
    answer({ id: "new", htmlLink: "https://cal/new" }, { id: "new2" });
    expect(await gws.create(lesson)).toEqual({ id: "new", link: "https://cal/new" });
    expect(verb(calls()[0]!)).toBe("calendar events insert");
    expect(params(calls()[0]!)).toEqual({ calendarId: "cal@x", sendUpdates: "none" });
    expect(body(calls()[0]!)).toEqual({
      summary: "Ski lesson: Tom Brandt",
      description: "Ski lesson\nWith: Tom Brandt",
      location: "Base station",
      start: { dateTime: "2027-01-22T10:00:00", timeZone: "Asia/Dubai" },
      end: { dateTime: "2027-01-22T12:00:00", timeZone: "Asia/Dubai" },
      extendedProperties: { private: { lessons_app: "1", lessons: "tom-brandt-2027-01/l1" } },
      reminders: { useDefault: true },
    });
    expect(await gwsConnector({ ...settings, colorId: "7" }).create({ ...lesson, location: null })).toEqual({ id: "new2", link: null });
    expect(body(calls()[1]!).colorId).toBe("7");
    expect(body(calls()[1]!)).not.toHaveProperty("location");
  });

  test("a marker that could not be read back is refused and nothing is run", async () => {
    for (const marker of ["Tom-2027-01/l1", "tom-brandt-2027-01/x1"]) await expect(gws.create({ ...lesson, marker })).rejects.toThrow("can't be used in the calendar");
    expect(calls()).toEqual([]);
  });

  test("no id back is an error", async () => {
    answer({});
    await expect(gws.create(lesson)).rejects.toThrow("did not say the event was made");
  });
});

describe("update and remove", () => {
  test("patch only the lesson's own fields, and send sendUpdates all only when notify", async () => {
    const g = event({ attendees: [{ email: "a@x" }] });
    answer(g, g, g, g, g, { raw: "" }, g, { raw: "" });
    expect(await gws.update("ev1", lesson, false)).toBe("updated");
    expect(await gws.update("ev1", { ...lesson, location: null }, true)).toBe("updated");
    expect(await gws.remove("ev1", false)).toBe("removed");
    expect(await gws.remove("ev1", true)).toBe("removed");
    expect(calls().map(verb)).toEqual(["get", "patch", "get", "patch", "get", "delete", "get", "delete"].map((v) => `calendar events ${v}`));
    expect([1, 3, 5, 7].map((i) => params(calls()[i]!))).toEqual(["none", "all", "none", "all"].map((sendUpdates) => ({ calendarId: "cal@x", eventId: "ev1", sendUpdates })));
    expect(body(calls()[1]!)).toEqual({ summary: lesson.title, description: lesson.description, location: "Base station", start: { dateTime: "2027-01-22T10:00:00", timeZone: "Asia/Dubai" }, end: { dateTime: "2027-01-22T12:00:00", timeZone: "Asia/Dubai" } });
    expect(body(calls()[3]!).location).toBe("");
  });

  test("with no guest on the event nothing is emailed, whatever notify says", async () => {
    const alone = event({ attendees: [{ email: "me@x", self: true }] });
    answer(alone, alone, alone, { raw: "" });
    await gws.update("ev1", lesson, true);
    await gws.remove("ev1", true);
    expect([1, 3].map((i) => params(calls()[i]!).sendUpdates)).toEqual(["none", "none"]);
  });

  test("an event that belongs to another lesson is not changed", async () => {
    answer(event({ extendedProperties: { private: { lessons_app: "1", lessons: "other-2027-01/l1" } } }));
    await expect(gws.update("ev1", lesson, false)).rejects.toThrow("That event belongs to another lesson");
    expect(calls().map(verb)).toEqual(["calendar events get"]);
  });

  test("a change Google does not answer with the event is an error", async () => {
    answer(event(), {}, event(), event({ id: "other" }));
    await expect(gws.update("ev1", lesson, false)).rejects.toThrow("did not confirm the change");
    await expect(gws.update("ev1", lesson, false)).rejects.toThrow("did not confirm the change");
  });

  test("an event turned into an all-day one by hand gets its date cleared", async () => {
    answer(event({ start: { date: "2027-01-22" }, end: { date: "2027-01-23" } }), event());
    await gws.update("ev1", lesson, false);
    expect(body(calls()[1]!).start).toEqual({ date: null, dateTime: "2027-01-22T10:00:00", timeZone: "Asia/Dubai" });
  });

  test("a deleted event says gone (404, 410, or kept by Google as cancelled), and nothing is written", async () => {
    answer({ fail: "error[api]: Not Found 404" }, { fail: "error[api]: x", out: { error: { code: 410, reason: "deleted" } } }, event({ status: "cancelled" }), event({ status: "cancelled" }));
    expect(await gws.update("ev1", lesson, true)).toBe("gone");
    expect(await gws.remove("ev1", true)).toBe("gone");
    expect(await gws.update("ev1", lesson, true)).toBe("gone");
    expect(await gws.remove("ev1", true)).toBe("gone");
    expect(calls().map(verb)).toEqual(Array(4).fill("calendar events get"));
  });

  test("gone between the read and the write is gone too", async () => {
    answer(event(), { fail: "Resource has been deleted" }, event(), { fail: "410" });
    expect(await gws.update("ev1", lesson, false)).toBe("gone");
    expect(await gws.remove("ev1", false)).toBe("gone");
  });

  test("an event without the app's marker is never written to", async () => {
    const theirs = event({ extendedProperties: undefined });
    answer(theirs, theirs, theirs, theirs, theirs);
    for (const write of [() => gws.update("ev1", lesson, true), () => gws.remove("ev1", true), () => gws.invite("ev1", "a@b.co", "now"), () => gws.markConfirmed("ev1"), () => gws.get("ev1")]) {
      await expect(write()).rejects.toThrow("not one of the lesson events");
    }
    expect(calls().map(verb)).toEqual(Array(5).fill("calendar events get"));
  });
});

describe("invite and confirm", () => {
  test("invite reads first and skips a guest already there", async () => {
    answer(event({ attendees: [{ email: "Anna@iCloud.com", responseStatus: "accepted" }] }));
    expect(await gws.invite("ev1", "anna@icloud.com", "2026-12-24T10:00:00Z")).toBe("already");
    expect(calls().map(verb)).toEqual(["calendar events get"]);
  });

  test("invite keeps the other guests and their answers, adds the new one, stamps lessons_invited, sendUpdates all", async () => {
    answer(event({ attendees: [{ email: "old@x", responseStatus: "accepted" }], extendedProperties: mine({ lessons_confirmed: "1" }) }), event({ attendees: [{ email: "old@x" }, { email: "Anna@iCloud.com" }] }));
    expect(await gws.invite("ev1", "anna@icloud.com", "2026-12-24T10:00:00Z")).toBe("invited");
    expect(params(calls()[1]!)).toEqual({ calendarId: "cal@x", eventId: "ev1", sendUpdates: "all" });
    expect(body(calls()[1]!)).toEqual({
      attendees: [{ email: "old@x", responseStatus: "accepted" }, { email: "anna@icloud.com" }],
      extendedProperties: mine({ lessons_confirmed: "1", lessons_invited: "2026-12-24T10:00:00Z" }),
    });
  });

  test("an invite Google's answer does not show is not reported as sent", async () => {
    answer(event(), event(), event(), event({ id: "other", attendees: [{ email: "a@b.co" }] }));
    await expect(gws.invite("ev1", "a@b.co", "now")).rejects.toThrow("Google Calendar did not confirm the invite.");
    await expect(gws.invite("ev1", "a@b.co", "now")).rejects.toThrow("Google Calendar did not confirm the invite.");
  });

  test("invite refuses when the first read fails or the event is gone", async () => {
    answer({ fail: "error[api]: 500 backend" }, event({ status: "cancelled" }));
    await expect(gws.invite("ev1", "a@b.co", "now")).rejects.toThrow("Google answered 500");
    await expect(gws.invite("ev1", "a@b.co", "now")).rejects.toThrow("gone");
    expect(calls().map(verb)).toEqual(Array(2).fill("calendar events get"));
  });

  test("markConfirmed keeps the private markers and emails nobody", async () => {
    answer(event({ extendedProperties: mine({ lessons_invited: "then" }) }), event());
    await gws.markConfirmed("ev1");
    expect(params(calls()[1]!).sendUpdates).toBe("none");
    expect(body(calls()[1]!)).toEqual({ extendedProperties: mine({ lessons_invited: "then", lessons_confirmed: "1" }) });
  });

  test("guests leave out the organizer and self; an answer Google doesn't give reads unknown", async () => {
    answer(
      event({
        attendees: [
          { email: "me@x", self: true, responseStatus: "accepted" },
          { email: "boss@x", organizer: true },
          { email: "a@x", responseStatus: "declined" },
          { email: "b@x" },
          { email: "c@x", responseStatus: "whatever" },
          { email: "d@x", responseStatus: "needsAction" },
          { email: "e@x", responseStatus: "tentative" },
        ],
      }),
    );
    const e = await gws.get("ev1");
    expect(e !== "gone" && e.guests).toEqual([
      { email: "a@x", answer: "declined" },
      { email: "b@x", answer: "unknown" },
      { email: "c@x", answer: "unknown" },
      { email: "d@x", answer: "needsAction" },
      { email: "e@x", answer: "tentative" },
    ]);
    expect(params(calls()[0]!)).toMatchObject({ calendarId: "cal@x", eventId: "ev1" });
  });
});

describe("events", () => {
  test("all-day keeps dates, timed is UTC, transparent is not busy, his answer is read, our marker is flagged", async () => {
    answer(
      page([{ id: "1", summary: "Trip", start: { date: "2027-01-22" }, end: { date: "2027-01-24" }, transparency: "transparent" }], "p2"),
      page([
        { id: "2", summary: "Dentist", start: { dateTime: "2027-01-22T10:00:00+04:00" }, end: { dateTime: "2027-01-22T11:00:00.000+04:00" }, attendees: [{ email: "o@x" }, { self: true, responseStatus: "declined" }] },
        { id: "3", status: "cancelled" },
      ]),
      page([{ id: "4", start: { dateTime: "2027-01-23T06:00:00Z" }, end: { dateTime: "2027-01-23T08:00:00Z" }, extendedProperties: mine() }]),
    );
    expect(await gws.events(["primary", "other@x"], "2027-01-01T00:00:00Z", "2027-02-01T00:00:00Z")).toEqual([
      { id: "1", title: "Trip", allDay: true, start: "2027-01-22", end: "2027-01-24", busy: false, myAnswer: "none", ours: false },
      { id: "2", fixed: "guests", title: "Dentist", allDay: false, start: "2027-01-22T06:00:00Z", end: "2027-01-22T07:00:00Z", busy: true, myAnswer: "declined", ours: false },
      { id: "4", title: "", allDay: false, start: "2027-01-23T06:00:00Z", end: "2027-01-23T08:00:00Z", busy: true, myAnswer: "none", ours: true },
    ]);
    expect(calls().map((c) => params(c).calendarId)).toEqual(["primary", "primary", "other@x"]);
    expect(params(calls()[0]!)).toMatchObject({ singleEvents: true, timeMin: "2027-01-01T00:00:00Z", timeMax: "2027-02-01T00:00:00Z" });
    expect(params(calls()[0]!).fields).toContain("transparency");
  });

  test("a failure on any one calendar fails the whole look", async () => {
    answer(page([]), { fail: "error[api]: Forbidden", out: { error: { code: 403, reason: "forbidden" } } });
    await expect(gws.events(["primary", "other@x"], "a", "b")).rejects.toThrow('the calendar "other@x"');
  });
});

describe("how it fails", () => {
  test("never runs auth; an auth-shaped error reads 'the sign-in has run out'", async () => {
    answer({ fail: "error[auth]: invalid_grant: Token has been expired or revoked." });
    await expect(gws.list("a", "b")).rejects.toThrow("Google Calendar (gws) failed: the sign-in has run out.");
    expect(calls().map((c) => c.argv[0])).toEqual(["calendar"]);
  });

  test("a missing permission reads 'needs access', and Google's words are not repeated", async () => {
    answer({ fail: "insufficient authentication scopes" }, { fail: "private words about anna@x" });
    await expect(gws.list("a", "b")).rejects.toThrow("needs access");
    await expect(gws.list("a", "b")).rejects.toThrow(/^Google Calendar \(gws\) failed\.$/);
  });

  test("no network (ENOTFOUND) never reads as an event gone or a calendar not found", async () => {
    const offline = { fail: "error: getaddrinfo ENOTFOUND www.googleapis.com" };
    const failed = /^Google Calendar \(gws\) failed/;
    answer(offline, offline, offline, event(), offline, event(), offline, offline);
    await expect(gws.get("ev1")).rejects.toThrow(failed);
    await expect(gws.remove("ev1", false)).rejects.toThrow(failed);
    await expect(gws.update("ev1", lesson, false)).rejects.toThrow(failed);
    await expect(gws.remove("ev1", false)).rejects.toThrow(failed);
    await expect(gws.update("ev1", lesson, false)).rejects.toThrow(failed);
    await expect(gws.list("a", "b")).rejects.toThrow(failed);
  });

  test("Google's notFound still reads as gone, inside a longer word too", async () => {
    answer({ fail: "x", out: { error: { reason: "notFound" } } }, { fail: "eventNotFound" });
    expect(await gws.get("ev1")).toBe("gone");
    expect(await gws.get("ev1")).toBe("gone");
  });

  test("an answer that can't be read says so", async () => {
    answer({ raw: "<html>" });
    await expect(gws.get("ev1")).rejects.toThrow("can't be read");
  });

  test("a relative account path is refused before gws runs", async () => {
    for (const account of ["acct", null]) {
      await expect(gwsConnector({ ...settings, account }).list("a", "b")).rejects.toThrow("absolute path");
    }
    expect(calls()).toEqual([]);
  });

  test("no calendar_id: nothing is run", async () => {
    await expect(gwsConnector({ ...settings, calendarId: null }).create(lesson)).rejects.toThrow("lessons_calendar is missing");
    expect(calls()).toEqual([]);
  });
});

describe("calendars by name", () => {
  const list = (items: unknown[], nextPageToken?: string) => ({ kind: "calendar#calendarList", items, ...(nextPageToken ? { nextPageToken } : {}) });
  const lessons = { id: "les@group", summary: "Zermatt Lessons" };
  const off = { id: "off@group", summary: " No lessons " };
  // The list is kept per account folder, so each test signs in from its own.
  const named = (calendarId = "Zermatt Lessons") => gwsConnector({ ...settings, account: dir, calendarId });

  test("create looks the name up, over pages, and inserts into its id", async () => {
    answer(list([off], "p2"), list([lessons]), { id: "new" });
    await named().create(lesson);
    expect(calls().map(verb)).toEqual(["calendar calendarList list", "calendar calendarList list", "calendar events insert"]);
    expect(params(calls()[0]!)).toEqual({ maxResults: 250, showHidden: true, fields: "kind,nextPageToken,items(id,summary,summaryOverride,accessRole,primary)" });
    expect(params(calls()[1]!).pageToken).toBe("p2");
    expect(calls()[0]!.env).toBe(dir);
    expect(params(calls()[2]!).calendarId).toBe("les@group");
  });

  test("events resolves names, leaves ids and primary alone, and lists once even when read side by side", async () => {
    answer(list([lessons, off]), page([]), page([]));
    const c = named();
    await Promise.all([c.events(["No lessons"], "a", "b"), c.events(["zermatt lessons "], "a", "b")]);
    expect(calls().map(verb).filter((v) => v === "calendar calendarList list")).toHaveLength(1);
    expect(calls().slice(1).map((x) => params(x).calendarId).sort()).toEqual(["les@group", "off@group"]);
  });

  test("an id or primary makes no calendarList call", async () => {
    answer(page([]), page([]), { id: "new" });
    await gws.events(["primary", "other@x"], "a", "b");
    await gws.create(lesson);
    expect(calls().map(verb)).not.toContain("calendar calendarList list");
  });

  test("an exact name wins over one that differs only in case", async () => {
    answer(list([{ id: "lower@group", summary: "zermatt lessons" }, lessons]), { id: "new" });
    await named().create(lesson);
    expect(params(calls()[1]!).calendarId).toBe("les@group");
  });

  test.each([
    ["no match", [off], 'No calendar named "Zermatt Lessons" in this Google account. Check the spelling in settings.md.'],
    ["two exact", [lessons, { ...lessons, id: "two@group" }], 'Two calendars are named "Zermatt Lessons". Put that calendar\'s id in settings.md instead.'],
    ["two by case", [{ id: "a@g", summary: "ZERMATT LESSONS" }, { id: "b@g", summary: "zermatt lessons" }], 'Two calendars are named "Zermatt Lessons". Put that calendar\'s id in settings.md instead.'],
  ])("%s: the exact words, and nothing is written or read elsewhere", async (_, items, words) => {
    answer(list(items));
    const c = named();
    for (const op of [() => c.create(lesson), () => c.update("ev1", lesson, true), () => c.remove("ev1", true), () => c.invite("ev1", "a@b.co", "now"), () => c.markConfirmed("ev1"), () => c.events(["Zermatt Lessons"], "a", "b")]) {
      await expect(op()).rejects.toThrow(new Error(words));
    }
    expect(calls().map(verb)).toEqual(["calendar calendarList list"]);
  });

  test("the list is kept for 10 minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      answer(list([lessons]), page([]), page([]), list([lessons]), page([]));
      const c = named();
      await c.list("a", "b");
      vi.advanceTimersByTime(9 * 60_000);
      await named().list("a", "b");
      vi.advanceTimersByTime(60_000);
      await c.list("a", "b");
      expect(calls().map((x) => x.argv[1])).toEqual(["calendarList", "events", "events", "calendarList", "events"]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("calendars() gives id, name and access, over two pages, and which one is primary", async () => {
    answer(
      list([{ id: "me@x", summary: "Me", accessRole: "owner", primary: true }, { id: "w@group", summary: "Shared", summaryOverride: "My words", accessRole: "writer" }], "p2"),
      list([{ id: "r@group", summary: "School", accessRole: "reader" }, { id: "f@group", accessRole: "freeBusyReader" }, { summary: "no id", accessRole: "owner" }]),
    );
    expect(await named().calendars()).toEqual([
      { id: "me@x", name: "Me", canWrite: true, primary: true },
      { id: "w@group", name: "Shared", canWrite: true },
      { id: "r@group", name: "School", canWrite: false },
      { id: "f@group", name: "", canWrite: false },
    ]);
    expect(calls().map(verb)).toEqual(["calendar calendarList list", "calendar calendarList list"]);
    expect(params(calls()[1]!).pageToken).toBe("p2");
  });

  test("calendars() reads afresh, and names are looked up in what it read", async () => {
    answer(list([off]), page([]), list([off, lessons]), { id: "new" });
    const c = named();
    await c.events(["No lessons"], "a", "b");
    expect(await c.calendars()).toHaveLength(2);
    await c.create(lesson);
    expect(calls().map((x) => x.argv[1])).toEqual(["calendarList", "events", "calendarList", "events"]);
    expect(params(calls()[3]!).calendarId).toBe("les@group");
  });

  test("calendars() that fails says why and leaves the kept list in use", async () => {
    answer(list([lessons]), page([]), { fail: "error[api]: 503" }, page([]));
    const c = named();
    await c.list("a", "b");
    await expect(c.calendars()).rejects.toThrow("Google answered 503");
    await c.list("a", "b");
    expect(calls().map((x) => x.argv[1])).toEqual(["calendarList", "events", "calendarList", "events"]);
  });

  test("a failed list is not kept, and a 404 from it never reads as a gone event", async () => {
    answer({ fail: "error[api]: Not Found 404" }, list([lessons]), event());
    const c = named();
    await expect(c.get("ev1")).rejects.toThrow("Google answered 404");
    expect(await c.get("ev1")).not.toBe("gone");
  });

  test("an answer that is not a calendar list is an error", async () => {
    answer({});
    await expect(named().create(lesson)).rejects.toThrow("did not give a list of calendars");
  });
});

describe("days off changed from the page", () => {
  const OFF = "off@x";
  const calendars = { kind: "calendar#calendarList", items: [{ id: "cal@x", summary: "Lessons", accessRole: "owner" }, { id: OFF, summary: "No lessons", accessRole: "owner" }, { id: "me@x", summary: "me@x", accessRole: "owner", primary: true }] };
  const allDay = (start: string, end: string) => ({ allDay: true as const, start, end });
  const trip = { id: "t1", status: "confirmed", summary: "Trip", colorId: "5", transparency: "transparent", start: { date: "2027-01-20" }, end: { date: "2027-01-24" } };
  const seen = { id: "t1", title: "Trip", allDay: true, start: "2027-01-20", end: "2027-01-24", busy: false, myAnswer: "none" as const, ours: false };
  const noon = { allDay: false as const, startUtc: "2027-01-21T08:00:00Z", endUtc: "2027-01-21T10:00:00Z", timeZone: "Asia/Dubai" };
  let off: CalendarConnector;
  let n = 0;
  // An account of its own each time: the list of calendars is kept for a while.
  const use = (over: Partial<CalendarSettings> = {}) => (off = gwsConnector({ ...settings, account: `/tmp/off${++n}`, blockedCalendars: [OFF], ...over }));
  beforeEach(() => void use());

  test("a block: marked, free in Google, no reminder, nobody emailed", async () => {
    answer(calendars, { id: "new" });
    await off.blockAdd(OFF, "Busy", noon);
    const c = calls()[1]!;
    expect(verb(c)).toBe("calendar events insert");
    expect(params(c)).toEqual({ calendarId: OFF, sendUpdates: "none" });
    expect(body(c)).toEqual({ summary: "Busy", transparency: "transparent", start: { dateTime: "2027-01-21T12:00:00", timeZone: "Asia/Dubai" }, end: { dateTime: "2027-01-21T14:00:00", timeZone: "Asia/Dubai" }, extendedProperties: { private: { lessons_off: "1" } }, reminders: { useDefault: false, overrides: [] } });
  });

  test("one day out of a trip: the days after are made first, then the trip is shortened", async () => {
    answer(calendars, trip, { id: "new" }, trip, { id: "t1" });
    await off.blockCut(OFF, seen, [allDay("2027-01-20", "2027-01-21"), allDay("2027-01-22", "2027-01-24")]);
    expect(calls().map(verb)).toEqual(["calendar calendarList list", "calendar events get", "calendar events insert", "calendar events get", "calendar events patch"]);
    expect(body(calls()[2]!)).toMatchObject({ summary: "Trip", colorId: "5", start: { date: "2027-01-22" }, end: { date: "2027-01-24" } });
    expect(params(calls()[4]!)).toEqual({ calendarId: OFF, eventId: "t1", sendUpdates: "none" });
    expect(body(calls()[4]!)).toEqual({ start: { date: "2027-01-20" }, end: { date: "2027-01-21" } });
  });

  test("moved by him while the days after were made: left as he put it", async () => {
    answer(calendars, trip, { id: "new" }, { ...trip, end: { date: "2027-01-26" } });
    await expect(off.blockCut(OFF, seen, [allDay("2027-01-20", "2027-01-21"), allDay("2027-01-22", "2027-01-24")])).rejects.toThrow("just changed");
    expect(calls().map(verb).at(-1)).toBe("calendar events get");
  });

  test("a whole day that becomes a time has its date cleared; nothing left deletes it", async () => {
    answer(calendars, trip, { id: "t1" });
    await off.blockCut(OFF, seen, [noon]);
    expect(body(calls()[2]!).start).toEqual({ date: null, dateTime: "2027-01-21T12:00:00", timeZone: "Asia/Dubai" });
    answer(trip, { raw: "" });
    await off.blockCut(OFF, seen, []);
    expect(verb(calls()[4]!)).toBe("calendar events delete");
    expect(params(calls()[4]!)).toEqual({ calendarId: OFF, eventId: "t1", sendUpdates: "none" });
  });

  test("the days after can't be made: the trip is left whole", async () => {
    answer(calendars, trip, { fail: "error[api]: 500" });
    await expect(off.blockCut(OFF, seen, [allDay("2027-01-20", "2027-01-21"), allDay("2027-01-22", "2027-01-24")])).rejects.toThrow("failed");
    expect(calls().map(verb).at(-1)).toBe("calendar events insert");
  });

  test.each([
    ["moved meanwhile", { end: { date: "2027-01-25" } }, "just changed"],
    ["deleted meanwhile", { status: "cancelled" }, "just changed"],
    ["a guest", { attendees: [{ email: "o@x" }] }, "can't be changed here"],
    ["an invitation with its guests hidden", { attendees: [{ self: true }], organizer: {} }, "can't be changed here"],
    ["a long guest list cut short", { attendees: [{ self: true }], attendeesOmitted: true }, "can't be changed here"],
    ["a lesson", { extendedProperties: mine() }, "can't be changed here"],
    ["a birthday", { eventType: "birthday" }, "can't be changed here"],
  ])("%s: refused, nothing written", async (_, over, why) => {
    answer(calendars, { ...trip, ...over });
    await expect(off.blockCut(OFF, seen, [])).rejects.toThrow(why);
    expect(calls()).toHaveLength(2);
  });

  test("never the lessons' own calendar, by any name, nor one that is not for days off", async () => {
    for (const over of [{ blockedCalendars: ["Lessons"] }, { blockedCalendars: ["primary"], calendarId: "me@x" }]) {
      use(over);
      answer(calendars);
      await expect(off.blockAdd(over.blockedCalendars[0]!, "Busy", noon)).rejects.toThrow("same calendar");
    }
    await expect(off.blockAdd("other@x", "Busy", noon)).rejects.toThrow("not a calendar for days off");
    expect(calls().map(verb)).toEqual(["calendar calendarList list", "calendar calendarList list"]);
  });

  test("days off in the main calendar: his own events there are fixed, a block made here is not", async () => {
    use({ blockedCalendars: ["me@x"] });
    answer(page([trip, { ...trip, id: "t2", extendedProperties: { private: { lessons_off: "1" } } }]), calendars);
    expect((await off.events(["me@x"], "a", "b")).map((e) => [e.id, e.fixed])).toEqual([["t1", "main"], ["t2", undefined]]);
  });
});
