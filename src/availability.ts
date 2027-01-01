// Making a time or a day busy or free from the Timeline and the Calendar: what a tap
// means for the days off, in days-off.md's shape (one entry per day) and for the events
// of a days-off calendar. Lessons are never touched. Pure: no files, no Google.
import type { Booking } from "./booking";
import type { OtherEvent } from "./connector";
import type { DayOff } from "./daysoff";
import { blockMeets, calendarDays } from "./free";
import type { Rules } from "./rules";
import { addDays, wallToUtc } from "./tz";

/** A day off with where it is from. No `kind`: days-off.md. `blocked`: a days-off calendar. `busy`: another calendar. `rule`: one_day_per_week. `fixed`: why an event of a days-off calendar can't be changed here. */
export type Block = DayOff & { kind?: "blocked" | "busy" | "rule"; title?: string; fixed?: "guests" | "main" };
/** `start`: one of his starts, on one day; null: whole days. `what`: the reason to close with. */
export type DayChange = { from: string; to: string; start: string | null; open: boolean; what?: string };
/** Where a changed event goes. All-day: dates, the end exclusive. */
export type Span = { allDay: true; start: string; end: string } | { allDay: false; startUtc: string; endUtc: string; timeZone: string };
export type Ctx = { rows: Booking[]; rules: Rules; today: string };

/** What a block made by a tap is called. */
export const BUSY = "Busy";

const DAY_END = 24 * 60;
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
/** days-off.md has no 24:00. */
const clock = (m: number) => (m >= DAY_END ? "23:59" : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);

/** The minutes of the day a start of his takes. */
const taken = (start: string, rules: Rules) => ({ from: minutes(start), to: Math.min(minutes(start) + rules.lessonMinutes, DAY_END) });
/** The minutes a block for one start takes: no more than up to the next start, which must not close with it. */
function closed(start: string, rules: Rules) {
  const { from, to } = taken(start, rules);
  return { from, to: Math.min(to, ...rules.starts.map(minutes).filter((m) => m > from)) };
}

const datesOf = (c: DayChange, today: string): string[] => {
  const out: string[] = [];
  for (let d = c.from < today ? today : c.from; d <= c.to; d = addDays(d, 1)) out.push(d);
  return out;
};

/** Whether this can't be opened from the page. */
export const locked = (b: Block): boolean => b.kind === "busy" || b.kind === "rule" || b.fixed !== undefined;

/** The blocks that take any of a start's time. */
export const blocksAt = (off: Block[], date: string, start: string, length: number): Block[] =>
  off.filter((b) => b.date === date && (b.from === null || b.to === null || blockMeets({ from: b.from, to: b.to }, minutes(start), minutes(start) + length)));

/** The reason as he wrote it; null for a block with none. */
function reason(b: Block): string | null {
  const said = b.kind === "rule" ? b.what.replace("Blocked: one of", "Only one of") : (b.title ?? b.what);
  return said === BUSY || said === "(no title)" ? null : said;
}
const SOURCE = { guests: "It has guests: change it in Google Calendar.", main: "It is in your main calendar: change it there." };
/** The small line under Busy. `where`: also why it can't be opened here. */
export function blockWords(blocks: Block[], where: boolean): string | null {
  const words = blocks.flatMap((b) => {
    const why = reason(b);
    if (!where || !locked(b)) return why === null ? [] : [why];
    if (b.kind === "rule") return [`${why} in a week. Change it in Settings.`];
    if (b.kind === "busy") return [`In another calendar${why === null ? "" : `: ${why}`}. Change it there.`];
    return [`${why === null ? "" : `${why}. `}${SOURCE[b.fixed!]}`];
  });
  return words.length === 0 ? null : [...new Set(words)].join("; ");
}
/** The reason to keep when these are opened, for closing again. */
export function keptReason(blocks: Block[]): string | undefined {
  const words = [...new Set(blocks.filter((b) => !locked(b)).flatMap((b) => reason(b) ?? []))].join("; ").slice(0, 200);
  return words === "" ? undefined : words;
}

/** What to add to close these days: nothing where he is off already or has a lesson. */
export function closing(c: DayChange, off: Block[], { rows, rules, today }: Ctx): DayOff[] {
  const dates = datesOf(c, today);
  if (dates.length === 0) return [];
  const what = c.what?.replace(/\s+/g, " ").trim().slice(0, 200) || BUSY;
  // One this page can't open may end by itself, so it does not count as off.
  const mine = off.filter((b) => !locked(b));
  return calendarDays(rows, mine, dates[0], dates[dates.length - 1], rules).days.flatMap((day): DayOff[] => {
    if (c.start === null && day.slots.every((s) => s.lessons.length === 0)) return day.wholeDayOff === null ? [{ date: day.date, from: null, to: null, what }] : [];
    return day.slots
      .filter((s) => s.color === "free" && (c.start === null || s.start === c.start))
      .map((s) => {
        const at = closed(s.start, rules);
        return { date: day.date, from: s.start, to: clock(at.to), what };
      });
  });
}

