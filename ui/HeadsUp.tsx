// The pop-up after a lesson lands on a day with other lessons or something
// blocked: Keep it, Undo, or Open one of the other bookings. Escape is Keep it.
// A notice, never a hold: the change is already saved. Styled by ui/style.ts (.hu).
//
// Drawn on document.body, so no part of the page can clip it or scroll it away;
// the wrapper keeps the page's colors and styles (.lessons.huroot has no box).
import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { usePortalScopeProps } from "../lib/portal-scope";
import type { Lesson } from "../src/booking";
import { HEADS_UP_LABEL } from "../src/headsup";
import { dateText } from "./LessonCard";
import type { Landed } from "./useBookingEdit";

export function HeadsUp({
  landed,
  lesson,
  invited,
  pending,
  onKeep,
  onUndo,
  onOpen,
}: {
  landed: Landed;
  /** The lesson as it was saved. */
  lesson: Lesson;
  /** Someone is a guest on this lesson's calendar entry. */
  invited: boolean;
  /** Undo is running: every button and Escape wait for it. */
  pending: boolean;
  onKeep: () => void;
  onUndo: () => void;
  onOpen: (bookingId: string) => void;
}) {
  const title = useId();
  // bb's markers: without them it counts a click or focus in here as outside the plugin.
  const scope = usePortalScopeProps();
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => keep.current?.focus(), [landed]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pending) onKeep();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onKeep, pending]);

  return createPortal(
    <div {...scope} className="lessons huroot">
      <div className="hu">
        <div role="dialog" aria-modal="true" aria-labelledby={title} className="hubox">
          <h2 id={title}>{`Heads-up: ${dateText(lesson)}, ${lesson.start}`}</h2>
          <ul>
            {landed.lines.map((line, i) => {
              if (line.kind === "unchecked") return null;
              const id = line.bookingId;
              return (
                <li key={i}>
                  <b>{HEADS_UP_LABEL[line.kind]}</b>
                  <span>{line.text}</span>
                  {id === undefined ? null : (
                    <button type="button" className="b" disabled={pending} onClick={() => onOpen(id)}>
                      Open
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {landed.lines
            .filter((line) => line.kind === "unchecked")
            .map((line, i) => (
              <p key={i} className="quiet">
                {line.text}
              </p>
            ))}
          {invited && landed.moved ? <p className="huwarn">They were already emailed the new time. Undo emails them again.</p> : null}
          <div className="hubtns">
            <button ref={keep} type="button" className="b go" disabled={pending} onClick={onKeep}>
              Keep it
            </button>
            <button type="button" className="b" disabled={pending} onClick={onUndo}>
              Undo
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
