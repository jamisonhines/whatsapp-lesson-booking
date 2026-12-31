// One instructor: a top line (Back on a phone, the photo, the name, the Agent), then their Chat,
// Lessons, Commission and Calendar tabs, like a client's booking; or the Agent window. The chat is a
// client's chat screen, only hidden while another tab is open, so what is typed in it stays.
import { useId, type ReactNode } from "react";
import type { Booking, DraftJob } from "../server";
import type { Rpc } from "../app";
import { handedLessons } from "../src/commission";
import { initials, todayIn } from "../src/format";
import { NO_CARD, instructorOf } from "../src/instructor-chat";
import type { InstructorBook } from "../src/instructors";
import type { View } from "../src/route";
import type { PlaceSettings } from "../src/settings";
import type { ShareState } from "../src/share-rpc";
import { NO_PLACE } from "./BookingDetail";
import { RobotIcon } from "./bits";
import { ChatScreen } from "./ChatScreen";
import { InstructorCommission } from "./CommissionView";
import { DispatchScreen } from "./DispatchScreen";
import { BackArrow } from "./icons";
import { InstructorLessons } from "./InstructorLessons";
import { useRequestMessages } from "./Requests";
import { InstructorCalendar } from "./ShareBox";
import { usePhoto } from "./usePhoto";
import type { ShareCards } from "./useShareCards";

type Tab = "chat" | "lessons" | "commission" | "calendar";

export function InstructorChat({
  row,
  rpc,
  report,
  refetch,
  job,
  view,
  go,
  onBack,
  rows,
  book,
  currency,
  today,
  share,
  shareCards,
  onOpenBooking,
  onDeleted,
  onDay,
  place = NO_PLACE,
  whatsapp = "on",
}: {
  /** Their chat (bookings_list's instructorChats). */
  row: Booking;
  rpc: Rpc;
  report: (cause: unknown) => void;
  refetch: () => void;
  job?: DraftJob;
  view: View;
  go: (view: View) => void;
  onBack: () => void;
  /** Every booking: the lessons handed over either way are on them. */
  rows: Booking[];
  book: InstructorBook;
  /** settings.md's currency. */
  currency: string;
  /** yyyy-mm-dd in settings.md's time zone, as bookings_list says it. */
  today: string | null;
  /** Who can see his open times, and when the others look open; null until share_state has answered. */
  share: ShareState | null;
  /** What he typed and tapped about sharing, held by the page. */
  shareCards: ShareCards;
  onOpenBooking: (bookingId: string) => void;
  /** They were just deleted. Their page may be gone by then: a read can bring the news before the answer. */
  onDeleted: () => void;
  /** Opens his own Timeline on that day. */
  onDay: (date: string) => void;
  place?: PlaceSettings;
  whatsapp?: "on" | "off";
}) {
  const photo = usePhoto(rpc, row.sample ? null : row.whatsapp);
  const ids = useId();
  const special = useRequestMessages(row.sample ? null : instructorOf(row.id));
  const instructor = book.instructors.find((i) => i.id === instructorOf(row.id));
  if (view === "dispatch") return <DispatchScreen row={row} rpc={rpc} timeZone={place.timeZone} report={report} refetch={refetch} onBack={() => go("chat")} />;
  const lessons = handedLessons(rows, instructorOf(row.id) ?? "");
  const shown: Tab = view === "lessons" || view === "commission" || view === "calendar" ? view : "chat";
  const tabs: { key: Tab; label: string; n: number }[] = [
    { key: "chat", label: "Chat", n: 0 },
    // As the list counts them: without the cancelled ones.
    { key: "lessons", label: "Lessons", n: [...lessons.received, ...lessons.sent].filter((l) => l.status !== "cancelled").length },
    { key: "commission", label: "Commission", n: 0 },
    { key: "calendar", label: "Calendar", n: 0 },
  ];
  const panel = (key: Tab, children: ReactNode) => (
    <div key={key} role="tabpanel" id={`${ids}-${key}`} aria-labelledby={`${ids}-${key}-tab`} hidden={shown !== key} className="bpan">
      {children}
    </div>
  );
  /** Another tab than the chat: drawn only while it is open. */
  const tab = (key: Tab, children: ReactNode) => panel(key, shown !== key ? null : <div className="scroll">{instructor === undefined ? <p className="empty">{NO_CARD}</p> : children}</div>);
  return (
    <>
      <div className="bline navi">
        <BackArrow onClick={onBack} />
        <span className="av" aria-hidden>
          {photo === null ? initials(row.client) : <img src={photo} alt="" style={{ width: "100%", height: "100%", borderRadius: "50%", objectFit: "cover" }} />}
        </span>
        <span className="nm" title={row.client}>
          {row.client}
        </span>
        {row.sample ? <span className="chip q">Sample</span> : null}
        <button type="button" className="ib ask end" aria-label="Agent" title="Agent" onClick={() => go("dispatch")}>
          <RobotIcon className="i" />
        </button>
      </div>
      {row.problems.length === 0 ? null : (
        <p role="alert" className="cerr">
          {row.problems[0]}
        </p>
      )}
      <div role="tablist" aria-label="Instructor" className="tabs navi">
        {tabs.map((t) => (
          <button key={t.key} id={`${ids}-${t.key}-tab`} type="button" role="tab" aria-selected={shown === t.key} aria-controls={`${ids}-${t.key}`} onClick={() => go(t.key)}>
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
      <div className="bcols one">
        {panel("chat", <ChatScreen row={row} rpc={rpc} place={place} job={job} report={report} refetch={refetch} onOpenDispatch={() => go("dispatch")} whatsapp={whatsapp} special={special} />)}
        {tab("lessons", <InstructorLessons name={row.client} lessons={lessons} onOpen={onOpenBooking} />)}
        {instructor === undefined ? null : (
          <>
            {tab("commission", <InstructorCommission instructor={instructor} rows={rows} book={book} share={share} currency={currency} rpc={rpc} report={report} refetch={refetch} onOpen={onOpenBooking} onDeleted={onDeleted} />)}
            {tab("calendar", <InstructorCalendar instructor={instructor} book={book} share={share} rpc={rpc} refetch={refetch} cards={shareCards} today={today ?? todayIn(place.timeZone)} onDay={onDay} />)}
          </>
        )}
      </div>
    </>
  );
}
