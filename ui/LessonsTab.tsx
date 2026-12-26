// A booking's Lessons tab: "Needs a look" when the file has problems, Money
// (a card that opens downward), the lesson cards in date order, then
// "+ Add a lesson". Which lesson is open, and whether Money is, belong to the
// booking, so the facts column can open them too.
import { useEffect, type Dispatch, type SetStateAction } from "react";
import type { Rpc } from "../app";
import type { CalendarView } from "../src/calsync";
import type { InstructorBook } from "../src/instructors";
import { addLesson, type Part } from "../src/lessons";
import { markerOf } from "../src/lesson-event";
import { sortKey } from "../src/price";
import type { PlaceSettings } from "../src/settings";
import { CalendarButtons } from "./CalendarButtons";
import { HeadsUp } from "./HeadsUp";
import { LessonCard } from "./LessonCard";
import { MoneyFold } from "./MoneyFold";
import { TeachBox, type AddInstructor } from "./TeachBox";
import type { BookingEdit } from "./useBookingEdit";

export function LessonsTab({
  edit,
  moneyOpen,
  onToggleMoney,
  openLesson,
  onOpenLesson,
  onPick,
  scrollTo,
  onScrolled,
  book,
  today,
  onAddInstructor,
  place,
  calendar,
  rpc,
  onOpenBooking,
}: {
  edit: BookingEdit;
  moneyOpen: boolean;
  onToggleMoney: () => void;
  /** The lesson whose card is open, if any. */
  openLesson: string | null;
  onOpenLesson: Dispatch<SetStateAction<string | null>>;
  /** Open a lesson's card and bring it into view. */
  onPick: (id: string) => void;
  /** A lesson waiting to be brought into view once its card is drawn. */
  scrollTo: string | null;
  onScrolled: () => void;
  /** The instructors, for who teaches each lesson. */
  book: InstructorBook;
  /** yyyy-mm-dd, for Mark received and Mark paid. */
  today: string;
  onAddInstructor: AddInstructor;
  /** For the calendar link (bookings_list). */
  place: PlaceSettings;
  /** What the calendar sync knows (bookings_list). */
  calendar: CalendarView;
  /** For Invite by email. */
  rpc: Rpc;
  /** Go to another booking, from the heads-up pop-up. */
  onOpenBooking: (id: string) => void;
}) {
  const { cur, rules, save, addPerson, landed, keep, undo, undoing } = edit;
  const landedOn = landed?.saved.slots.find((s) => s.id === landed.lessonId);
  const entry = landed === null ? undefined : calendar.lessons[markerOf(cur.id, landed.lessonId)];

  useEffect(() => {
    if (scrollTo === null) return;
    document.getElementById(`lesson-${scrollTo}`)?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    onScrolled();
  }, [scrollTo, onScrolled]);

  const opened = (p: Part) => {
    const id = p.slots.at(-1)?.id ?? null;
    if (id === null) onOpenLesson(null);
    else onPick(id);
  };

  const order = cur.slots.map((s, i) => ({ s, m: cur.money.lessons[i] })).sort((a, b) => sortKey(a.s).localeCompare(sortKey(b.s)));

  return (
    <div className="tabp">
      {cur.problems.length === 0 ? null : (
        <div role="note" className="needs">
          <b>Needs a look</b>
          <ul>
            {cur.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}

      <MoneyFold row={cur} currency={rules.currency} book={book} open={moneyOpen} onToggle={onToggleMoney} onPick={onPick} />

      <section aria-label="Lessons" className="tsec">
        <h2 className="sh">Lessons</h2>
        {order.length === 0 ? <p className="quiet">No lessons yet.</p> : null}
        <div className="cards">
          {order.map(({ s, m }) => (
            <LessonCard
              key={s.id}
              lesson={s}
              money={m}
              row={cur}
              rules={rules}
              open={openLesson === s.id}
              onToggle={() => onOpenLesson((o) => (o === s.id ? null : s.id))}
              save={save}
              addPerson={addPerson}
              onAdded={opened}
              underPrice={<TeachBox row={cur} lesson={s} book={book} save={save} onAddInstructor={onAddInstructor} today={today} currency={rules.currency} />}
              underMeet={<CalendarButtons row={cur} lesson={s} place={place} calendar={calendar} rpc={rpc} today={today} minutes={rules.lessonMinutes} />}
            />
          ))}
        </div>
        <button
          type="button"
          className="b plus"
          onClick={async () => {
            const made: { part?: Part } = {};
            const sport = cur.slots.at(-1)?.sport ?? cur.sport ?? "ski";
            const g1 = cur.guests[0]?.id;
            const ok = await save((p) => (made.part = addLesson(p, { date: null, start: null, status: "requested", sport, guests: g1 === undefined ? [] : [g1] }, rules)));
            if (ok && made.part !== undefined) opened(made.part);
          }}
        >
          + Add a lesson
        </button>
      </section>

      {landed === null || landedOn === undefined ? null : (
        <HeadsUp
          landed={landed}
          lesson={landedOn}
          invited={entry?.state === "in" && entry.guests.length > 0}
          pending={undoing}
          onKeep={keep}
          onUndo={() => void undo()}
          onOpen={(id) => {
            keep();
            onOpenBooking(id);
          }}
        />
      )}
    </div>
  );
}
