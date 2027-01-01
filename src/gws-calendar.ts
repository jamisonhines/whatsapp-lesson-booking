// The lesson calendar through gws (the account is an absolute config dir from
// settings.md). CalendarError, whyFailed, run, eventGone, refused, cantUse and
// the paging loop were copied from the Calls plugin (src/calendar.ts), and
// searchPath from its src/mail.ts, both at commit 74909ae.
//
// Nothing is written to an event without the app's marker, except on a days-off
// calendar when he opens a day or a time (blockCut): every change reads the event
// first. Only an invite, or a change the caller asks to announce,
// sends email. Signing in or out is never done here.
import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { Span } from "./availability";
import type { Answer, CalendarConnector, CalendarInfo, LessonEvent, OtherEvent } from "./connector";
import { BAD_MARKER, MARKER, type EventBody } from "./lesson-event";
import type { CalendarSettings } from "./settings";
import { utcToWall } from "./tz";

/** A failed call to Google Calendar, in our own words. What Google or gws said is only looked at, never kept: it can hold the instructor's events and people's addresses. */
export class CalendarError extends Error {
  /** `status`: the number in Google's own answer, null when it gave none. `noPermission`: the sign-in lacks a permission. */
  constructor(message: string, readonly gone = false, readonly refused = false, readonly status: number | null = null, readonly noPermission = false) {
    super(message);
  }
}
/** Why gws failed, from the little of its answer that is safe to repeat: a status number, or nothing. */
function whyFailed(error: { killed?: boolean; code?: unknown }, said: string): string {
  if (error.killed) return ": no answer in a minute.";
  if (error.code === "ENOENT") return ": gws is not on this machine.";
  if (/invalid_grant|token (has been )?(expired|revoked)/i.test(said)) return ": the sign-in has run out.";
  const status = /\b([45]\d\d)\b/.exec(said);
  if (status !== null) return `: Google answered ${status[1]}.`;
  return /no network|network|dns|connect|resolve/i.test(said) ? ": Google could not be reached." : ".";
}

/** A calendar that is not there, or that this account may not use. */
const cantUse = (id: string) => `Google Calendar can't read or write the calendar "${id}". Check the calendars in settings.md.`;
// No network says ENOTFOUND: that is neither a missing calendar nor an event gone.
const refused = (message: string): boolean => /\b(403|404)\b|(?<!\bE)not ?found|forbidden/i.test(message) && !/rate ?limit|quota/i.test(message);
/** gws's error for an event that no longer exists (deleted by hand in Google Calendar). */
const eventGone = (message: string): boolean => /\b(404|410)\b|(?<!\bE)not ?found|has been deleted/i.test(message);

/** Where gws may live: PATH, plus every nvm node's bin (bb's own PATH may not have it). */
function searchPath(): string {
  const dirs = (process.env.PATH ?? "").split(delimiter);
  const nvm = join(homedir(), ".nvm", "versions", "node");
  if (existsSync(nvm)) {
    for (const v of readdirSync(nvm).sort().reverse()) dirs.push(join(nvm, v, "bin"));
  }
  dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  return [...new Set(dirs.filter(Boolean))].join(delimiter);
}

/** The error Google sent, which gws prints on stdout: its number, reason and words. */
function googleError(stdout: string): string {
  try {
    const e = (JSON.parse(stdout.slice(Math.max(0, stdout.indexOf("{")))) as { error?: { code?: unknown; reason?: unknown; message?: unknown } }).error;
    return e ? `${String(e.code ?? "")} ${String(e.reason ?? "")} ${String(e.message ?? "")}` : "";
  } catch {
    return "";
  }
}

/** What a call needs of the settings: whose account, and where gws is. */
export type Account = Pick<CalendarSettings, "account" | "gwsPath">;

