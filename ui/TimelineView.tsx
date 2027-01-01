// The Timeline: one card per day, scrolling down; each slot with who, sport,
// people and status; runs of empty days fold into one line. Opens on the day
// tapped in the Calendar (highlighted), else today. Tapping a name opens that
// booking's chat. A lesson an instructor asks him about stands in its own block, with the answer in it
// (AskBlock in ui/Requests.tsx). Nothing else changes anything; while the calendar sync is on, each day links
// to Google Calendar, where days off are kept.
import { useEffect, useRef } from "react";
import type { CalDay, CalSlot, SlotLesson } from "../src/free";
import { dayText, googleDayUrl, slotCounts, timelineItems } from "../src/calendar";
import { endTime } from "../src/format";
import { LESSON_STATUS_LABEL, SPORT_LABEL } from "../src/view";
import { cn } from "@/lib/utils";
import { dayLooks } from "../src/their-times";
import type { Other } from "./CalendarView";
import { onStart, type Ask } from "../src/request-view";
import { AskBlock } from "./Requests";
import { ROW, WORD } from "./slotStyle";

type Tags = ReadonlyMap<string, string[]>;
const NOTHING: Tags = new Map();
const ROW_BASE = "flex min-h-11 items-stretch rounded-lg";
const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const TIME = "w-14 shrink-0 pl-2.5 pt-2 text-xs font-bold";

function details(l: SlotLesson): string {
  const people = `${l.people} ${l.people === 1 ? "person" : "people"}`;
  return [SPORT_LABEL[l.sport], people, l.meet].filter((x) => x !== null && x !== "").join(", ");
}

function LessonRow({ l, minutes, tags, onOpen }: { l: SlotLesson; minutes: number; tags: string[]; onOpen: (id: string) => void }) {
  return (
    <div className={cn(ROW_BASE, ROW[l.status])}>
      <div className={TIME}>
        {l.start}
        {l.minutes === minutes ? null : <small className="block whitespace-nowrap text-[11px] font-normal">{`to ${endTime(l.start, l.minutes)}`}</small>}
      </div>
      <button type="button" onClick={() => onOpen(l.bookingId)} className="min-w-0 flex-1 py-1.5 pr-2 text-left">
        <span className="flex flex-wrap items-center gap-x-1.5">
          <b className="min-w-0 truncate text-[13px]">{l.client}</b>
          {tags.map((t) => (
            <span key={t} className={l.status === "booked" ? "ttag on" : "ttag"}>
              {t}
            </span>
          ))}
        </span>
        <small className="block text-xs opacity-85">{details(l)}</small>
      </button>
      <span className={cn("mr-2 shrink-0 self-center text-[11px] font-bold", WORD[l.status])}>
        {l.status === "done" || l.status === "paid" ? <i aria-hidden className="didit" /> : null}
        {LESSON_STATUS_LABEL[l.status]}
      </span>
    </div>
  );
}

const NO_TAGS: string[] = [];

