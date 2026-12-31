// The calendar other instructors see, through gws: it holds only "Open"
// and "Taken" blocks, and is shared one person at a time, to read and no more.
// Free/busy only would hide the Open ones. When and with whom is decided by the
// caller; this only makes the calls.
//
// Two answers matter more here than for lessons. "gone" makes the caller
// forget the calendar and everyone on it, so only Google's own 404 or 410 says
// it. And a list that can't be understood is an error, never a shorter list:
// nobody may be on it unseen.
import { ask, CalendarError, calendarList, iso, run, type Account } from "./gws-calendar";
import { OPEN, TAKEN } from "./share-times";
import type { Block, SharedEvent, Span } from "./share-types";
import type { MadeByLessons } from "./their-times";

export type AclRule = { id: string; role: string; scope: "user" | "group" | "domain" | "default"; who: string | null };

export const NEEDS_OK = "Google needs your OK once before Lessons can share. Ask Claude to set up sharing.";
/** The Google sign-in was made without the permissions sharing needs. */
export class NeedsPermission extends Error {
  constructor() {
    super(NEEDS_OK);
  }
}

/** One he owns. `words`, its description: the app's, none, or his own. */
export type OwnCalendar = { id: string; name: string; primary: boolean; words: "ours" | "none" | "own" };

/** Two calendars look like the shared one: a wrong pick would hide who is on the other. */
export class TwoCalendars extends Error {
  constructor() {
    super('Google has two "open or taken" calendars from Lessons. Ask Claude to look.');
  }
}

export interface ShareConnector {
  /** The app's own calendar, whatever it is called now, or null. Two of them throw TwoCalendars. */
  find(): Promise<{ id: string; name: string } | null>;
  make(name: string, timeZone: string): Promise<{ id: string }>;
  /** Every calendar he owns. */
  owned(): Promise<OwnCalendar[]>;
  /** Whether it holds anything but the app's blocks as it made them, of any age: whoever sees the calendar can read all of it. */
  hasOthers(calendarId: string): Promise<boolean>;
  /** Puts the app's words on it, by which it is known again, or takes them off. The caller looks first: his own would be lost. */
  mark(calendarId: string, on: boolean): Promise<void>;
  /** The app's blocks that touch the window. */
  events(calendarId: string, fromUtc: string, toUtc: string): Promise<SharedEvent[] | "gone">;
  create(calendarId: string, b: Block): Promise<void>;
  /** An event already gone counts as done. */
  remove(calendarId: string, eventId: string): Promise<void>;
  /** Everyone who has any access, the owner too. */
  rules(calendarId: string): Promise<AclRule[] | "gone">;
  /** To read, no more; Google emails them. The rule's id. */
  share(calendarId: string, email: string): Promise<string>;
  /** A rule already gone counts as done. */
  unshare(calendarId: string, ruleId: string): Promise<void>;
  /** The calendars in his list that other instructors' Lessons made. */
  theirs(): Promise<MadeByLessons[]>;
  /** When each calendar is busy, under the id it was asked by. */
  busy(calendarIds: string[], fromUtc: string, toUtc: string): Promise<Record<string, Span[] | "not-shared" | "error">>;
}

/** How a calendar the app made is known again, should its id be lost. */
const MADE_BY = "Made by Lessons: open or taken times.";
/** Its name as src/share.ts gives it, for when Google doesn't show the description. */
const NAMED_SO = /\S\s*: open or taken$/i;
const SCOPES: readonly string[] = ["user", "group", "domain", "default"] satisfies AclRule["scope"][];
/** Google's number for green. */
const GREEN = "2";
const EVENT_FIELDS = "id,status,summary,description,location,start,end,transparency,attendees,attachments,hangoutLink,extendedProperties";
/** The most calendars Google answers for at once. */
const BUSY_AT_ONCE = 50;

type RawTime = { date?: string; dateTime?: string };
type RawBlock = { id?: string; status?: string; summary?: string; description?: string; location?: string; start?: RawTime; end?: RawTime; transparency?: string; attendees?: unknown[]; attachments?: unknown[]; hangoutLink?: string; extendedProperties?: { private?: Record<string, string> } };
type RawRule = { id?: string; role?: string; scope?: { type?: string; value?: string } };
type RawBusy = { busy?: { start?: string; end?: string }[]; errors?: { reason?: string }[] };