/** One `gws calendar ...` call; what it printed. */
export function run(c: Account, args: string[]): Promise<string> {
  const configDir = c.account;
  if (!configDir?.startsWith("/")) return Promise.reject(new Error("The calendar account folder must be an absolute path."));
  return new Promise((resolve, reject) => {
    execFile(c.gwsPath ?? "gws", ["calendar", ...args], { env: { ...process.env, PATH: searchPath(), GOOGLE_WORKSPACE_CLI_CONFIG_DIR: configDir }, timeout: 60_000, maxBuffer: 5 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) return resolve(`${stdout}`);
      if (/insufficient authentication scopes/i.test(`${stdout}${stderr}`)) return reject(new CalendarError(`needs access: the account in ${configDir} has no Google Calendar permission.`, false, false, null, true));
      const google = googleError(`${stdout}`);
      const said = `${`${stderr}`.slice(0, 300)} ${google}`;
      reject(new CalendarError(`Google Calendar (gws) failed${whyFailed(error, said)}`, eventGone(said), refused(said), Number(/^\d{3}\b/.exec(google)?.[0]) || null));
    });
  });
}

/** A call whose answer is JSON. */
export async function ask(c: Account, args: string[]): Promise<unknown> {
  const text = await run(c, args);
  try {
    return JSON.parse(text.slice(Math.max(0, text.indexOf("{"))));
  } catch {
    throw new CalendarError("Google Calendar gave an answer that can't be read.");
  }
}

type RawTime = { date?: string; dateTime?: string };
type RawGuest = { email?: string; responseStatus?: string; self?: boolean; organizer?: boolean };
type RawEvent = {
  id?: string;
  status?: string;
  summary?: string;
  start?: RawTime;
  end?: RawTime;
  location?: string;
  description?: string;
  htmlLink?: string;
  transparency?: string;
  colorId?: string;
  visibility?: string;
  eventType?: string;
  attendees?: RawGuest[];
  attendeesOmitted?: boolean;
  organizer?: { self?: boolean };
  extendedProperties?: { private?: Record<string, string> };
};

const FIELDS = "id,status,summary,start,end,location,description,htmlLink,attendees(email,responseStatus,self,organizer),extendedProperties";
const OTHER_FIELDS = "id,status,summary,start,end,transparency,attendees(self,responseStatus),attendeesOmitted,organizer(self),extendedProperties";
const BLOCK_FIELDS = `${OTHER_FIELDS},description,location,colorId,visibility,eventType`;

type ListedCalendar = { id?: string; summary?: string; summaryOverride?: string; accessRole?: string; primary?: boolean; description?: string; dataOwner?: string };

/** Every calendar the account has, also one hidden from its list in Google Calendar: hidden is not missing. `more`: fields to ask for besides the usual ones. Only reads. */
export async function calendarList(c: Account, more: ("description" | "dataOwner")[] = []): Promise<ListedCalendar[]> {
  const all: ListedCalendar[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 20; page++) {
    const params = { maxResults: 250, showHidden: true, fields: `kind,nextPageToken,items(${["id,summary,summaryOverride,accessRole,primary", ...more].join(",")})`, ...(pageToken ? { pageToken } : {}) };
    const out = (await ask(c, ["calendarList", "list", "--params", JSON.stringify(params)])) as { kind?: string; items?: ListedCalendar[]; nextPageToken?: string };
    if (out.kind !== "calendar#calendarList") throw new Error("Google Calendar did not give a list of calendars.");
    all.push(...(out.items ?? []));
    pageToken = out.nextPageToken;
    if (!pageToken) return all;
  }
  throw new Error("Google Calendar gave more calendars than can be read.");
}

const LIST_KEPT_MS = 10 * 60_000;
/** The list read for each account folder, kept a while. Reads that start together share it. */
const lists = new Map<string, { at: number; list: Promise<ListedCalendar[]> }>();

/** The account's calendars, read at most every 10 minutes. */
async function listOf(c: CalendarSettings): Promise<ListedCalendar[]> {
  const account = c.account ?? "";
  let kept = lists.get(account);
  if (kept === undefined || Date.now() - kept.at >= LIST_KEPT_MS) {
    // A failed list is not kept. It is passed on as a plain error: a "not found" here must not read as a lesson's event being gone.
    const list = calendarList(c).catch((cause: unknown) => {
      lists.delete(account);
      throw new Error((cause as Error).message);
    });
    kept = { at: Date.now(), list };
    lists.set(account, kept);
  }
  return kept.list;
}

