// One booking: the one-line header with its steps, the Chat, Lessons, People
// and Notes tabs, and a panel per tab, with the facts column beside every tab
// but Lessons; or the Agent window. The Chat panel is only hidden while
// another tab is open, never unmounted, so whatever is typed in its box is
// still there on the way back. The booking owns its edits, which lesson is
// open and whether Money is, so the tabs and the facts share them.
import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import type { Booking, DraftJob } from "../server";
import type { Rpc } from "../app";
import { nextMove } from "../src/board";
import type { CalendarView } from "../src/calsync";
import { todayIn } from "../src/format";
import type { InstructorBook } from "../src/instructors";
import type { View } from "../src/route";
import { BookingHead } from "./BookingHead";
import { ChatScreen } from "./ChatScreen";
import { DispatchScreen } from "./DispatchScreen";
import { Facts } from "./Facts";
import { LessonsTab } from "./LessonsTab";
import { NotesTab } from "./NotesTab";
import type { PlaceSettings } from "../src/settings";
import { PeopleTab } from "./PeopleTab";
import type { AddInstructor } from "./TeachBox";
import { useBookingEdit } from "./useBookingEdit";
import { usePhoto } from "./usePhoto";
import type { Rules } from "../src/rules";
import type { ShareState } from "../src/share-rpc";

type Tab = Exclude<View, "dispatch" | "commission" | "calendar">;

const NO_INSTRUCTORS: InstructorBook = { default_percent: 20, instructors: [] };
/** Until the settings have loaded: the calendar link still works, in the browser's own time zone. */
export const NO_PLACE: PlaceSettings = { name: null, place: null, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };

/** Until the list has loaded: no sync, and nothing to say about it. */
export const NO_CALENDAR: CalendarView = { on: false, why: null, lastRun: null, error: null, confirmHours: 24, lessons: {} };

