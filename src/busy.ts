// What the instructor's other calendars hold, as blocked times. A timed event on a busy
// calendar blocks its own hours; an all-day one on an all-day-blocks calendar
// blocks its days, even when Google marks it Free. On a blocked calendar (days off)
// every event blocks. It warns when offering; it never locks. Pure.
import type { OtherEvent } from "./connector";
import type { DayOff } from "./daysoff";
import { endTime } from "./format";
import { addDays, utcToWall } from "./tz";

export type CalBlock = DayOff & { kind: "blocked" | "busy"; title: string; /** Why it can't be opened from the page (OtherEvent). */ fixed?: "guests" | "main" };

/** Blocked hours from other calendars, one entry per day an event is on, as day-off entries ("Blocked: <title>" or "busy: <title>"). Ours and declined events are skipped. On a blocked calendar every other event blocks, busy or free. Elsewhere timed free events are skipped, and an all-day event blocks only on an all-day-blocks calendar. All-day events block each day they cover. */
export function calendarBlocks(byCalendar: { calendarId: string; events: OtherEvent[] }[], s: { busyCalendars: string[]; allDayBlocks: string[]; blockedCalendars: string[]; timeZone: string }, from: string, to: string): CalBlock[] {
  // Keyed, so an event that is on two calendars gives one reason.
  const out = new Map<string, CalBlock>();
  const block = (d: CalBlock) => out.set(JSON.stringify(d), d);
  for (const { calendarId, events } of byCalendar) {
    const blocked = s.blockedCalendars.includes(calendarId);
    const kind = blocked ? "blocked" : "busy";
    for (const e of events) {
      if (e.ours || e.myAnswer === "declined") continue;
      const title = e.title.trim() || "(no title)";
      const fixed = blocked && e.fixed ? { fixed: e.fixed } : {};
      const what = `${blocked ? "Blocked" : "busy"}: ${title}`;
      if (e.allDay) {
        if (!blocked && !s.allDayBlocks.includes(calendarId)) continue;
        // The end date is the day after the last one.
        for (let date = e.start > from ? e.start : from; date < e.end && date <= to; date = addDays(date, 1)) block({ date, from: null, to: null, what, kind, title, ...fixed });
        continue;
      }
      if (!blocked && (!e.busy || !s.busyCalendars.includes(calendarId))) continue;
      const [begins, ends] = [utcToWall(new Date(e.start).toISOString(), s.timeZone), utcToWall(new Date(e.end).toISOString(), s.timeZone)];
      for (let date = begins.date > from ? begins.date : from; date <= ends.date && date <= to; date = addDays(date, 1)) {
        const first = date === begins.date ? begins.time : "00:00";
        if (date === ends.date && ends.time === "00:00" && date !== begins.date) break;
        // An end at midnight, or on a later day, is 00:00: to the end of the day. One with no length still takes its minute.
        const last = date !== ends.date ? "00:00" : ends.time === first ? endTime(first, 1)! : ends.time;
        block({ date, from: first, to: last, what, kind, title, ...fixed });
      }
    }
  }
  return [...out.values()].sort((a, b) => `${a.date} ${a.from ?? ""}`.localeCompare(`${b.date} ${b.from ?? ""}`));
}
