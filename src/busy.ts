// What the instructor's other calendars hold, as blocked lesson slots. A timed event on a busy
// calendar blocks the slots it overlaps; an all-day one on an all-day-blocks calendar
// blocks its days, even when Google marks it Free. On a blocked calendar (days off)
// every event blocks. It warns when offering; it never locks. Pure.
import type { OtherEvent } from "./connector";
import type { DayOff } from "./daysoff";
import { endTime } from "./format";
import type { Rules } from "./rules";
import { addDays, wallToUtc } from "./tz";

export type CalBlock = DayOff & { kind: "blocked" | "busy"; title: string };

/** Blocked lesson slots (the starts and length in settings.md) from other calendars, as day-off entries ("Blocked: <title>" or "busy: <title>"). Ours and declined events are skipped. On a blocked calendar every other event blocks, busy or free. Elsewhere timed free events are skipped, and an all-day event blocks only on an all-day-blocks calendar. All-day events block each day they cover. */
export function calendarBlocks(byCalendar: { calendarId: string; events: OtherEvent[] }[], s: { busyCalendars: string[]; allDayBlocks: string[]; blockedCalendars: string[]; timeZone: string }, from: string, to: string, rules: Rules): CalBlock[] {
  const slots: { date: string; start: string; begins: number; ends: number }[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    for (const start of rules.starts) {
      const begins = Date.parse(wallToUtc(date, start, s.timeZone));
      slots.push({ date, start, begins, ends: begins + rules.lessonMinutes * 60_000 });
    }
  }
  // Keyed, so an event that is on two calendars gives one reason.
  const out = new Map<string, CalBlock>();
  const block = (d: CalBlock) => out.set(JSON.stringify(d), d);
  for (const { calendarId, events } of byCalendar) {
    const blocked = s.blockedCalendars.includes(calendarId);
    const kind = blocked ? "blocked" : "busy";
    for (const e of events) {
      if (e.ours || e.myAnswer === "declined") continue;
      const title = e.title.trim() || "(no title)";
      const what = `${blocked ? "Blocked" : "busy"}: ${title}`;
      if (e.allDay) {
        if (!blocked && !s.allDayBlocks.includes(calendarId)) continue;
        // The end date is the day after the last one.
        for (let date = e.start > from ? e.start : from; date < e.end && date <= to; date = addDays(date, 1)) block({ date, from: null, to: null, what, kind, title });
        continue;
      }
      if (!blocked && (!e.busy || !s.busyCalendars.includes(calendarId))) continue;
      const [begins, ends] = [Date.parse(e.start), Date.parse(e.end)];
      for (const slot of slots) if (begins < slot.ends && slot.begins < ends) block({ date: slot.date, from: slot.start, to: endTime(slot.start, rules.lessonMinutes), what, kind, title });
    }
  }
  return [...out.values()].sort((a, b) => `${a.date} ${a.from ?? ""}`.localeCompare(`${b.date} ${b.from ?? ""}`));
}
