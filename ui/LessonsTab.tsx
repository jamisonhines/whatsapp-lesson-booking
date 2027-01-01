// A booking's Lessons tab: "Needs a look" when the file has problems, Money
// (a card that opens downward), the lesson cards in a block per day, then
// "+ Add a lesson". A day's heading has its date, hours and number of lessons,
// cancelled ones left out of the last two ("cancelled" when all are). Which
// lesson is open, and whether Money is, belong to the booking, so the facts
// column can open them too.
import { useEffect, type Dispatch, type SetStateAction } from "react";
import type { Rpc } from "../app";
import type { CalendarView } from "../src/calsync";
import type { InstructorBook } from "../src/instructors";
import { dayHead, daySpan, lessonDays } from "../src/days";
import { addLesson, type Part } from "../src/lessons";
import { markerOf } from "../src/lesson-event";
import type { PlaceSettings } from "../src/settings";
import type { ShareState } from "../src/share-rpc";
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
  share,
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
  /** When they look open, for the list of who to hand a lesson to. */
  share: ShareState | null;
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

  const pairs = cur.slots.map((s, i) => ({ s, m: cur.money.lessons[i] }));
  const days = lessonDays(pairs, (x) => x.s);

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
        {days.length === 0 ? <p className="quiet">No lessons yet.</p> : null}
        {/* Headings and cards share one list, so a card whose date changes moves without being drawn anew. */}
        <div className="cards">
          {days.flatMap(({ date, items }) => {
            // No spaces: aria-describedby is a space-separated list, and a stored date can be any text.
            const dayId = `day-${encodeURIComponent(date ?? "none")}`;
            const live = items.filter((x) => x.s.status !== "cancelled");
            const span = daySpan(
              live.map((x) => x.s),
              rules.lessonMinutes,
            );
            return [
              <h3 key={dayId} id={dayId} className="ldh">
                <b>{dayHead(date)}</b>
                {span === null ? null : <span>{span}</span>}
                <span>{live.length === 0 ? "cancelled" : live.length === 1 ? "1 lesson" : `${live.length} lessons`}</span>
              </h3>,
              ...items.map(({ s, m }) => (
                <LessonCard
                  key={s.id}
                  lesson={s}
                  money={m}
                  inDay
                  describedBy={dayId}
                  row={cur}
                  rules={rules}
                  open={openLesson === s.id}
                  onToggle={() => onOpenLesson((o) => (o === s.id ? null : s.id))}
                  save={save}
                  addPerson={addPerson}
                  onAdded={opened}
                  underPrice={<TeachBox row={cur} lesson={s} book={book} share={share} save={save} onAddInstructor={onAddInstructor} today={today} currency={rules.currency} usual={rules.lessonMinutes} />}
                  underMeet={<CalendarButtons row={cur} lesson={s} place={place} calendar={calendar} rpc={rpc} today={today} minutes={rules.lessonMinutes} />}
                />
              )),
            ];
          })}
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