function sharedEvent(e: RawBlock): SharedEvent[] {
  if (e.status === "cancelled" || e.extendedProperties?.private?.lessons_share !== "1") return [];
  // One made all-day by hand is still given, or it could never be taken out.
  const at = (t: RawTime | undefined) => (t?.dateTime ? iso(t.dateTime) : t?.date ? `${t.date}T00:00:00Z` : null);
  const startUtc = at(e.start);
  const endUtc = at(e.end);
  // Left out, it would be neither counted nor ever taken out.
  if (!e.id || startUtc === null || endUtc === null) throw new Error("Google Calendar gave a shared time that can't be read.");
  const kind = e.extendedProperties.private.lessons_open === "1" ? "open" : "taken";
  // Whoever is shared with can read all of it, so one that says anything else has to go.
  const free = e.transparency === "transparent";
  const added = e.description || e.location || e.attendees?.length || e.attachments?.length || e.hangoutLink;
  const asMade = e.summary === (kind === "open" ? OPEN : TAKEN) && free === (kind === "open") && !added;
  return [{ id: e.id, kind: asMade ? kind : kind === "open" || free ? "stray" : "wrong", startUtc, endUtc }];
}

function aclRule(r: RawRule): AclRule[] {
  const scope = r.scope?.type;
  if (!r.id || !r.role || scope === undefined || !SCOPES.includes(scope)) throw new Error("Google Calendar gave a list of people that can't be read.");
  // "none" is no access: nobody to show.
  return r.role === "none" ? [] : [{ id: r.id, role: r.role, scope: scope as AclRule["scope"], who: r.scope?.value ?? null }];
}

function busyTimes(entry: RawBusy | undefined): Span[] | "not-shared" | "error" {
  if (entry?.errors?.length) return entry.errors.some((e) => e.reason === "notFound") ? "not-shared" : "error";
  // No answer is not an open calendar.
  if (!Array.isArray(entry?.busy)) return "error";
  try {
    return entry.busy.map((b) => ({ startUtc: iso(b.start ?? ""), endUtc: iso(b.end ?? "") }));
  } catch {
    return "error";
  }
}

