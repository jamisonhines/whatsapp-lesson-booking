// The Timeline: one card per day, scrolling down; each slot with who, sport,
// people and status; runs of empty days fold into one line. Opens on the day
// tapped in the Calendar (highlighted), else today. Tapping a name opens that
// booking's chat. Changes nothing; while the calendar sync is on, each day links
// to Google Calendar, where days off are kept.
import { useEffect, useRef } from "react";
import type { CalDay, CalSlot, SlotLesson } from "../src/free";
import { dayText, googleDayUrl, slotCounts, timelineItems } from "../src/calendar";
import { LESSON_STATUS_LABEL, SPORT_LABEL } from "../src/view";
import { cn } from "@/lib/utils";
import { ROW } from "./slotStyle";

const ROW_BASE = "flex min-h-11 items-stretch rounded-lg";
const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const TIME = "w-14 shrink-0 pl-2.5 pt-2 text-xs font-bold";

function details(l: SlotLesson): string {
  const people = `${l.people} ${l.people === 1 ? "person" : "people"}`;
  return [SPORT_LABEL[l.sport], people, l.meet].filter((x) => x !== null && x !== "").join(", ");
}

function LessonRow({ l, onOpen }: { l: SlotLesson; onOpen: (id: string) => void }) {
  return (
    <div className={cn(ROW_BASE, ROW[l.status])}>
      <div className={TIME}>{l.start}</div>
      <button type="button" onClick={() => onOpen(l.bookingId)} className="min-w-0 flex-1 py-1.5 pr-2 text-left">
        <b className="block truncate text-[13px]">{l.client}</b>
        <small className="block text-xs opacity-85">{details(l)}</small>
      </button>
      <span className="mr-2 self-center rounded-full bg-black/15 px-2 py-0.5 text-[11px] font-bold">{LESSON_STATUS_LABEL[l.status]}</span>
    </div>
  );
}

function Slot({ s, onOpen }: { s: CalSlot; onOpen: (id: string) => void }) {
  if (s.lessons.length > 0) {
    return (
      <>
        {s.lessons.length > 1 ? <p className="px-1 text-xs font-semibold text-amber-600 dark:text-amber-400">{`${s.lessons.length === 2 ? "Two" : s.lessons.length} lessons at ${s.start}`}</p> : null}
        {s.lessons.map((l) => (
          <LessonRow key={`${l.bookingId}-${l.lessonId}`} l={l} onOpen={onOpen} />
        ))}
      </>
    );
  }
  return (
    <div className={cn(ROW_BASE, ROW[s.color])}>
      <div className={TIME}>{s.start}</div>
      <div className="flex-1 py-2 pr-2 text-[13px]">
        <b>{s.color === "away" ? "Off" : "Free"}</b>
        {s.away === null ? null : <small className="block text-xs">{s.away}</small>}
      </div>
    </div>
  );
}

function DayCard({ day, today, past, focused, availability, minutes, onOpen }: { day: CalDay; today: boolean; past: boolean; focused: boolean; availability: boolean; minutes: number; onOpen: (id: string) => void }) {
  const name = today ? `Today, ${dayText(day.date)}` : dayText(day.date);
  const wholeOff = day.wholeDayOff !== null && day.slots.every((s) => s.lessons.length === 0);
  return (
    <article
      aria-label={name}
      data-date={day.date}
      data-focus={focused ? "true" : "false"}
      className={cn("mb-2.5 overflow-hidden rounded-xl border border-border bg-card pb-1.5", past && "opacity-60", focused && "outline outline-2 outline-foreground")}
    >
      <header className={cn("flex flex-wrap items-baseline justify-between gap-x-3 px-3 pb-1.5 pt-2.5 font-bold", today && "text-primary")}>
        <span>{name}</span>
        <span className="dayside">
          <span className="text-xs font-normal text-muted-foreground">{slotCounts(day)}</span>
          {availability ? (
            <a className="avail" href={googleDayUrl(day.date)} target="_blank" rel="noreferrer">
              Availability
            </a>
          ) : null}
        </span>
      </header>
      <div className="flex flex-col gap-1.5 px-2">
        {wholeOff ? (
          <div className={cn(ROW_BASE, ROW.away)}>
            <div className={TIME}>all day</div>
            <div className="flex-1 py-2 pr-2 text-[13px]">
              <b>Day off</b>
              <small className="block text-xs">{day.wholeDayOff}</small>
            </div>
          </div>
        ) : (
          day.slots.map((s, i) => (
            <div key={s.start} className="contents">
              {/* A gap between one lesson's end and the next start. */}
              {i > 0 && toMinutes(day.slots[i - 1].start) + minutes < toMinutes(s.start) ? <p className="pl-14 text-[11px] text-muted-foreground">break</p> : null}
              <Slot s={s} onOpen={onOpen} />
            </div>
          ))
        )}
      </div>
    </article>
  );
}

/** `minutes`: how long a lesson is (settings.md). */
export function TimelineView({ days, today, focus, availability, minutes, onOpen }: { days: CalDay[]; today: string; focus: string | null; availability: boolean; minutes: number; onOpen: (bookingId: string) => void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const target = focus ?? today;
  useEffect(() => {
    box.current?.querySelector(`[data-date="${target}"]`)?.scrollIntoView({ block: "start" });
  }, [target]);
  return (
    <div ref={box} className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 pt-3">
      {timelineItems(days, today, focus).map((item) =>
        item.kind === "day" ? (
          <DayCard key={item.day.date} day={item.day} today={item.today} past={item.past} focused={item.day.date === focus} availability={availability} minutes={minutes} onOpen={onOpen} />
        ) : (
          <p key={item.from} className={cn("mb-2.5 rounded-xl border border-dashed border-border px-3 py-2.5 text-[13px] text-muted-foreground", item.past && "opacity-60")}>
            {item.label}
          </p>
        ),
      )}
    </div>
  );
}
