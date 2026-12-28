// The right side when no booking is picked, in the Leads page's Overview look: a
// header, the numbers, the lessons still waiting for a date, then the Timeline,
// Calendar and Commission tabs. It counts every booking, whatever the list is filtered to.
import { useEffect, useMemo, useRef } from "react";
import type { Rpc } from "../app";
import type { AutoStatus, Booking } from "../server";
import { listGroup } from "../src/board";
import { calendarRange, dayText, monthBlocks } from "../src/calendar";
import type { DayOff } from "../src/daysoff";
import type { OneDayRule } from "../src/settings";
import { cutMoney, ledger } from "../src/commission";
import { calendarDays, farLessons, pairBlocks } from "../src/free";
import type { InstructorBook } from "../src/instructors";
import type { Rules } from "../src/rules";
import type { Board, View } from "../src/route";
import { AutoCard } from "./AutoCard";
import { CalendarView } from "./CalendarView";
import { CommissionView } from "./CommissionView";
import { TimelineView } from "./TimelineView";
import { Unplaced } from "./Unplaced";
import { BackArrow } from "./icons";

type Tab = "timeline" | "calendar" | "commission";
const TABS: { key: Tab; label: string }[] = [
  { key: "timeline", label: "Timeline" },
  { key: "calendar", label: "Calendar" },
  { key: "commission", label: "Commission" },
];

const NO_BUSY: DayOff[] = [];

/** "Wednesday 23 December" from "2026-12-23". */
function dayLine(today: string): string {
  const date = new Date(`${today}T00:00:00Z`);
  const part = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options }).format(date);
  return `${part({ weekday: "long" })} ${part({ day: "numeric", month: "long" })}`;
}

/** The first day from today on with a booked lesson; samples are not real lessons. */
function nextLesson(rows: Booking[], today: string): string | null {
  const dates = rows.flatMap((b) => (b.sample ? [] : b.slots.flatMap((s) => (s.status === "booked" && s.date !== null && s.date >= today ? [s.date] : []))));
  return dates.sort()[0] ?? null;
}

function Counts({ rows, book, today, currency, onOpen }: { rows: Booking[]; book: InstructorBook; today: string; currency: string; onOpen: (id: string, view: View) => void }) {
  const waiting = rows.filter((b) => listGroup(b) === "requests").length;
  const booked = rows.filter((b) => listGroup(b) === "booked").length;
  const next = nextLesson(rows, today);
  const balances = ledger(rows, book).map((r) => r.balance);
  const owed = balances.filter((n) => n > 0).reduce((sum, n) => sum + n, 0);
  const owe = balances.filter((n) => n < 0).reduce((sum, n) => sum + n, 0);
  const undated = rows.flatMap((b) => (b.sample ? [] : b.slots.filter((s) => s.date === null && s.status !== "cancelled").map((s) => ({ b, s }))));
  return (
    <section className="band">
      <div className="kpis">
        <span className={waiting > 0 ? "kpi hot" : "kpi"}>
          <b>{waiting}</b> {waiting === 1 ? "request" : "requests"} waiting
        </span>
        <span className="kpi">
          <b>{booked}</b> booked
        </span>
        {next === null ? null : (
          <span className="kpi">
            next lesson <b>{dayText(next)}</b>
          </span>
        )}
        {owed > 0 ? (
          <span className="kpi hot">
            <b>{cutMoney(owed, currency)}</b> owed to you
          </span>
        ) : null}
        {owe < 0 ? (
          <span className="kpi owe">
            <b>{cutMoney(owe, currency)}</b> you owe
          </span>
        ) : null}
      </div>
      {undated.map(({ b, s }, i) => (
        <div key={`${b.id}-${s.id}`} className="checkline flex flex-wrap items-center justify-between gap-2">
          <span>
            1 lesson has no date yet: {b.client} ({s.sport})
          </span>
          {/* Lime marks only the one thing to press next. */}
          <button type="button" className={i === 0 ? "b go" : "b"} onClick={() => onOpen(b.id, "lessons")}>
            Pick a date
          </button>
        </div>
      ))}
    </section>
  );
}

