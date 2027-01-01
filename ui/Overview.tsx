// The right side when no booking is picked: one header line (the title, the numbers
// and Notices, which holds the lessons still to place and auto drafts), then the
// Timeline, Calendar, Commission and Settings tabs. It counts every booking, whatever the
// list is filtered to. The header line and tabs fold away on a scroll down
// (ui/useHideNav); open Notices hold them shown.
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Rpc } from "../app";
import type { AutoStatus, Booking } from "../server";
import { listGroup } from "../src/board";
import type { Block } from "../src/availability";
import { calendarRange, dayText, monthBlocks } from "../src/calendar";
import type { DayOff } from "../src/daysoff";
import type { HealthView } from "../src/health";
import type { OneDayRule } from "../src/settings";
import { cutMoney, ledger } from "../src/commission";
import { calendarDays, farLessons, pairBlocks } from "../src/free";
import type { InstructorBook } from "../src/instructors";
import { placeItems } from "../src/notices";
import { lessonTags, toAnswer } from "../src/request-view";
import type { Rules } from "../src/rules";
import type { ShareState } from "../src/share-rpc";
import type { Board, View } from "../src/route";
import { CalendarView, type Other } from "./CalendarView";
import { instructorChatId } from "../src/instructor-chat";
import { CommissionView } from "./CommissionView";
import { Notices } from "./Notices";
import { SettingsPanel } from "./SettingsView";
import { RequestsContext } from "./Requests";
import { TimelineView } from "./TimelineView";
import { useAvailability } from "./useAvailability";
import { BackArrow } from "./icons";

type Tab = "timeline" | "calendar" | "commission" | "settings";
const TABS: { key: Tab; label: string }[] = [
  { key: "timeline", label: "Timeline" },
  { key: "calendar", label: "Calendar" },
  { key: "commission", label: "Commission" },
  { key: "settings", label: "Settings" },
];

const NO_BUSY: Block[] = [];

/** The first day from today on with a booked lesson; samples are not real lessons. */
function nextLesson(rows: Booking[], today: string): string | null {
  const dates = rows.flatMap((b) => (b.sample ? [] : b.slots.flatMap((s) => (s.status === "booked" && s.date !== null && s.date >= today ? [s.date] : []))));
  return dates.sort()[0] ?? null;
}

