// The facts column beside the Chat, People and Notes panels when the right
// side is 700 px or wider: Money (opens downward), the lessons under a line per
// day, and Open in WhatsApp. A lesson's row has its hours and who teaches it
// (tap it to open it on the Lessons tab) and, unless cancelled, a calendar
// button that opens its choices.
import { Fragment, useEffect, useRef, useState } from "react";
import type { Rpc } from "../app";
import type { Booking } from "../server";
import type { Lesson } from "../src/booking";
import type { CalendarView } from "../src/calsync";
import { lessonCut, cutMoney } from "../src/commission";
import { dayHead, lessonDays } from "../src/days";
import { instructorName, type InstructorBook } from "../src/instructors";
import type { PlaceSettings } from "../src/settings";
import { waLink } from "../src/wa-link";
import { LESSON_DOT, lessonLength, timeRange } from "../src/view";
import { CalendarButtons } from "./CalendarButtons";
import { I } from "./icons";
import { dateText } from "./LessonCard";
import { MoneyFold } from "./MoneyFold";
import { cn } from "@/lib/utils";

/** "Teaches: You", "Teaches: Giorgi · owes you $40", "Teaches: You · you owe Nika $28", or "· settled". */
function Teaches({ row, lesson: s, book, currency }: { row: Booking; lesson: Lesson; book?: InstructorBook; currency: string }) {
  const h = s.handoff;
  const cut = lessonCut(row, s.id);
  const name = h === undefined ? "" : instructorName(book, h.instructor);
  return (
    <span className="who">
      Teaches: <span className="pick">{h?.way === "out" ? name : "You"}</span>
      {h === undefined || cut === null ? null : cut.settled !== null ? (
        " · settled"
      ) : (
        <>
          {" · "}
          {h.way === "out" ? <span className="owed">{`owes you ${cutMoney(cut.cut, currency)}`}</span> : <span className="owe">{`you owe ${name} ${cutMoney(cut.cut, currency)}`}</span>}
        </>
      )}
    </span>
  );
}

/** A lesson row's calendar button and its small menu; Escape or a press outside closes it. */
function CalendarMenu({ row, lesson: s, place, calendar, rpc, today, minutes, open, setOpen }: { row: Booking; lesson: Lesson; place: PlaceSettings; calendar: CalendarView; rpc: Rpc; today: string; minutes: number; open: boolean; setOpen: (id: string | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const when = `${dateText(s)}${s.start === null ? "" : ` ${s.start}`}`;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(null);
      button.current?.focus();
    };
    const onPress = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPress);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPress);
    };
  }, [open, setOpen]);
  return (
    <div ref={box} className="calwrap">
      <button ref={button} type="button" className={cn("calb", open && "on")} aria-label={`Calendar for ${when}`} aria-expanded={open} onClick={() => setOpen(open ? null : s.id)}>
        <I.cal />
      </button>
      {open ? (
        <div role="group" aria-label={`Calendar, ${when}`} className="calm">
          <CalendarButtons row={row} lesson={s} place={place} calendar={calendar} rpc={rpc} today={today} minutes={minutes} />
        </div>
      ) : null}
    </div>
  );
}

export function Facts({
  row,
  book,
  onOpenLesson,
  moneyOpen,
  onToggleMoney,
  place,
  calendar,
  rpc,
  today,
  minutes,
  currency,
}: {
  row: Booking;
  /** The instructors, for who teaches each lesson. */
  book?: InstructorBook;
  onOpenLesson: (id: string) => void;
  moneyOpen: boolean;
  onToggleMoney: () => void;
  /** For the calendar link (bookings_list). */
  place: PlaceSettings;
  /** What the calendar sync knows (bookings_list). */
  calendar: CalendarView;
  /** For Invite by email. */
  rpc: Rpc;
  /** yyyy-mm-dd, the page's today. */
  today: string;
  /** How long a lesson is (settings.md). */
  minutes: number;
  /** settings.md's currency. */
  currency: string;
}) {
  const days = lessonDays(row.slots);
  const link = waLink(row.whatsapp);
  // The lesson whose calendar menu is open: one at a time.
  const [menu, setMenu] = useState<string | null>(null);
  return (
    <aside className="insp" aria-label="Facts">
      <MoneyFold row={row} currency={currency} book={book} open={moneyOpen} onToggle={onToggleMoney} onPick={onOpenLesson} />
      <section aria-label="Lessons" className="card">
        <h4>Lessons</h4>
        {days.length === 0 ? <p className="quiet">No lessons yet.</p> : null}
        {days.map(({ date, items }) => (
          <Fragment key={date ?? ""}>
            <p className="fday">{dayHead(date)}</p>
            {items.map((s) => (
              <div key={s.id} className="lrw">
                <button type="button" className={cn("lr", s.status === "cancelled" && "line-through")} onClick={() => onOpenLesson(s.id)}>
                  <i aria-hidden className={cn("ldot", LESSON_DOT[s.status])} />
                  <span className="vh">{`${dayHead(date)}, `}</span>
                  <span className="tm">{s.start === null ? "time not set" : timeRange(s.start, lessonLength(s, minutes))}</span>
                  <Teaches row={row} lesson={s} book={book} currency={currency} />
                </button>
                {s.status === "cancelled" ? null : <CalendarMenu row={row} lesson={s} place={place} calendar={calendar} rpc={rpc} today={today} minutes={minutes} open={menu === s.id} setOpen={setMenu} />}
              </div>
            ))}
          </Fragment>
        ))}
      </section>
      <section aria-label="WhatsApp" className="card cline">
        {row.whatsapp === null ? (
          <span className="quiet">no WhatsApp number</span>
        ) : link === null ? (
          <>
            <span>{row.whatsapp}</span>
            <span className="quiet">number has no country code</span>
          </>
        ) : (
          <a href={link} target="_blank" rel="noopener noreferrer" className="lk">
            Open in WhatsApp ↗
          </a>
        )}
      </section>
    </aside>
  );
}