export function BookingDetail({
  row,
  rules,
  rpc,
  report,
  refetch,
  job,
  view,
  money,
  go,
  onBack,
  instructors = NO_INSTRUCTORS,
  today,
  place = NO_PLACE,
  calendar = NO_CALENDAR,
  onOpenBooking = () => undefined,
  whatsapp = "on",
  share = null,
}: {
  row: Booking;
  /** settings.md's rules (bookings_list). */
  rules: Rules;
  rpc: Rpc;
  report: (cause: unknown) => void;
  refetch: () => void;
  job?: DraftJob;
  view: View;
  /** Open the Lessons tab with Money open. */
  money?: boolean;
  go: (view: View) => void;
  /** Back to where the booking was opened from; CSS shows its arrow only on a phone. */
  onBack?: () => void;
  /** Who lessons are handed to or come from (bookings_list). */
  instructors?: InstructorBook;
  /** yyyy-mm-dd in settings.md's time zone, as bookings_list says it. */
  today?: string;
  /** Name, place and time zone from settings.md (bookings_list): the calendar link, the chat clocks, the group name. */
  place?: PlaceSettings;
  /** What the calendar sync knows about each lesson (bookings_list). */
  calendar?: CalendarView;
  /** off: no Mac is set to read WhatsApp from (bookings_list): no chat read, no Send, no Make group. */
  whatsapp?: "on" | "off";
  /** When the other instructors look open (share_state); null until it has answered. */
  share?: ShareState | null;
  /** Go to another booking, from the heads-up pop-up. */
  onOpenBooking?: (id: string) => void;
}) {
  const photo = usePhoto(rpc, row.sample ? null : row.whatsapp);
  const ids = useId();
  const edit = useBookingEdit({ row, rules, rpc, report, refetch });
  const [moneyOpen, setMoneyOpen] = useState(money === true);
  useEffect(() => {
    if (money === true) setMoneyOpen(true);
  }, [money]);
  const [openLesson, setOpenLesson] = useState<string | null>(null);
  const [scrollTo, setScrollTo] = useState<string | null>(null);
  const onScrolled = useCallback(() => setScrollTo(null), []);
  /** Open a lesson's card and bring it into view (once the Lessons tab draws it). */
  const pick = (id: string) => {
    setOpenLesson(id);
    setScrollTo(id);
  };
  const toggleMoney = () => setMoneyOpen((o) => !o);
  const addInstructor: AddInstructor = async (name) => {
    try {
      const out = await rpc.call("instructor_add", { name });
      refetch();
      return out;
    } catch (cause) {
      report(cause);
      return null;
    }
  };
  if (view === "dispatch") return <DispatchScreen row={row} rpc={rpc} timeZone={place.timeZone} report={report} refetch={refetch} onBack={() => go("chat")} />;

  const tabs: { key: Tab; label: string; n: number }[] = [
    { key: "chat", label: "Chat", n: 0 },
    { key: "lessons", label: "Lessons", n: row.lessons },
    { key: "people", label: "People", n: row.guests.length },
    { key: "notes", label: "Notes", n: 0 },
  ];
  const move = nextMove(row);
  const panel = (key: Tab, children: ReactNode) => (
    <div key={key} role="tabpanel" id={`${ids}-${key}`} aria-labelledby={`${ids}-${key}-tab`} hidden={view !== key} className="bpan">
      {children}
    </div>
  );

  return (
    <>
      <BookingHead row={row} currency={rules.currency} book={instructors} photo={photo} onBack={onBack} onAgent={() => go("dispatch")} />
      <div role="tablist" aria-label="Booking" className="tabs navi">
        {tabs.map((t) => (
          <button key={t.key} id={`${ids}-${t.key}-tab`} type="button" role="tab" aria-selected={view === t.key} aria-controls={`${ids}-${t.key}`} onClick={() => go(t.key)}>
            {t.label}
            {t.n > 0 ? (
              <>
                {" "}
                <span className="n">{t.n}</span>
              </>
            ) : null}
          </button>
        ))}
      </div>
      {/* The panels, and the facts beside them (CSS drops the facts when the right side is under 700 px). */}
      <div className={view === "lessons" ? "bcols one" : "bcols"}>
        {panel(
          "chat",
          <>
            {move === null ? null : (
              <p className="mv navi">
                <b>{`Your move: ${move.charAt(0).toLowerCase()}${move.slice(1)}`}</b>
              </p>
            )}
            <ChatScreen row={row} rpc={rpc} place={place} job={job} report={report} refetch={refetch} onOpenDispatch={() => go("dispatch")} whatsapp={whatsapp} />
          </>,
        )}
        {panel(
          "lessons",
          view === "lessons" ? (
            <LessonsTab
              edit={edit}
              book={instructors}
              share={share}
              today={today ?? todayIn(place.timeZone)}
              onAddInstructor={addInstructor}
              place={place}
              calendar={calendar}
              rpc={rpc}
              onOpenBooking={onOpenBooking}
              moneyOpen={moneyOpen} onToggleMoney={toggleMoney} openLesson={openLesson} onOpenLesson={setOpenLesson} onPick={pick} scrollTo={scrollTo} onScrolled={onScrolled} />
          ) : null,
        )}
        {panel("people", view === "people" ? <PeopleTab edit={edit} rpc={rpc} /> : null)}
        {panel("notes", view === "notes" ? <NotesTab edit={edit} /> : null)}
        {view === "lessons" ? null : (
          <Facts
            row={edit.cur}
            book={instructors}
            place={place}
            calendar={calendar}
            rpc={rpc}
            today={today ?? todayIn(place.timeZone)}
            minutes={rules.lessonMinutes}
            currency={rules.currency}
            moneyOpen={moneyOpen}
            onToggleMoney={toggleMoney}
            onOpenLesson={(id) => {
              pick(id);
              go("lessons");
            }}
          />
        )}
      </div>
    </>
  );
}