/** The numbers on the title line. */
function Chips({ rows, book, today, currency }: { rows: Booking[]; book: InstructorBook; today: string; currency: string }) {
  const waiting = rows.filter((b) => listGroup(b) === "requests").length;
  const booked = rows.filter((b) => listGroup(b) === "booked").length;
  const next = nextLesson(rows, today);
  const balances = ledger(rows, book).map((r) => r.balance);
  const owed = balances.filter((n) => n > 0).reduce((sum, n) => sum + n, 0);
  const owe = balances.filter((n) => n < 0).reduce((sum, n) => sum + n, 0);
  return (
    <div className="chips">
      <span className={waiting > 0 ? "kpi ask" : "kpi"}>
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
  board,
  day,
  onBoard,
  onDay,
  onOpen,
  onBack,
  focus = null,
  auto = null,
  health = null,
  share = null,
}: {
  rows: Booking[] | null;
  /** settings.md's rules (bookings_list): the slots are its starts and lesson length. */
  rules: Rules | null;
  /** The instructors and the usual cut. */
  book: InstructorBook;
  rpc: Rpc;
  report: (cause: unknown) => void;
  refetch: () => void | Promise<void>;
  today: string | null;
  daysOff: DayOff[];
  /** Times the instructor's other calendars block (bookings_list). */
  calendarBusy?: Block[];
  /** settings.md's one_day_per_week rule (bookings_list). */
  oneDay?: OneDayRule | null;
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
  /** The daily health check as the server words it (bookings_list). */
  health?: HealthView | null;
  /** Who can see his open times, and when the others look open (share_state); null until it has answered. */
  share?: ShareState | null;
}) {
  const tab: Tab = board === "list" ? "timeline" : board;
  // settings.md's rules come with the rows: no counts, prices or view without them.
  const ready = rows !== null && today !== null && rules !== null;
  const column = useRef<HTMLDivElement>(null);
  // Closed every time the Overview opens.
  const [notices, setNotices] = useState(false);
  // Whose times the Calendar shows; null: his own.
  const [who, setWho] = useState<string | null>(null);
  // Only those whose times are known, or were while this was open: the rest is said on their own Calendar tab. The one
  // being looked at stays, or his own times would take their place without a word.
  const known = useRef(new Set<string>());
  const others = book.instructors.flatMap((i): Other[] => {
    const times = share?.theirs[i.id];
    if (i.sample) return [];
    if (times?.state === "ok") known.current.add(i.id);
    if (!known.current.has(i.id) || (times?.state === "not-shared" && i.id !== who)) return [];
    return [{ id: i.id, name: i.name, times: times ?? { state: "unchecked", open: [], from: "", to: "" } }];
  });
  const requests = useContext(RequestsContext)?.requests;
  const asks = useMemo(() => (requests === undefined || today === null ? [] : toAnswer(requests, book, today)), [requests, book, today]);
  const tags = useMemo(() => lessonTags(rows ?? [], requests ?? [], book), [rows, requests, book]);
  const range = useMemo(() => (rows === null || today === null ? null : calendarRange(today, rows, asks.map((a) => a.date))), [rows, today, asks]);
  // Everything that blocks a time, with what he just tapped.
  const blocks = useMemo((): Block[] => [...daysOff, ...calendarBusy, ...(rows === null || range === null ? [] : pairBlocks(rows, oneDay, range.from, range.to).map((b) => ({ ...b, kind: "rule" as const })))], [rows, range, daysOff, calendarBusy, oneDay]);
  const ctx = useMemo(() => (rows === null || today === null || rules === null ? null : { rows, rules, today }), [rows, rules, today]);
  const availability = useAvailability({ rpc, refetch, report, off: blocks, ctx });
  const { off } = availability;
  // The days of the views and the lessons left off them, which Notices counts.
  const calendar = useMemo(() => {
    if (rows === null || range === null || rules === null) return null;
    const { from, to } = range;
    const data = calendarDays(rows, off, from, to, rules);
    return { days: data.days, months: monthBlocks(from, to), items: placeItems(rows, [...data.unplaced, ...farLessons(rows, to)]) };
  }, [rows, rules, range, off]);
  // Opening a view jumps to today inside it, which also moves the box around it
  // when that overflows: this column on a wide page, .main on a phone or a short
  // page. Put both back, so the counts stay in sight. A tapped day keeps the jump.
  // (This runs after the view's own effect: children's effects run first.)
  useEffect(() => {
    if (day !== null || column.current === null) return;
    for (const box of [column.current, column.current.closest(".main")]) if (box !== null) box.scrollTop = 0;
  }, [ready, tab, day]);
  const title = (
    <>
      <BackArrow onClick={onBack} />
      <h2>Overview</h2>
      {ready ? <Chips rows={rows} book={book} today={today} currency={rules.currency} /> : null}
    </>
  );
  return (
    // .scroll: scrolls when the open Notices and the view don't fit, except where .main is the scroller and the header sticks to it.
    <div ref={column} className="scroll flex flex-col">
      {calendar === null ? (
        <div className="ph ohd navi">{title}</div>
      ) : (
        <Notices items={calendar.items} auto={auto} health={health} open={notices} onToggle={() => setNotices((was) => !was)} onOpen={onOpen} rpc={rpc} report={report} refetch={refetch}>
          {title}
        </Notices>
      )}
      <div role="tablist" aria-label="View" className="tabs navi">
        {TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={t.key === tab} onClick={() => onBoard(t.key)}>
            {t.label}
          </button>
        ))}
      </div>
      {/* The Timeline and Calendar scroll in their own box, at least 288 px tall; Commission and Settings grow and the column scrolls. */}
      <div role="tabpanel" aria-label={TABS.find((t) => t.key === tab)!.label} className={tab === "commission" || tab === "settings" ? "flex flex-none flex-col" : "flex min-h-72 flex-1 flex-col"}>
        {!ready || calendar === null ? (
          <div className="empty">Loading...</div>
        ) : tab === "commission" ? (
          <CommissionView rows={rows} currency={rules.currency} book={book} rpc={rpc} report={report} refetch={refetch} onOpen={(id) => onOpen(id, "lessons")} onInstructor={(id) => onOpen(instructorChatId(id), "commission")} focus={focus} />
        ) : tab === "settings" ? (
          <SettingsPanel rpc={rpc} report={report} onOpen={(id) => onOpen(id, "chat")} share={share} book={book} onInstructor={(id) => onOpen(instructorChatId(id), "calendar")} refetch={refetch} />
        ) : tab === "calendar" ? (
          <CalendarView days={calendar.days} months={calendar.months} today={today} onDay={onDay} others={others} who={who} onWho={setWho} starts={rules.starts} asks={asks} minutes={rules.lessonMinutes} off={off} onChange={availability.change} />
        ) : (
          <TimelineView days={calendar.days} today={today} focus={day} off={off} onChange={availability.change} minutes={rules.lessonMinutes} starts={rules.starts} onOpen={(id) => onOpen(id, "chat")} others={others} asks={asks} tags={tags} />
        )}
      </div>
    </div>
  );
}
