// The Calendar: a month per block, scrolling down. Each day is a square with
// one bar per start in settings.md (earliest on top) in the slot colors; no names.
// Tapping a day opens the Timeline on it. Read-only.
import { useEffect, useRef } from "react";
import type { CalDay } from "../src/free";
import { dayText, type MonthBlock } from "../src/calendar";
import { cn } from "@/lib/utils";
import { BAR, SAY } from "./slotStyle";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function CalendarView({ days, months, today, onDay }: { days: CalDay[]; months: MonthBlock[]; today: string; onDay: (date: string) => void }) {
  const byDate = new Map(days.map((d) => [d.date, d]));
  const current = useRef<HTMLElement | null>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "start" });
  }, []);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
      {months.map((m) => (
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
              const label = `${dayText(date)}: ${day === undefined ? "" : day.slots.map((s) => `${s.start} ${SAY[s.color]}`).join(", ")}`;
              return (
                <button
                  key={date}
                  type="button"
                  aria-label={label}
                  aria-current={date === today ? "date" : undefined}
                  data-past={past ? "true" : "false"}
                  onClick={() => onDay(date)}
                  className={cn(
                    "flex aspect-square min-h-10 min-w-0 flex-col gap-[3px] rounded-lg border border-border bg-card px-1 pb-1 pt-0.5 text-left",
                    past && "opacity-55",
                    date === today && "border-primary",
                  )}
                >
                  <span className={cn("flex-1 text-[11px] font-semibold leading-tight text-muted-foreground", date === today && "text-primary")}>{Number(date.slice(8))}</span>
                  {day?.slots.map((s) => <span key={s.start} aria-hidden className={cn("block h-[5px] rounded-sm", BAR[s.color])} />)}
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