/** The id of a calendar as settings.md names it: an id (it has an @, or is primary) as it is, anything else looked up by name. Never another calendar in its place. */
async function idOf(c: CalendarSettings, value: string): Promise<string> {
  if (value === "primary" || value.includes("@")) return value;
  const calendars = await listOf(c);
  const name = value.trim();
  const called = (same: (summary: string) => boolean) => calendars.filter((x) => x.id && same((x.summary ?? "").trim()));
  let found = called((s) => s === name);
  if (found.length === 0) found = called((s) => s.toLowerCase() === name.toLowerCase());
  if (found.length === 0) throw new Error(`No calendar named "${name}" in this Google account. Check the spelling in settings.md.`);
  if (found.length > 1) throw new Error(`Two calendars are named "${name}". Put that calendar's id in settings.md instead.`);
  return found[0]!.id!;
}

/** Every page of one calendar's events. `value` is the calendar as settings.md names it. */
async function pages(c: CalendarSettings, value: string, query: Record<string, unknown>, fields: string): Promise<RawEvent[]> {
  const calendarId = await idOf(c, value);
  const all: RawEvent[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 20; page++) {
    const params = { calendarId, ...query, singleEvents: true, maxResults: 250, fields: `kind,nextPageToken,items(${fields})`, ...(pageToken ? { pageToken } : {}) };
    const out = (await ask(c, ["events", "list", "--params", JSON.stringify(params)]).catch((cause: unknown) => {
      throw cause instanceof CalendarError && cause.refused ? new Error(cantUse(value)) : cause;
    })) as { kind?: string; items?: RawEvent[]; nextPageToken?: string };
    // A calendar Google says nothing about is not an empty one.
    if (out.kind !== "calendar#events") throw new Error("Google Calendar did not give a list of events.");
    all.push(...(out.items ?? []));
    pageToken = out.nextPageToken;
    if (!pageToken) return all;
  }
  throw new Error("Google Calendar gave more events than can be read.");
}

/** Any time Google gives, as UTC to the second. */
export const iso = (s: string) => new Date(s).toISOString().replace(/\.\d{3}Z$/, "Z");
const answerOf = (s: string | undefined): Answer => (s === "accepted" || s === "tentative" || s === "declined" || s === "needsAction" ? s : "unknown");

/** Null when the event is not one of ours, is deleted, or has no time. */
function lessonEvent(e: RawEvent): LessonEvent | null {
  const own = e.extendedProperties?.private;
  if (e.status === "cancelled" || own?.lessons_app !== "1" || !MARKER.test(own.lessons ?? "")) return null;
  // An all-day one (changed by hand) still counts as this lesson's event, or a second one would be made.
  const at = (t: RawTime | undefined) => (t?.dateTime ? iso(t.dateTime) : t?.date ? `${t.date}T00:00:00Z` : null);
  const startUtc = at(e.start);
  const endUtc = at(e.end);
  if (!e.id || startUtc === null || endUtc === null) return null;
  return {
    id: e.id,
    marker: own.lessons!,
    title: e.summary ?? "",
    startUtc,
    endUtc,
    location: e.location || null,
    description: e.description ?? null,
    link: e.htmlLink ?? null,
    guests: (e.attendees ?? []).flatMap((a) => (a.self || a.organizer || !a.email ? [] : [{ email: a.email, answer: answerOf(a.responseStatus) }])),
    invitedAt: own.lessons_invited ?? null,
    confirmed: own.lessons_confirmed === "1",
  };
}

const MOVED = "That event was just changed in Google Calendar. Look again.";

