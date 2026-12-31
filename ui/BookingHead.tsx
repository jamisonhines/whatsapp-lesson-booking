// One booking's header: a single sticky line (Back on a phone, the photo, the
// name, its tags, the people and lesson counts, the total and the Agent), the
// steps' pill in it on a phone, and the wide steps under it.
import type { Booking } from "../server";
import { bookingSteps } from "../src/board";
import { peopleText, type Sport } from "../src/booking";
import type { InstructorBook } from "../src/instructors";
import { initials } from "../src/format";
import { money } from "../src/format";
import { RobotIcon } from "./bits";
import { BackArrow, I } from "./icons";
import { Steps, StepsPill } from "./Steps";

const TAG: Record<Sport, string> = { ski: "SKI", snowboard: "SNB" };
const SPORT: Record<Sport, string> = { ski: "ski", snowboard: "snowboard" };

export function BookingHead({ row, currency, book, photo, onBack, onAgent }: { row: Booking; currency: string; book?: InstructorBook; photo: string | null; onBack?: () => void; onAgent: () => void }) {
  const steps = bookingSteps(row, currency, book);
  const total = money(row.money.total, currency);
  const about = [row.people > 0 ? peopleText(row.people) : "", row.sports.map((s) => SPORT[s]).join(" + ")].filter((t) => t !== "").join(" · ");
  return (
    <>
      <div className="bline navi">
        {onBack === undefined ? null : <BackArrow onClick={onBack} />}
        <span className="av" aria-hidden>
          {photo === null ? initials(row.client) : <img src={photo} alt="" style={{ width: "100%", height: "100%", borderRadius: "50%", objectFit: "cover" }} />}
        </span>
        <span className="nm" title={row.client}>
          {row.client}
        </span>
        {row.sports.map((s) => (
          <span key={s} className="chip">
            {TAG[s]}
          </span>
        ))}
        {row.sample ? <span className="chip q">Sample</span> : null}
        {row.problems.length > 0 ? <span role="img" aria-label="Needs a look" title="Needs a look" className="flag" /> : null}
        <span className="meta">
          <span title="People">
            <I.user />
            {row.people}
          </span>
          <span title="Lessons">
            <I.cal />
            {row.lessons}
          </span>
          <b>{total}</b>
        </span>
        <StepsPill items={steps} total={total} about={about} />
        <button type="button" className="ib ask" aria-label="Agent" title="Agent" onClick={onAgent}>
          <RobotIcon className="i" />
        </button>
      </div>
      <Steps items={steps} />
    </>
  );
}