/** The Calendar or Timeline, under the strip of lessons with no time or a far-off date. */
function BoardView({ tab, day, rows, rules, today, daysOff, calendarBusy, oneDay, availability, onDay, onOpen }: { tab: "timeline" | "calendar"; day: string | null; rows: Booking[]; rules: Rules; today: string; daysOff: DayOff[]; calendarBusy: DayOff[]; oneDay: OneDayRule | null; availability: boolean; onDay: (date: string) => void; onOpen: (id: string) => void }) {
  const { from, to } = useMemo(() => calendarRange(today, rows), [today, rows]);
  const data = useMemo(() => calendarDays(rows, [...daysOff, ...calendarBusy, ...pairBlocks(rows, oneDay, from, to)], from, to, rules), [rows, daysOff, calendarBusy, oneDay, from, to, rules]);
  const months = useMemo(() => monthBlocks(from, to), [from, to]);
  // Lessons with no date have their own lines above the tabs.
  const unplaced = [...data.unplaced.filter((u) => u.date !== null), ...farLessons(rows, to)];
  return (
    <>
      <Unplaced items={unplaced} onOpen={onOpen} />
      {tab === "calendar" ? <CalendarView days={data.days} months={months} today={today} onDay={onDay} /> : <TimelineView days={data.days} today={today} focus={day} availability={availability} minutes={rules.lessonMinutes} onOpen={onOpen} />}
    </>
  );
}

export function Overview({
  rows,
  rules,
  book,
  rpc,
  report,
  refetch,
  today,
  daysOff,
  calendarBusy = NO_BUSY,
  oneDay = null,
  availability,
  board,
  day,
  onBoard,
  onDay,
  onOpen,
  onBack,
  focus = null,
  auto = null,
}: {
  rows: Booking[] | null;
  /** settings.md's rules (bookings_list): the slots are its starts and lesson length. */
  rules: Rules | null;
  /** The instructors and the usual cut. */
  book: InstructorBook;
  rpc: Rpc;
  report: (cause: unknown) => void;
  refetch: () => void;
  today: string | null;
  daysOff: DayOff[];
  /** Times the instructor's other calendars block (bookings_list). */
  calendarBusy?: DayOff[];
  /** settings.md's one_day_per_week rule (bookings_list). */
  oneDay?: OneDayRule | null;
  /** The calendar sync is on: each Timeline day links to Google Calendar. */
  availability: boolean;
  board: Board;
  /** The day opened from the Calendar. */
  day: string | null;
  onBoard: (tab: Tab) => void;
  onDay: (date: string) => void;
  onOpen: (bookingId: string, view: View) => void;
  onBack: () => void;
  /** The instructor whose card the Commission tab picks out ("commission/<id>"). */
  focus?: string | null;
  /** settings.md's auto_drafts as the server reads it (bookings_list). */
  auto?: AutoStatus | null;
}) {
  const tab: Tab = board === "list" ? "timeline" : board;
  // settings.md's rules come with the rows: no counts, prices or view without them.
  const ready = rows !== null && today !== null && rules !== null;
  const column = useRef<HTMLDivElement>(null);
  // Opening a view jumps to today inside it, which also moves the box around it
  // when that overflows: this column on a wide page, .main on a phone or a short
  // page. Put both back, so the counts stay in sight. A tapped day keeps the jump.
  // (This runs after the view's own effect: children's effects run first.)
  useEffect(() => {
    if (day !== null || column.current === null) return;
    for (const box of [column.current, column.current.closest(".main")]) if (box !== null) box.scrollTop = 0;
  }, [ready, tab, day]);
  return (
    // .scroll: scrolls when the counts and the view don't fit (several undated
    // lessons), except where .main is the scroller and the header sticks to it.
    <div ref={column} className="scroll flex flex-col">
      <div className="ph">
        <BackArrow onClick={onBack} />
        <h2>Overview</h2>
      </div>
      <div className="phi">
        <p className="sub">{today === null ? null : <span>{dayLine(today)}</span>}</p>
      </div>
      {ready ? <Counts rows={rows} book={book} today={today} currency={rules.currency} onOpen={onOpen} /> : null}
      {ready && auto !== null ? <AutoCard auto={auto} rpc={rpc} report={report} refetch={refetch} /> : null}
      <div role="tablist" aria-label="View" className="tabs">
        {TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={t.key === tab} onClick={() => onBoard(t.key)}>
            {t.label}
          </button>
        ))}
      </div>
      {/* The Timeline and Calendar scroll in their own box, at least 288 px tall; Commission grows and the column scrolls. */}
      <div role="tabpanel" aria-label={TABS.find((t) => t.key === tab)!.label} className={tab === "commission" ? "flex flex-none flex-col" : "flex min-h-72 flex-1 flex-col"}>
        {!ready ? (
          <div className="empty">Loading...</div>
        ) : tab === "commission" ? (
          <CommissionView rows={rows} currency={rules.currency} book={book} rpc={rpc} report={report} refetch={refetch} onOpen={(id) => onOpen(id, "lessons")} focus={focus} />
        ) : (
          <BoardView tab={tab} day={day} rows={rows} rules={rules} today={today} daysOff={daysOff} calendarBusy={calendarBusy} oneDay={oneDay} availability={availability} onDay={onDay} onOpen={(id) => onOpen(id, "chat")} />
        )}
      </div>
    </div>
  );
}