export function gwsShare(account: string, gwsPath: string | null): ShareConnector {
  const c: Account = { account, gwsPath };

  /** A call, with a missing permission as its own error. */
  const allowed = <T>(call: Promise<T>): Promise<T> =>
    call.catch((cause: unknown) => {
      throw cause instanceof CalendarError && cause.noPermission ? new NeedsPermission() : cause;
    });
  /** What the call gives, or "gone" when Google says 404 or 410. */
  const orGone = <T>(call: Promise<T>): Promise<T | "gone"> =>
    call.catch((cause: unknown) => {
      if (cause instanceof CalendarError && (cause.status === 404 || cause.status === 410)) return "gone" as const;
      throw cause;
    });

  /** A list, page by page. */
  async function* pages<T>(resource: "events" | "acl", kind: string, query: Record<string, unknown>): AsyncGenerator<T[]> {
    let pageToken: string | undefined;
    for (let page = 0; page < 20; page++) {
      const params = { ...query, maxResults: 250, ...(pageToken ? { pageToken } : {}) };
      const out = (await allowed(ask(c, [resource, "list", "--params", JSON.stringify(params)]))) as { kind?: string; items?: T[]; nextPageToken?: string };
      if (out.kind !== kind) throw new Error("Google Calendar did not give a list for the shared calendar.");
      yield out.items ?? [];
      pageToken = out.nextPageToken;
      if (!pageToken) return;
    }
    throw new Error("Google Calendar gave more than can be read for the shared calendar.");
  }
  async function every<T>(resource: "events" | "acl", kind: string, query: Record<string, unknown>): Promise<T[]> {
    const all: T[] = [];
    for await (const page of pages<T>(resource, kind, query)) all.push(...page);
    return all;
  }

  return {
    async find() {
      const all = await allowed(calendarList(c, ["description"]));
      const [found, second] = all.filter((x) => x.id && x.accessRole === "owner" && x.description === MADE_BY);
      if (second) throw new TwoCalendars();
      return found ? { id: found.id!, name: found.summary ?? "" } : null;
    },
    async make(name, timeZone) {
      const out = (await allowed(ask(c, ["calendars", "insert", "--json", JSON.stringify({ summary: name, description: MADE_BY, timeZone })]))) as { id?: string };
      if (!out.id) throw new Error("Google Calendar did not say the calendar was made.");
      return { id: out.id };
    },
    async owned() {
      const all = await allowed(calendarList(c, ["description"]));
      return all.flatMap((x): OwnCalendar[] => {
        if (!x.id || x.accessRole !== "owner") return [];
        const words = x.description === MADE_BY ? "ours" : x.description?.trim() ? "own" : "none";
        return [{ id: x.id, name: x.summary?.trim() || x.id, primary: x.primary === true, words }];
      });
    },
    async hasOthers(calendarId) {
      // Not one by one (singleEvents): a repeated one is there once, and the first page nearly always tells.
      const query = { calendarId, fields: `kind,nextPageToken,items(${EVENT_FIELDS})` };
      for await (const page of pages<RawBlock>("events", "calendar#events", query)) {
        if (page.some((e) => e.status !== "cancelled" && !sharedEvent(e).some((b) => b.kind === "open" || b.kind === "taken"))) return true;
      }
      return false;
    },
    async mark(calendarId, on) {
      await allowed(ask(c, ["calendars", "patch", "--params", JSON.stringify({ calendarId }), "--json", JSON.stringify({ description: on ? MADE_BY : "" })]));
    },
    async events(calendarId, fromUtc, toUtc) {
      const query = { calendarId, privateExtendedProperty: "lessons_share=1", timeMin: fromUtc, timeMax: toUtc, singleEvents: true, fields: `kind,nextPageToken,items(${EVENT_FIELDS})` };
      const items = await orGone(every<RawBlock>("events", "calendar#events", query));
      return items === "gone" ? "gone" : items.flatMap(sharedEvent);
    },
    async create(calendarId, b) {
      const open = b.kind === "open";
      const body = {
        summary: open ? OPEN : TAKEN,
        start: { dateTime: b.startUtc },
        end: { dateTime: b.endUtc },
        // Another instructor's Lessons reads when this calendar is busy: an Open time must not be.
        transparency: open ? "transparent" : "opaque",
        ...(open ? { colorId: GREEN } : {}),
        reminders: { useDefault: false, overrides: [] },
        extendedProperties: { private: { lessons_app: "1", lessons_share: "1", ...(open ? { lessons_open: "1" } : {}) } },
      };
      const out = (await allowed(ask(c, ["events", "insert", "--params", JSON.stringify({ calendarId, sendUpdates: "none" }), "--json", JSON.stringify(body)]))) as { id?: string };
      if (!out.id) throw new Error("Google Calendar did not say the block was made.");
    },
    async remove(calendarId, eventId) {
      // A delete prints nothing worth reading.
      await orGone(allowed(run(c, ["events", "delete", "--params", JSON.stringify({ calendarId, eventId, sendUpdates: "none" })])));
    },
    async rules(calendarId) {
      const items = await orGone(every<RawRule>("acl", "calendar#acl", { calendarId }));
      return items === "gone" ? "gone" : items.flatMap(aclRule);
    },
    async share(calendarId, email) {
      const body = { role: "reader", scope: { type: "user", value: email } };
      const out = (await allowed(ask(c, ["acl", "insert", "--params", JSON.stringify({ calendarId, sendNotifications: true }), "--json", JSON.stringify(body)]))) as { id?: string };
      if (!out.id) throw new Error("Google Calendar did not say the person was added.");
      return out.id;
    },
    async unshare(calendarId, ruleId) {
      await orGone(allowed(run(c, ["acl", "delete", "--params", JSON.stringify({ calendarId, ruleId })])));
    },
    async theirs() {
      const all = await allowed(calendarList(c, ["description", "dataOwner"]));
      return all.flatMap((x): MadeByLessons[] => {
        const name = (x.summary ?? "").trim();
        if (!x.id || x.primary || x.accessRole === "owner" || x.accessRole === "writer") return [];
        return x.description === MADE_BY || NAMED_SO.test(name) ? [{ id: x.id, name: name || x.id, owner: x.dataOwner?.trim().toLowerCase() || null }] : [];
      });
    },
    async busy(calendarIds, fromUtc, toUtc) {
      const ids = [...new Set(calendarIds)];
      const all: Record<string, Span[] | "not-shared" | "error"> = {};
      for (let i = 0; i < ids.length; i += BUSY_AT_ONCE) {
        const some = ids.slice(i, i + BUSY_AT_ONCE);
        const body = { timeMin: fromUtc, timeMax: toUtc, items: some.map((id) => ({ id })) };
        const out = (await allowed(ask(c, ["freebusy", "query", "--json", JSON.stringify(body)]))) as { kind?: string; calendars?: Record<string, RawBusy> };
        if (out.kind !== "calendar#freeBusy") throw new Error("Google Calendar did not give anyone's busy times.");
        // Google may write an address in small letters.
        const said = new Map(Object.entries(out.calendars ?? {}).map(([id, entry]) => [id.toLowerCase(), entry]));
        for (const id of some) all[id] = busyTimes(said.get(id.toLowerCase()));
      }
      return all;
    },
  };
}