function Slot({ s, minutes, tags, onOpen }: { s: CalSlot; minutes: number; tags: Tags; onOpen: (id: string) => void }) {
  if (s.lessons.length > 0) {
    return (
      <>
        {s.lessons.length > 1 ? <p className="px-1 text-xs font-semibold text-[var(--org)]">{`${s.lessons.length === 2 ? "Two" : s.lessons.length} lessons at ${s.start}`}</p> : null}
        {s.lessons.map((l) => (
          <LessonRow key={`${l.bookingId}-${l.lessonId}`} l={l} minutes={minutes} tags={tags.get(`${l.bookingId}/${l.lessonId}`) ?? NO_TAGS} onOpen={onOpen} />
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

/** A day's rows by time: his lessons and the starts they leave, and what he is asked about in place of the free ones it needs. */
function dayRows(day: CalDay, asks: Ask[], minutes: number) {
  const slots = day.slots
    .filter((s) => s.color !== "free" || !asks.some((a) => onStart(a, s.start, minutes)))
    .map((s) => ({ key: `${s.start} ${s.minutes}`, from: toMinutes(s.start), to: toMinutes(s.start) + s.minutes, s }));
  const asked = asks.map((a) => ({ key: a.key, from: toMinutes(a.start), to: a.end > a.start ? toMinutes(a.end) : 1440, a }));
  const rows: { key: string; from: number; to: number; s?: CalSlot; a?: Ask }[] = [...slots, ...asked];
  let end = Infinity;
  return rows.sort((x, y) => x.from - y.from).map((r) => {
    // A gap between one lesson's end and the next start.
    const gap = end < r.from;
    // Two lessons of his at once, at other hours: easy to miss when each is a row of its own.
    const over = end !== Infinity && r.from < end && (r.s?.lessons.length ?? 0) > 0;
    end = end === Infinity ? r.to : Math.max(end, r.to);
    return { ...r, gap, over };
  });
}

/** "Nino looks open: 10:00, 15:00" for each instructor whose times that day are known. */
function looksThatDay(others: Other[], day: CalDay, starts: string[]): { id: string; words: string }[] {
  return others.flatMap((o) => {
    const looks = dayLooks(o.times, day.date, starts);
    if (looks.length === 0) return [];
    const open = looks.filter((l) => l.look === "open").map((l) => l.start);
    return [{ id: o.id, words: open.length === 0 ? `${o.name}: nothing open` : `${o.name} looks open: ${open.join(", ")}` }];
  });
}

function DayCard({ day, today, past, focused, availability, minutes, starts, onOpen, others, asks, tags }: { starts: string[]; asks: Ask[]; tags: Tags; others: Other[]; day: CalDay; today: boolean; past: boolean; focused: boolean; availability: boolean; minutes: number; onOpen: (id: string) => void }) {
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
          <span className="text-xs font-normal text-muted-foreground">{slotCounts(day, asks.length)}</span>
          {availability ? (
            <a className="avail" href={googleDayUrl(day.date)} target="_blank" rel="noreferrer">
              Availability
            </a>
          ) : null}
        </span>
      </header>
      <div className="flex flex-col gap-1.5 px-2">
        {wholeOff ? (
          <>
            <div className={cn(ROW_BASE, ROW.away)}>
              <div className={TIME}>all day</div>
              <div className="flex-1 py-2 pr-2 text-[13px]">
                <b>Day off</b>
                <small className="block text-xs">{day.wholeDayOff}</small>
              </div>
            </div>
            {asks.map((a) => (
              <AskBlock key={a.key} ask={a} />
            ))}
          </>
        ) : (
          dayRows(day, asks, minutes).map((r) => (
            <div key={r.key} className="contents">
              {r.gap ? <p className="pl-14 text-[11px] text-muted-foreground">break</p> : null}
              {r.over ? <p className="px-1 text-xs font-semibold text-[var(--org)]">Overlaps the one above</p> : null}
              {r.a === undefined ? <Slot s={r.s!} minutes={minutes} tags={tags} onOpen={onOpen} /> : <AskBlock ask={r.a} />}
            </div>
          ))
        )}
        {/* Only on the day he came for: on every card it would be noise. */}
        {focused ? looksThatDay(others, day, starts).map((o) => (
          <p key={o.id} className="px-1 text-[13px]">
            {o.words}
          </p>
        )) : null}
      </div>
    </article>
  );
}

/** `minutes` and `starts`: how long his usual lesson is, and when they start (settings.md). */
export function TimelineView({ days, today, focus, availability, minutes, starts, onOpen, others = [], asks = [], tags = NOTHING }: { /** What instructors ask him, not answered yet. */ asks?: Ask[]; /** The word beside a lesson, by booking and lesson (lessonTags). */ tags?: Tags; /** The other instructors, said on the opened day. */ others?: Other[]; days: CalDay[]; today: string; focus: string | null; starts: string[]; availability: boolean; minutes: number; onOpen: (bookingId: string) => void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const target = focus ?? today;
  useEffect(() => {
    box.current?.querySelector(`[data-date="${target}"]`)?.scrollIntoView({ block: "start" });
  }, [target]);
  return (
    <div ref={box} className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 pt-3">
      {timelineItems(days, today, focus, new Set(asks.map((a) => a.date))).map((item) =>
        item.kind === "day" ? (
          <DayCard key={item.day.date} day={item.day} today={item.today} past={item.past} focused={item.day.date === focus} availability={availability} minutes={minutes} starts={starts} onOpen={onOpen} others={others} asks={asks.filter((a) => a.date === item.day.date)} tags={tags} />
        ) : (
          <p key={item.from} className={cn("mb-2.5 rounded-xl border border-dashed border-border px-3 py-2.5 text-[13px] text-muted-foreground", item.past && "opacity-60")}>
            {item.label}
          </p>
        ),
      )}
    </div>
  );
}
