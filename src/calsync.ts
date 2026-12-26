// The calendar sync: compare the wanted lessons with the marked events Google
// holds, say what to change, then change it. Planning is pure; runSync is the
// only part that writes, through the connector. No file access.
import type { Booking, Lesson } from "./booking";
import { dayText } from "./calendar";
import type { CalendarConnector, EventGuest, LessonEvent } from "./connector";
import { eventFor, frozen, inWindow, markerOf, wanted, whyNot, type EventBody } from "./lesson-event";
import type { PlaceSettings } from "./settings";
import { utcToWall } from "./tz";

type Field = "title" | "time" | "location" | "description";

export type Action =
  | { op: "create"; marker: string; body: EventBody }
  | { op: "update"; marker: string; id: string; body: EventBody; notify: boolean; changed: Field[] }
  | { op: "remove"; marker: string; id: string; notify: boolean; why: "not wanted" | "duplicate" };
/** `who`: the first name of the lesson's first person. */
export type Confirmation = { bookingId: string; lessonId: string; eventId: string; who: string };
export type LessonCal =
  | { state: "in"; link: string | null; guests: EventGuest[]; invitedAt: string | null; confirmed: boolean }
  | { state: "waiting" }
  | { state: "failed"; why: string }
  | { state: "frozen"; why: string; event: { link: string | null } | null }
  | { state: "none"; why: string };
export type SyncInput = { bookings: Booking[]; events: LessonEvent[]; today: string; now: string; place: PlaceSettings; /** How long a lesson is (settings.md). */ lessonMinutes: number; instructorName: (id: string) => string };
/** What the page gets. Defined here (not in server.ts) so src/cal-words.ts can use it; server.ts re-exports it. */
export type CalendarView = { on: boolean; why: string | null; lastRun: string | null; error: string | null; confirmHours: number; lessons: Record<string, LessonCal> };

/** The fields that differ, however Google writes them back; [] when the same. */
export function sameEvent(e: LessonEvent, body: EventBody): Field[] {
  const place = (s: string | null) => (s ?? "").trim();
  const text = (s: string | null) => (s ?? "").replace(/\r\n/g, "\n").trim();
  const changed: Field[] = [];
  if (e.title !== body.title) changed.push("title");
  if (Date.parse(e.startUtc) !== Date.parse(body.startUtc) || Date.parse(e.endUtc) !== Date.parse(body.endUtc)) changed.push("time");
  if (place(e.location) !== place(body.location)) changed.push("location");
  if (text(e.description) !== text(body.description)) changed.push("description");
  return changed;
}

const firstWord = (name: string) => name.trim().split(/\s+/)[0];

/** The first person on the lesson, in the order the event names them; else the booking's client. */
function whoOf(b: Booking, l: Lesson): string {
  const first = [...b.guests, ...b.past_guests].find((g) => l.guests.includes(g.id));
  return firstWord(first?.name ?? b.client);
}

/** Sorts the copies of one lesson's event: the one kept comes first (most guests, then the smallest id). The invite adds its guest to that one, and the sync removes the others. */
export const keptFirst = (x: LessonEvent, y: LessonEvent) => y.guests.length - x.guests.length || (x.id < y.id ? -1 : 1);

/** Whether a change to this event should email its guests: only with a guest, and only before it has ended. */
export const tells = (e: LessonEvent, now: string) => e.guests.length > 0 && Date.parse(e.endUtc) > Date.parse(now);

