// A tap in the Timeline or the Calendar that makes a time or a day busy or free. It is
// written to the first of settings.md's days_off_calendars, or to days-off.md with none
// or with the sync off; opening works in all of them. Only from the page: no command
// and no AI calls it. What a tap means is worked out in src/availability.ts.
import { z } from "zod";
import { asSpans, BUSY, changeDays, closing, cutEvent, type Block, type Ctx, type DayChange } from "./availability";
import { isDate, isTime, type Booking } from "./booking";
import { calendarBlocks } from "./busy";
import type { CalendarConnector } from "./connector";
import { addDayOff, parseDaysOff, removeDayOff, type DayOff } from "./daysoff";
import { MAX_DAYS } from "./free";
import type { Rules } from "./rules";
import { syncState, type CalendarSettings, type Settings } from "./settings";
import { addDays, utcToWall, wallToUtc } from "./tz";

const date = z.string().refine(isDate, "Not a date (yyyy-mm-dd)");
export const availabilityContract = {
  /** `start`: one of his starts, on one day; null: every free time of these days (`open`: everything that blocks them). */
  availability_set: {
    input: z.object({ from: date, to: date, start: z.string().refine(isTime, "Not a time (hh:mm)").nullable(), open: z.boolean(), what: z.string().max(200).optional() }).strict(),
    output: z.object({ ok: z.literal(true) }),
  },
};

export type AvailabilityDeps = {
  oneAtATime: <T>(key: string, work: () => Promise<T>) => Promise<T>;
  settings: () => Promise<{ settings: Settings; problems: string[] }>;
  rules: () => Promise<Rules>;
  rows: (rules: Rules) => Promise<Booking[]>;
  makeConnector: (c: CalendarSettings) => CalendarConnector;
  daysOff: { read: () => Promise<string>; write: (md: string) => Promise<void> };
  /** Reads the calendars again for the page, so the answer is not followed by what was there before. */
  refresh: () => Promise<void>;
  /** After a change: the other pages, and the times instructors see. */
  changed: () => void;
};

export function availabilityHandlers(deps: AvailabilityDeps) {
  async function set(c: DayChange): Promise<void> {
    if (c.from > c.to || addDays(c.from, MAX_DAYS) <= c.to) throw new Error(`At most ${MAX_DAYS} days at a time`);
    if (c.start !== null && c.from !== c.to) throw new Error("A time is changed on one day at a time.");
    const { settings: s, problems } = await deps.settings();
    const rules = await deps.rules();
    if (c.start !== null && !rules.starts.includes(c.start)) throw new Error(`${c.start} is not one of your lesson starts.`);
    const today = utcToWall(new Date().toISOString(), s.timeZone).date;
    if (c.to < today) throw new Error("That day is over.");
    const ctx: Ctx = { rows: await deps.rows(rules), rules, today };

    const calendars = syncState(s, problems).on ? s.calendar.blockedCalendars : [];
    const connector = calendars.length > 0 ? deps.makeConnector(s.calendar) : null;
    const [fromUtc, toUtc] = [wallToUtc(c.from, "00:00", s.timeZone), wallToUtc(addDays(c.to, 1), "00:00", s.timeZone)];
    // Every read before the first write.
    const md = await deps.daysOff.read();
    const inFile = parseDaysOff(md).items;
    const found = connector === null ? [] : await Promise.all(calendars.map(async (calendarId) => ({ calendarId, events: await connector.events([calendarId], fromUtc, toUtc) })));

    if (c.open) {
      for (const { calendarId, events } of found)
        for (const e of events) {
          if (e.ours || e.fixed !== undefined || e.myAnswer === "declined") continue;
          const left = cutEvent(e, c, ctx, s.timeZone);
          if (left !== null) await connector!.blockCut(calendarId, e, left);
        }
      const left = changeDays(c, inFile, ctx);
      if (left.length !== inFile.length || left.some((d, i) => d !== inFile[i])) await deps.daysOff.write(rewrite(md, inFile, left));
      return;
    }
    const off: Block[] = [...inFile, ...calendarBlocks(found, { ...s.calendar, timeZone: s.timeZone }, c.from, c.to)];
    const add = closing({ ...c, what: c.what ?? BUSY }, off, ctx);
    if (connector === null) {
      if (add.length > 0) await deps.daysOff.write(add.reduce(addDayOff, md));
      return;
    }
    for (const { what, span } of asSpans(add, s.timeZone)) await connector.blockAdd(calendars[0]!, what, span);
  }

  return {
    // One at a time: each starts from what the one before it left.
    availability_set: (c: DayChange) =>
      deps.oneAtATime("availability.queue", async () => {
        try {
          await set(c);
        } catch (cause) {
          // Part of it may be written, so the times others see are made again too.
          await deps.refresh();
          deps.changed();
          throw cause;
        }
        await deps.refresh();
        deps.changed();
        return { ok: true as const };
      }),
  };
}

/** days-off.md with the entries that are gone taken out and the new ones put in; every other line stays as it is. */
function rewrite(md: string, was: DayOff[], now: DayOff[]): string {
  // removeDayOff takes every entry of that day and start: once for each, and one that was to stay goes back in.
  const gone = new Map(was.filter((d) => !now.includes(d)).map((d) => [`${d.date} ${d.from}`, d]));
  const out = [...gone.values()].reduce((text, d) => removeDayOff(text, d.date, d.from), md);
  const there = parseDaysOff(out).items.map((d) => JSON.stringify(d));
  return now.filter((d) => {
    const i = there.indexOf(JSON.stringify({ date: d.date, from: d.from, to: d.to, what: d.what }));
    if (i !== -1) there.splice(i, 1);
    return i === -1;
  }).reduce(addDayOff, out);
}