/** One day's entry without a start: what is left of it. */
function without(b: Block, start: string, rules: Rules): Block[] {
  const gap = taken(start, rules);
  if (b.from === null || b.to === null)
    // The day's other times, each on its own, as a tap would have made them.
    return others(start, rules).map((s) => ({ ...b, from: s, to: clock(closed(s, rules).to) }));
  const [from, to] = [minutes(b.from), b.to <= b.from ? DAY_END : minutes(b.to)];
  return [...(from < gap.from ? [{ ...b, to: clock(gap.from) }] : []), ...(gap.to < to ? [{ ...b, from: clock(gap.to) }] : [])];
}
/** His starts that don't meet this one. */
const others = (start: string, rules: Rules) => {
  const gap = taken(start, rules);
  return rules.starts.filter((s) => s !== start && (taken(s, rules).from >= gap.to || closed(s, rules).to <= gap.from));
};

/** When he could teach on these days: each start no lesson takes. Opening a day opens these, so a timed block beside them (a dinner) stays. */
function openings(dates: string[], rows: Booking[], rules: Rules): { date: string; start: string }[] {
  if (dates.length === 0) return [];
  return calendarDays(rows, [], dates[0], dates[dates.length - 1], rules).days.flatMap((day) => day.slots.filter((s) => s.lessons.length === 0).map((s) => ({ date: day.date, start: s.start })));
}

/** The days off after a tap, per day: days-off.md's own entries, and what the page shows until the server has answered. */
export function changeDays(c: DayChange, off: Block[], ctx: Ctx): Block[] {
  if (!c.open) return [...off, ...closing(c, off, ctx)];
  const dates = new Set(datesOf(c, ctx.today));
  const at = c.start === null ? openings([...dates], ctx.rows, ctx.rules) : [];
  return off.flatMap((b) => {
    if (!dates.has(b.date) || locked(b)) return [b];
    if (c.start === null) return b.from === null || at.some((o) => blocksAt([b], o.date, o.start, ctx.rules.lessonMinutes).length > 0) ? [] : [b];
    return blocksAt([b], b.date, c.start, ctx.rules.lessonMinutes).length === 0 ? [b] : without(b, c.start, ctx.rules);
  });
}

/** closing()'s entries as events: whole days next to each other are one. */
export function asSpans(days: DayOff[], timeZone: string): { what: string; span: Span }[] {
  const out: { what: string; span: Span }[] = [];
  for (const d of days) {
    const last = out[out.length - 1];
    if (d.from === null || d.to === null) {
      if (last?.span.allDay && last.span.end === d.date && last.what === d.what) last.span.end = addDays(d.date, 1);
      else out.push({ what: d.what, span: { allDay: true, start: d.date, end: addDays(d.date, 1) } });
    } else out.push({ what: d.what, span: timed(d.date, minutes(d.from), d.to === "23:59" ? DAY_END : minutes(d.to), timeZone) });
  }
  return out;
}
const timed = (date: string, from: number, to: number, timeZone: string): Span => ({
  allDay: false,
  startUtc: wallToUtc(date, clock(from), timeZone),
  endUtc: to >= DAY_END ? wallToUtc(addDays(date, 1), "00:00", timeZone) : wallToUtc(date, clock(to), timeZone),
  timeZone,
});

/** What is left of an event of a days-off calendar once these days, or this start, are open: null when it stays as it is, [] when nothing is left. */
export function cutEvent(e: Pick<OtherEvent, "allDay" | "start" | "end">, c: DayChange, { rows, rules, today }: Ctx, timeZone: string): Span[] | null {
  const from = c.from < today ? today : c.from;
  if (from > c.to) return null;
  const after = addDays(c.to, 1);
  if (e.allDay) {
    if (e.start >= after || e.end <= from) return null;
    const days: Span[] = [];
    if (e.start < from) days.push({ allDay: true, start: e.start, end: from });
    if (e.end > after) days.push({ allDay: true, start: after, end: e.end });
    if (c.start !== null) days.push(...others(c.start, rules).map((s) => timed(from, closed(s, rules).from, closed(s, rules).to, timeZone)));
    return days;
  }
  const at = c.start === null ? null : taken(c.start, rules);
  const gap = at === null ? { startUtc: wallToUtc(from, "00:00", timeZone), endUtc: wallToUtc(after, "00:00", timeZone) } : (timed(from, at.from, at.to, timeZone) as Extract<Span, { allDay: false }>);
  const ms = Date.parse;
  const [start, end] = [ms(e.start), ms(e.end)];
  // One with no length still takes its minute (calendarBlocks).
  if (start >= ms(gap.endUtc) || Math.max(end, start + 60_000) <= ms(gap.startUtc)) return null;
  if (at === null) {
    const meets = openings(datesOf(c, today), rows, rules).some((o) => {
      const { from: a, to: b } = taken(o.start, rules);
      const t = timed(o.date, a, b, timeZone) as Extract<Span, { allDay: false }>;
      return start < ms(t.endUtc) && Math.max(end, start + 60_000) > ms(t.startUtc);
    });
    if (!meets) return null;
  }
  const left: Span[] = [];
  if (start < ms(gap.startUtc)) left.push({ allDay: false, startUtc: e.start, endUtc: gap.startUtc, timeZone });
  if (end > ms(gap.endUtc)) left.push({ allDay: false, startUtc: gap.endUtc, endUtc: e.end, timeZone });
  return left;
}
