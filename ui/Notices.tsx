// The Overview's header line with its Notices button, and the fold it opens right
// under the header: the daily check's warnings, the lessons still to place, the Auto
// drafts card, then the daily check's quiet lines.
import { useRef } from "react";
import type { Rpc } from "../app";
import type { AutoStatus } from "../server";
import { dayText } from "../src/calendar";
import type { Unplaced } from "../src/free";
import type { HealthView } from "../src/health";
import { autoAlert, type PlaceItem } from "../src/notices";
import type { View } from "../src/route";
import { AutoCard } from "./AutoCard";
import { I } from "./icons";

/** A lesson that has a date but is not on the calendar: what is missing, and what its button says. */
function words(i: Unplaced): { head: string; name: string } {
  const far = i.far === true;
  const head = far ? "1 lesson is not on the calendar: " : "1 lesson has no time yet: ";
  let detail: string;
  if (far && i.date !== null) detail = `, ${Number(i.date.slice(8))} ${new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" }).format(new Date(`${i.date}T00:00:00Z`))} ${i.date.slice(0, 4)}: check the year`;
  else if (i.date !== null) detail = `, ${dayText(i.date)}`;
  else detail = far ? ", no date" : "";
  return { head, name: `${i.client} (${i.sport}${detail})` };
}

export function Notices({
  items,
  auto,
  health,
  open,
  onToggle,
  onOpen,
  rpc,
  report,
  refetch,
  children,
}: {
  items: PlaceItem[];
  auto: AutoStatus | null;
  health: HealthView | null;
  open: boolean;
  onToggle: () => void;
  onOpen: (bookingId: string, view: View) => void;
  rpc: Rpc;
  report: (cause: unknown) => void;
  refetch: () => void;
  /** The rest of the header line, left of the button. */
  children?: React.ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const count = items.length;
  const checks = health?.count ?? 0;
  const total = count + checks;
  const alert = total === 0 && autoAlert(auto);
  const warns = health?.lines.filter((l) => l.warn) ?? [];
  const quiet = health?.lines.filter((l) => !l.warn) ?? [];
  // The label replaces the button's text, so it says the numbers itself.
  const parts = [count > 0 ? `${count} to place` : "", checks > 0 ? `${checks} daily check${checks === 1 ? "" : "s"} to look at` : ""].filter((p) => p !== "");
  const name = total > 0 ? `Notices, ${parts.join(", ")}` : alert ? "Notices, auto drafts need a look" : "Notices";
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || !open) return;
    e.stopPropagation();
    // The focused line goes with the fold: the focus goes back to the button.
    button.current?.focus();
    onToggle();
  };
  return (
    <>
      <div className="ph ohd navi">
        {children}
        <button ref={button} type="button" className={total > 0 ? "nb hot" : "nb"} aria-label={name} aria-expanded={open} aria-controls="lessons-notices" onClick={onToggle} onKeyDown={onKeyDown}>
          <I.bell />
          {total > 0 ? <span className="n">{total}</span> : null}
          {alert ? <i className="dot" aria-hidden /> : null}
        </button>
      </div>
      {open ? (
        // data-keepnav: while open, scrolling never folds the navigation (ui/useHideNav).
        <section id="lessons-notices" className="nfold navi" data-keepnav="" aria-label="Notices" onKeyDown={onKeyDown}>
          {warns.map((l) => (
            <p key={l.text} className="checkline">
              {l.text}
            </p>
          ))}
          {items.map((p, n) => {
            if (p.kind === "no-date") {
              return (
                <div key={`${p.booking.id}-${p.lessonId}`} className="checkline flex flex-wrap items-center justify-between gap-2">
                  <span>
                    1 lesson has no date yet: {p.booking.client} ({p.sport})
                  </span>
                  {/* Lime marks only the one thing to press next. */}
                  <button type="button" className={n === 0 ? "b go" : "b"} onClick={() => onOpen(p.booking.id, "lessons")}>
                    Pick a date
                  </button>
                </div>
              );
            }
            const { head, name } = words(p.item);
            return (
              <div key={`${p.item.bookingId}-${p.item.lessonId}`} className="checkline">
                {head}
                <button type="button" onClick={() => onOpen(p.item.bookingId, "chat")} className="min-h-10 font-semibold underline-offset-2 hover:underline">
                  {name}
                </button>
              </div>
            );
          })}
          {auto !== null ? <AutoCard folded auto={auto} rpc={rpc} report={report} refetch={refetch} /> : count === 0 && warns.length === 0 ? <p>Nothing waiting.</p> : null}
          {quiet.map((l) => (
            <p key={l.text} className="hq">
              {l.text}
            </p>
          ))}
        </section>
      ) : null}
    </>
  );
}