/** `main`: it is on the account's main calendar. */
function otherEvent(e: RawEvent, main: boolean): OtherEvent | null {
  if (e.status === "cancelled") return null;
  const allDay = e.start?.date !== undefined;
  const start = allDay ? e.start?.date : e.start?.dateTime && iso(e.start.dateTime);
  const end = allDay ? e.end?.date : e.end?.dateTime && iso(e.end.dateTime);
  if (!start || !end) return null;
  const me = e.attendees?.find((a) => a.self);
  // A guest list can be hidden from him: then only he is on it, and the event is someone else's.
  const invited = e.attendees !== undefined && (e.attendeesOmitted === true || (e.organizer !== undefined && e.organizer.self !== true));
  const fixed = invited || e.attendees?.some((a) => !a.self) ? ("guests" as const) : main && e.extendedProperties?.private?.lessons_off !== "1" ? ("main" as const) : null;
  return { ...(e.id ? { id: e.id } : {}), ...(fixed === null ? {} : { fixed }), title: e.summary ?? "", allDay, start, end, busy: e.transparency !== "transparent", myAnswer: me ? answerOf(me.responseStatus) : "none", ours: e.extendedProperties?.private?.lessons_app === "1" };
}

/** An instant as Google takes it: the wall-clock time and the zone. */
function wallTime(utc: string, timeZone: string) {
  const wall = utcToWall(utc, timeZone);
  return { dateTime: `${wall.date}T${wall.time}:00`, timeZone };
}
const spanTimes = (s: Span) => (s.allDay ? { start: { date: s.start }, end: { date: s.end } } : { start: wallTime(s.startUtc, s.timeZone), end: wallTime(s.endUtc, s.timeZone) });

/** The lesson's own words and time, as Google takes them. */
function eventFields(c: CalendarSettings, e: EventBody) {
  return { summary: e.title, description: e.description, start: wallTime(e.startUtc, e.timeZone), end: wallTime(e.endUtc, e.timeZone), ...(c.colorId ? { colorId: c.colorId } : {}) };
}