export function planSync(i: SyncInput): { actions: Action[]; confirmations: Confirmation[]; lessons: Record<string, LessonCal> } {
  const actions: Action[] = [];
  const confirmations: Confirmation[] = [];
  const lessons: Record<string, LessonCal> = {};

  const byMarker = new Map<string, LessonEvent[]>();
  for (const e of i.events) byMarker.set(e.marker, [...(byMarker.get(e.marker) ?? []), e]);
  for (const copies of byMarker.values()) copies.sort(keptFirst);
  const invited = new Set([...byMarker].filter(([, copies]) => copies[0].guests.length > 0).map(([marker]) => marker));

  /** Events outside the window are never touched, even when the list was drawn wider. */
  const remove = (e: LessonEvent, why: "not wanted" | "duplicate") => {
    if (inWindow(utcToWall(e.startUtc, i.place.timeZone).date, i.today)) actions.push({ op: "remove", marker: e.marker, id: e.id, notify: tells(e, i.now), why });
  };

  /** Markers that are wanted, or left exactly as they are: nothing of theirs is removed as unwanted. */
  const spoken = new Set<string>();
  const frozenIds = new Set(i.bookings.filter(frozen).map((b) => b.id));

  for (const b of i.bookings) {
    for (const l of b.slots) {
      const marker = markerOf(b.id, l.id);
      const [event, ...extra] = byMarker.get(marker) ?? [];
      const listed = b.status !== "cancelled";

      if (!wanted(b, l, i.today, invited)) {
        if (!listed) continue;
        const why = whyNot(b, l, i.today, invited, i.instructorName)!;
        lessons[marker] = frozen(b) && !b.sample ? { state: "frozen", why, event: event ? { link: event.link } : null } : { state: "none", why };
        continue;
      }

      spoken.add(marker);
      const body = eventFor(b, l, i.place, i.lessonMinutes);
      if (!event) {
        actions.push({ op: "create", marker, body });
        lessons[marker] = { state: "waiting" };
        continue;
      }
      const changed = sameEvent(event, body);
      if (changed.length > 0) actions.push({ op: "update", marker, id: event.id, body, notify: tells(event, i.now), changed });
      for (const copy of extra) remove(copy, "duplicate");
      lessons[marker] = { state: "in", link: event.link, guests: event.guests, invitedAt: event.invitedAt, confirmed: event.confirmed };
      // A Yes is to the time they were invited to: not one that is about to move.
      if (l.status === "offered" && !event.confirmed && !changed.includes("time") && event.guests.some((g) => g.answer === "accepted")) {
        confirmations.push({ bookingId: b.id, lessonId: l.id, eventId: event.id, who: whoOf(b, l) });
      }
    }
  }

  // What is left: unwanted lessons, deleted lessons and deleted bookings. A frozen booking keeps all of its events.
  for (const [marker, copies] of byMarker) {
    if (spoken.has(marker) || frozenIds.has(marker.split("/")[0])) continue;
    for (const e of copies) remove(e, "not wanted");
  }

  return { actions, confirmations, lessons };
}

/** One line for a dry run and the status, like "create Tomas, Fri 22 Jan 10:00 (snowboard)". */
export function describeAction(a: Action, bookings: Booking[]): string {
  const [bookingId, lessonId] = a.marker.split("/");
  const b = bookings.find((x) => x.id === bookingId);
  const l = b?.slots.find((x) => x.id === lessonId);
  const verb = a.op === "update" ? "change" : a.op === "remove" && a.why === "duplicate" ? "remove a second copy of" : a.op;
  if (!b) return `${verb} lesson ${lessonId} of the deleted booking ${bookingId}`;
  if (!l) return `${verb} ${b.client}, deleted lesson ${lessonId}`;
  const when = l.date === null ? "no date" : `${dayText(l.date)}${l.start === null ? "" : ` ${l.start}`}`;
  const tail = a.op === "update" ? `: ${a.changed.join(", ")}` : "";
  const email = a.op !== "create" && a.notify ? ", emails the guest" : "";
  return `${verb} ${b.client}, ${when} (${l.sport})${tail}${email}`;
}

/** Carries the plan out, one write after another. A failed one is noted and the rest carry on. Once `stopped` says so, nothing more is written. */
export async function runSync(c: CalendarConnector, plan: ReturnType<typeof planSync>, stopped: () => boolean = () => false): Promise<{ lessons: Record<string, LessonCal>; failures: { marker: string; why: string }[] }> {
  const lessons = { ...plan.lessons };
  const failures: { marker: string; why: string }[] = [];
  const create = async (marker: string, body: EventBody) => {
    const { link } = await c.create(body);
    lessons[marker] = { state: "in", link, guests: [], invitedAt: null, confirmed: false };
  };
  for (const a of plan.actions) {
    if (stopped()) break;
    try {
      if (a.op === "create") await create(a.marker, a.body);
      else if (a.op === "remove") await c.remove(a.id, a.notify);
      else if ((await c.update(a.id, a.body, a.notify)) === "gone" && !stopped()) await create(a.marker, a.body);
    } catch (cause) {
      const why = (cause as Error).message;
      failures.push({ marker: a.marker, why });
      // A second copy that stays does not make the lesson itself a failure.
      if (lessons[a.marker] && !(a.op === "remove" && a.why === "duplicate")) lessons[a.marker] = { state: "failed", why };
    }
  }
  return { lessons, failures };
}
