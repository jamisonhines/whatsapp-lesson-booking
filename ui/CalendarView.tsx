// The Calendar: a month per block, scrolling down. Each day is a square with
// one bar per lesson and per start no lesson takes (earliest on top) in the slot colors; no names. An orange dot: a lesson
// there waits for an answer.
// Tapping a day opens the Timeline on it. Holding one and sliding makes those days busy, or opens them when the
// held one is busy (ui/useHoldDays). The row on top shows another
// instructor's times instead: only open or taken, on the days that were read.
import { useEffect, useRef } from "react";
import type { CalDay } from "../src/free";
import { dayText, type MonthBlock } from "../src/calendar";
import { cn } from "@/lib/utils";
import { dayLooks, type TheirTimes } from "../src/their-times";
import { addDays } from "../src/tz";
import { onStart, type Ask } from "../src/request-view";
import { blocksAt, locked, type Block, type DayChange } from "../src/availability";
import { useHoldDays } from "./useHoldDays";
import { ASKED, BAR, LOOK, SAY } from "./slotStyle";

const monday = (date: string) => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
/** Without the weeks before `from` and after `to`: on the last of a month they would fill the whole screen. */
function knownWeeks(m: MonthBlock, from: string, to: string): MonthBlock {
  const first = monday(from);
  const days = m.days.filter((d) => d >= first && d < addDays(monday(to), 7));
  return { ...m, blanks: days[0] === m.days[0] ? m.blanks : 0, days };
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** An instructor whose times can be shown. */
export type Other = { id: string; name: string; times: TheirTimes };

export function CalendarView({ days, months, today, onDay, others = [], who = null, onWho, starts = [], alone = false, asks = [], minutes = 120, off = [], onChange }: { /** Everything that blocks a day or a time. */ off?: Block[]; /** Several days at once: make them busy or free. None: a hold does nothing. */ onChange?: (c: DayChange) => void; days: CalDay[]; months: MonthBlock[]; today: string; onDay: (date: string) => void; others?: Other[]; /** Whose times: an instructor's id, or null for his own. */ who?: string | null; onWho?: (id: string | null) => void; /** His lesson starts. */ starts?: string[]; /** What instructors ask him, not answered yet. */ asks?: Ask[]; /** How long his lessons are. */ minutes?: number; /** Only the one in `who`, on their own tab: nobody else to pick, and the tab scrolls, not a box in it. */ alone?: boolean }) {
  // One who is no longer there gives way to his own.
  const other = others.find((o) => o.id === who);
  const byDate = new Map(days.map((d) => [d.date, d]));
  const current = useRef<HTMLElement | null>(null);
  const slide = (from: string, to: string, held: string) => {
    const own = (byDate.get(held)?.slots ?? []).filter((s) => s.lessons.length === 0);
    // The held day decides. One that can't be opened here counts as free: closing is what is left to do.
    const open = !own.some((s) => s.color === "free") && own.some((s) => !blocksAt(off, held, s.start, s.minutes).some(locked));
    onChange?.({ from, to, start: null, open });
  };
  const mine = onChange !== undefined && other === undefined && !alone;
  const hold = useHoldDays(mine ? slide : null, today);
  useEffect(() => {
    if (!alone) current.current?.scrollIntoView({ block: "start" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <>
      {others.length === 0 ? null : (
        <div className="whose">
          {alone ? null : (
            <div role="group" aria-label="Whose times">
              {[{ id: null, name: "You" }, ...others].map((o) => (
                <button key={o.id ?? ""} type="button" aria-pressed={o.id === (other?.id ?? null)} onClick={() => onWho?.(o.id)}>
                  {o.name}
                </button>
              ))}
            </div>
          )}
          {other === undefined ? null : other.times.state === "ok" ? (
            <p role={alone ? undefined : "status"}>
              <i aria-hidden className={LOOK.open} /> looks open <i aria-hidden className={LOOK.taken} /> taken, at your lesson starts, until {dayText(other.times.to)}
            </p>
          ) : (
            <p role="status">{other.times.state === "not-shared" ? `${other.name} doesn't share their times with you now.` : `Couldn't check ${other.name}'s times with Google.`}</p>
          )}
        </div>
      )}
      <div ref={hold.ref} className={cn(alone ? "max-w-xl pb-2" : "min-h-0 flex-1 overflow-y-auto px-3 pb-6", mine && "holdable")}>
      {mine ? <p className="pt-3 text-xs text-muted-foreground">Hold a day and slide to make several busy or free.</p> : null}
      {(alone ? months.map((m) => knownWeeks(m, today, other?.times.to ?? today)) : months).map((m) => (
        <section key={m.month} ref={m.month === today.slice(0, 7) ? current : undefined} aria-labelledby={`cal-${m.month}`} className="pt-3">
          <h3 id={`cal-${m.month}`} className="mb-2 text-[15px] font-semibold">
            {m.title}
          </h3>
          <div className="grid grid-cols-[repeat(7,minmax(0,1fr))] gap-1">
            {WEEKDAYS.map((w) => (
              <div key={w} aria-hidden className="pb-0.5 text-center text-[11px] text-muted-foreground">
                {w}
              </div>
            ))}
            {Array.from({ length: m.blanks }, (_, i) => (
              <div key={`b${i}`} aria-hidden />
            ))}
            {m.days.map((date) => {
              const day = byDate.get(date);
              const past = date < today;
              // Another instructor's times have nothing to do with what he is asked.
              const asked = other === undefined ? asks.filter((a) => a.date === date) : [];
              const waits = asked.length > 0 || (other === undefined && !past && (day?.slots ?? []).some((s) => s.lessons.some((l) => l.status === "requested")));
              const bars =
                other !== undefined ? dayLooks(other.times, date, starts).map((s) => ({ start: s.start, bar: LOOK[s.look], say: s.look === "open" ? "looks open" : "taken" }))
                : (day?.slots ?? []).map((s) => ({ start: s.start, bar: cn(BAR[s.color], s.lessons.length === 0 && asked.some((a) => onStart(a, s.start, minutes)) && ASKED), say: SAY[s.color] }));
              const said = bars.map((s) => `${s.start} ${s.say}`).join(", ");
              const label = `${dayText(date)}: ${other !== undefined && said === "" ? "not known" : said}${asked.length === 0 ? "" : `, ${asked.length} to answer`}`;
              return (
                <button
                  key={date}
                  type="button"
                  data-day={date}
                  data-held={hold.held(date) ? "" : undefined}
                  aria-label={label}
                  aria-current={date === today ? "date" : undefined}
                  data-past={past ? "true" : "false"}
                  onClick={() => onDay(date)}
                  className={cn(
                    "relative flex aspect-square min-w-0 flex-col gap-[3px] rounded-lg border border-border bg-card px-1 pb-1 pt-0.5 text-left",
                    // Beside the page's own edges a square is about 40 px on a narrow phone: its bars would be too thin for an outline.
                    !alone && "min-h-12 w-full",
                    past && "opacity-55",
                    date === today && "border-primary",
                  )}
                >
                  <span className={cn("flex-1 text-[11px] font-semibold leading-tight text-muted-foreground", date === today && "text-primary")}>{Number(date.slice(8))}</span>
                  {waits ? <span aria-hidden data-waits className="absolute right-1 top-1 size-[7px] rounded-full bg-[var(--org)]" /> : null}
                  {bars.map((s, i) => <span key={i} aria-hidden className={cn("block h-1.5 rounded-sm", s.bar)} />)}
                </button>
              );
            })}
          </div>
        </section>
      ))}
      </div>
    </>
  );
}
