// A calendar held in memory, standing in for Google in the sync's tests.
import type { CalendarConnector, CalendarInfo, LessonEvent, OtherEvent } from "../src/connector";
import type { Span } from "../src/availability";
import type { EventBody } from "../src/lesson-event";

type Call = { op: string; id?: string; notify?: boolean };
export type FakeConnector = CalendarConnector & {
  /** What "Google" holds. */
  events_: Map<string, LessonEvent>;
  calls: Call[];
  /** What calendars() returns. */
  calendars_: CalendarInfo[];
  /** What events() returns. */
  others: OtherEvent[];
  /** What events() returns for one calendar, in place of `others`. */
  byCalendar: Map<string, OtherEvent[]>;
  /** "after": the change is made, then it throws. */
  failNext(op: string, how: "before" | "after"): void;
  /** The next call of op waits until the returned release() is called. */
  hold(op: string): () => void;
};

/** `ids`: what the made events' ids start with; two calendars in one test need different ones, as Google gives them. */
export function fakeConnector(ids = "ev"): FakeConnector {
  const events_ = new Map<string, LessonEvent>();
  const calls: Call[] = [];
  const calendars_: CalendarInfo[] = [];
  const others: OtherEvent[] = [];
  const byCalendar = new Map<string, OtherEvent[]>();
  const failures = new Map<string, ("before" | "after")[]>();
  const holds = new Map<string, Promise<void>[]>();
  let made = 0;

  /** Note the call, wait if held, then do it, failing as asked. */
  async function doing<T>(call: Call, act: () => T): Promise<T> {
    calls.push(call);
    const held = holds.get(call.op)?.shift();
    const how = failures.get(call.op)?.shift();
    if (held) await held;
    const fail = () => new Error("Google Calendar (gws) failed: no answer in a minute.");
    if (how === "before") throw fail();
    const out = act();
    if (how === "after") throw fail();
    return structuredClone(out);
  }

  const must = (id: string): LessonEvent => {
    const e = events_.get(id);
    if (!e) throw new Error("That calendar event is gone.");
    return e;
  };
  const fields = (e: EventBody) => ({ marker: e.marker, title: e.title, startUtc: e.startUtc, endUtc: e.endUtc, location: e.location, description: e.description });

  const blocksOf = (calendarId: string) => byCalendar.get(calendarId) ?? others;
  const block = (title: string, s: Span): OtherEvent => ({ id: `off${++made}`, title, allDay: s.allDay, start: s.allDay ? s.start : s.startUtc, end: s.allDay ? s.end : s.endUtc, busy: false, myAnswer: "none", ours: false });

  return {
    events_,
    calls,
    calendars_,
    others,
    byCalendar,
    failNext(op, how) {
      failures.set(op, [...(failures.get(op) ?? []), how]);
    },
    hold(op) {
      let release!: () => void;
      const wait = new Promise<void>((resolve) => (release = resolve));
      holds.set(op, [...(holds.get(op) ?? []), wait]);
      return release;
    },
    calendars: () => doing({ op: "calendars" }, () => calendars_),
    list: (fromUtc, toUtc) => doing({ op: "list" }, () => [...events_.values()].filter((e) => Date.parse(e.endUtc) > Date.parse(fromUtc) && Date.parse(e.startUtc) < Date.parse(toUtc))),
    get: (id) => doing({ op: "get", id }, () => events_.get(id) ?? ("gone" as const)),
    create(e) {
      const call: Call = { op: "create" };
      return doing(call, () => {
        const id = `${ids}${++made}`;
        const link = `https://calendar.example/${id}`;
        call.id = id;
        events_.set(id, { id, ...fields(e), link, guests: [], invitedAt: null, confirmed: false });
        return { id, link };
      });
    },
    update: (id, e, notify) =>
      doing({ op: "update", id, notify }, () => {
        const old = events_.get(id);
        if (!old) return "gone" as const;
        events_.set(id, { ...old, ...fields(e), marker: old.marker });
        return "updated" as const;
      }),
    remove: (id, notify) => doing({ op: "remove", id, notify }, () => (events_.delete(id) ? ("removed" as const) : ("gone" as const))),
    invite: (id, email, at) =>
      doing({ op: "invite", id }, () => {
        const e = must(id);
        if (e.guests.some((g) => g.email.toLowerCase() === email.toLowerCase())) return "already" as const;
        e.guests.push({ email, answer: "needsAction" });
        e.invitedAt = at;
        return "invited" as const;
      }),
    markConfirmed: (id) =>
      doing({ op: "markConfirmed", id }, () => {
        must(id).confirmed = true;
      }),
    blockAdd: (calendarId, title, span) =>
      doing({ op: "blockAdd", id: calendarId }, () => {
        blocksOf(calendarId).push(block(title, span));
      }),
    blockCut: (calendarId, seen, left) =>
      doing({ op: "blockCut", id: seen.id }, () => {
        const list = blocksOf(calendarId);
        const i = list.findIndex((e) => e.id === seen.id);
        if (i === -1) throw new Error("That event was just changed in Google Calendar. Look again.");
        const [old] = list.splice(i, 1);
        list.push(...left.map((span, n) => ({ ...block(old.title, span), ...(n === 0 ? { id: old.id } : {}) })));
      }),
    events: (calendarIds) => doing({ op: "events", id: calendarIds.join(",") }, () => byCalendar.get(calendarIds[0]) ?? others),
  };
}
