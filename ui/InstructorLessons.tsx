// An instructor's Lessons tab: every lesson they sent you, then those you handed to them, settled and
// cancelled ones too. What it means in money is on the Commission tab. A tap opens the booking.
import { dayText } from "../src/calendar";
import type { HandedLesson } from "../src/commission";
import { LESSON_STATUS_LABEL } from "../src/view";

function Group({ title, lessons, onOpen }: { title: string; lessons: HandedLesson[]; onOpen: (bookingId: string) => void }) {
  if (lessons.length === 0) return null;
  return (
    <section className="card" aria-label={title}>
      <h4>{title}</h4>
      {lessons.map((l) => (
        <button key={`${l.bookingId}-${l.lessonId}`} type="button" className={l.status === "cancelled" ? "kv line-through" : "kv"} onClick={() => onOpen(l.bookingId)}>
          <span>{[l.client, [l.date === null ? "no date" : dayText(l.date), ...(l.start === null ? [] : [l.start])].join(", ")].join(" · ")}</span>
          {LESSON_STATUS_LABEL[l.status]}
        </button>
      ))}
    </section>
  );
}

export function InstructorLessons({ name, lessons: { received, sent }, onOpen }: { name: string; lessons: { received: HandedLesson[]; sent: HandedLesson[] }; onOpen: (bookingId: string) => void }) {
  return (
    <div className="comm">
      {received.length + sent.length > 0 ? null : <p className="quiet">{`No lessons with ${name} yet. Pick who teaches on a lesson's card, in the client's booking.`}</p>}
      <Group title="Sent you" lessons={received} onOpen={onOpen} />
      <Group title="You sent" lessons={sent} onOpen={onOpen} />
    </div>
  );
}