export function gwsConnector(c: CalendarSettings): CalendarConnector {
  const lessonCalendar = (): string => {
    if (!c.calendarId) throw new Error("lessons_calendar is missing in settings.md.");
    return c.calendarId;
  };
  /** The lesson calendar's id. */
  const calendar = async (): Promise<string> => idOf(c, lessonCalendar());

  /** One of the app's events as it is now, or "gone". Anyone else's event is an error, so no write can follow. */
  async function read(id: string): Promise<{ raw: RawEvent; event: LessonEvent } | "gone"> {
    let raw: RawEvent;
    try {
      raw = (await ask(c, ["events", "get", "--params", JSON.stringify({ calendarId: await calendar(), eventId: id, fields: FIELDS })])) as RawEvent;
    } catch (cause) {
      if (cause instanceof CalendarError && cause.gone) return "gone";
      throw cause;
    }
    // Google keeps a deleted event and still hands it out, marked cancelled.
    if (raw.status === "cancelled") return "gone";
    const event = lessonEvent(raw);
    if (event === null || event.id !== id) throw new Error("That calendar event is not one of the lesson events, so it is left alone.");
    return { raw, event };
  }

  async function mustRead(id: string) {
    const found = await read(id);
    if (found === "gone") throw new Error("That calendar event is gone.");
    return found;
  }

  /** With no guest on the event there is nobody to email, whatever the caller asks. */
  const updates = (notify: boolean, event: LessonEvent): "all" | "none" => (notify && event.guests.length > 0 ? "all" : "none");

  const patch = async (eventId: string, sendUpdates: "all" | "none", body: unknown) =>
    ask(c, ["events", "patch", "--params", JSON.stringify({ calendarId: await calendar(), eventId, sendUpdates }), "--json", JSON.stringify(body)]);

  /** Whether a calendar, as settings.md names it, is the account's main one. */
  async function isMain(value: string): Promise<boolean> {
    if (value === "primary") return true;
    const id = await idOf(c, value);
    return (await listOf(c)).some((x) => x.id === id && x.primary === true);
  }

  /** The id of a days-off calendar to write to: never the lessons' own. */
  async function daysOffCalendar(value: string): Promise<string> {
    if (!c.blockedCalendars.includes(value)) throw new Error("That is not a calendar for days off.");
    const [id, lessons, list] = [await idOf(c, value), c.calendarId ? await calendar() : null, await listOf(c)];
    const real = (x: string | null) => (x === "primary" ? (list.find((l) => l.primary)?.id ?? x) : x);
    if (real(id) === real(lessons)) throw new Error("Days off and bookings use the same calendar. Pick another one for days off in Settings.");
    return id;
  }

  async function insertBlock(value: string, calendarId: string, words: Record<string, unknown>, span: Span): Promise<void> {
    const body = { ...words, ...spanTimes(span), extendedProperties: { private: { lessons_off: "1" } }, reminders: { useDefault: false, overrides: [] } };
    const out = (await ask(c, ["events", "insert", "--params", JSON.stringify({ calendarId, sendUpdates: "none" }), "--json", JSON.stringify(body)]).catch((cause: unknown) => {
      throw cause instanceof CalendarError && cause.refused ? new Error(cantUse(value)) : cause;
    })) as { id?: string };
    if (!out.id) throw new Error("Google Calendar did not say the event was made. Look in the calendar before trying again.");
  }

  return {
    async calendars() {
      const at = Date.now();
      const all = await calendarList(c);
      // Names are looked up in this list from now on, so a calendar just picked from it is found.
      lists.set(c.account ?? "", { at, list: Promise.resolve(all) });
      return all.flatMap((x): CalendarInfo[] => (x.id ? [{ id: x.id, name: x.summary ?? "", canWrite: x.accessRole === "owner" || x.accessRole === "writer", ...(x.primary ? { primary: true as const } : {}) }] : []));
    },
    async list(fromUtc, toUtc) {
      const items = await pages(c, lessonCalendar(), { privateExtendedProperty: "lessons_app=1", timeMin: fromUtc, timeMax: toUtc }, FIELDS);
      return items.flatMap((e) => lessonEvent(e) ?? []);
    },
    async get(id) {
      const found = await read(id);
      return found === "gone" ? "gone" : found.event;
    },
    async create(e) {
      if (!MARKER.test(e.marker)) throw new Error(BAD_MARKER);
      const calendarId = await calendar();
      const body = { ...eventFields(c, e), ...(e.location === null ? {} : { location: e.location }), extendedProperties: { private: { lessons_app: "1", lessons: e.marker } }, reminders: { useDefault: true } };
      const out = (await ask(c, ["events", "insert", "--params", JSON.stringify({ calendarId, sendUpdates: "none" }), "--json", JSON.stringify(body)]).catch((cause: unknown) => {
        throw cause instanceof CalendarError && cause.refused ? new Error(cantUse(lessonCalendar())) : cause;
      })) as { id?: string; htmlLink?: string };
      if (!out.id) throw new Error("Google Calendar did not say the event was made. Check the calendar before trying again.");
      return { id: out.id, link: out.htmlLink ?? null };
    },
    async update(id, e, notify) {
      const found = await read(id);
      if (found === "gone") return "gone";
      if (found.event.marker !== e.marker) throw new Error("That event belongs to another lesson");
      // No extendedProperties: a change must not drop who was invited or confirmed.
      const body = { ...eventFields(c, e), location: e.location ?? "" };
      // An all-day event keeps its date unless it is cleared, and Google refuses both.
      if (found.raw.start?.date) Object.assign(body, { start: { date: null, ...body.start }, end: { date: null, ...body.end } });
      try {
        const out = (await patch(id, updates(notify, found.event), body)) as RawEvent;
        if (out.id !== id) throw new Error("Google Calendar did not confirm the change.");
        return "updated";
      } catch (cause) {
        if (cause instanceof CalendarError && cause.gone) return "gone";
        throw cause;
      }
    },
    async remove(id, notify) {
      const found = await read(id);
      if (found === "gone") return "gone";
      try {
        // A delete prints nothing worth reading.
        await run(c, ["events", "delete", "--params", JSON.stringify({ calendarId: await calendar(), eventId: id, sendUpdates: updates(notify, found.event) })]);
        return "removed";
      } catch (cause) {
        if (cause instanceof CalendarError && cause.gone) return "gone";
        throw cause;
      }
    },
    async invite(id, email, at) {
      const { raw } = await mustRead(id);
      // The whole list is written back, so everyone on it goes in, with their answer.
      const attendees = (raw.attendees ?? []).map((a) => ({ email: a.email, responseStatus: a.responseStatus }));
      if (attendees.some((a) => a.email?.toLowerCase() === email.toLowerCase())) return "already";
      const out = (await patch(id, "all", { attendees: [...attendees, { email }], extendedProperties: { private: { ...raw.extendedProperties?.private, lessons_invited: at } } })) as RawEvent;
      if (out.id !== id || !out.attendees?.some((a) => a.email?.toLowerCase() === email.toLowerCase())) throw new Error("Google Calendar did not confirm the invite.");
      return "invited";
    },
    async markConfirmed(id) {
      const { raw } = await mustRead(id);
      await patch(id, "none", { extendedProperties: { private: { ...raw.extendedProperties?.private, lessons_confirmed: "1" } } });
    },
    async events(calendarIds, fromUtc, toUtc) {
      const all: OtherEvent[] = [];
      for (const id of calendarIds) {
        const items = await pages(c, id, { timeMin: fromUtc, timeMax: toUtc }, OTHER_FIELDS);
        // Only events of the days-off calendars are ever changed here, so only there does it matter.
        const main = items.length > 0 && c.blockedCalendars.includes(id) && (await isMain(id));
        all.push(...items.flatMap((e) => otherEvent(e, main) ?? []));
      }
      return all;
    },
    async blockAdd(value, title, span) {
      await insertBlock(value, await daysOffCalendar(value), { summary: title, transparency: "transparent" }, span);
    },
    async blockCut(value, seen, left) {
      const calendarId = await daysOffCalendar(value);
      if (!seen.id) throw new Error(MOVED);
      const main = await isMain(value);
      /** The event as it is now; refused when it is not as it was seen. */
      const read = async (): Promise<RawEvent> => {
        const raw = (await ask(c, ["events", "get", "--params", JSON.stringify({ calendarId, eventId: seen.id, fields: BLOCK_FIELDS })]).catch((cause: unknown) => {
          throw cause instanceof CalendarError && cause.gone ? new Error(MOVED) : cause;
        })) as RawEvent;
        const now = otherEvent(raw, main);
        if (now === null || now.id !== seen.id || now.allDay !== seen.allDay || now.start !== seen.start || now.end !== seen.end) throw new Error(MOVED);
        if (now.ours || now.fixed !== undefined || (raw.eventType ?? "default") !== "default") throw new Error("That event can't be changed here. Change it in Google Calendar.");
        return raw;
      };
      const raw = await read();
      const words = { summary: raw.summary, description: raw.description, location: raw.location, colorId: raw.colorId, visibility: raw.visibility, transparency: raw.transparency };
      // The new pieces first: a failure halfway leaves too much blocked, never too little.
      for (const span of left.slice(1)) await insertBlock(value, calendarId, words, span);
      // Making them takes seconds, in which he may have moved it.
      if (left.length > 1) await read();
      const params = { calendarId, eventId: seen.id, sendUpdates: "none" };
      const first = left[0];
      try {
        if (first === undefined) {
          await run(c, ["events", "delete", "--params", JSON.stringify(params)]);
          return;
        }
        const { start, end } = spanTimes(first);
        // From a date to a time, or back: Google keeps the other one unless it is cleared, and refuses both.
        const clear = first.allDay === seen.allDay ? {} : first.allDay ? { dateTime: null, timeZone: null } : { date: null };
        const out = (await ask(c, ["events", "patch", "--params", JSON.stringify(params), "--json", JSON.stringify({ start: { ...clear, ...start }, end: { ...clear, ...end } })])) as RawEvent;
        if (out.id !== seen.id) throw new Error("Google Calendar did not confirm the change.");
      } catch (cause) {
        if (cause instanceof CalendarError && cause.gone && first === undefined) return; // gone already
        throw cause;
      }
    },
  };
}
