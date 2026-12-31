// "Delete instructor" at the bottom of their Commission tab, and the pop-up that asks first, or says why not
// (src/commission.ts, staysWhy). The server checks it all again. Drawn on document.body like ui/HeadsUp.
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePortalScopeProps } from "../lib/portal-scope";
import { staysWhy } from "../src/commission";
import type { Instructor } from "../src/instructors";
import type { PersonShare } from "../src/share";
import { words } from "./useShareCards";

/** A second tap this soon belongs to the first: the pop-up comes under the finger. */
const DOUBLE_TAP_MS = 400;

export function DeleteInstructor({ instructor: i, open, share, onDelete, report }: {
  instructor: Instructor;
  /** Their lessons with the cut still open. */
  open: number;
  /** What the switch says; undefined while that isn't known. */
  share: PersonShare | undefined;
  onDelete: () => Promise<unknown>;
  /** The page's error line: for a refusal that comes when the pop-up is closed. */
  report: (cause: unknown) => void;
}) {
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => {
    setAsking(false);
    button.current?.focus();
  };
  return (
    <>
      <div className="acts">
        <button ref={button} type="button" className="b ghost" aria-label={`Delete ${i.name}`} onClick={() => setAsking(true)}>
          Delete instructor
        </button>
      </div>
      {asking ? <Ask instructor={i} open={open} share={share} onDelete={onDelete} report={report} onClose={close} /> : null}
    </>
  );
}

function Ask({ instructor: i, open, share, onDelete, report, onClose }: Parameters<typeof DeleteInstructor>[0] & { onClose: () => void }) {
  const title = useId();
  const scope = usePortalScopeProps();
  const at = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const shown = useRef(true);
  const since = useRef(Date.now());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The box itself takes the focus, not a button: an Enter still held down must not answer.
  useEffect(() => {
    shown.current = true;
    at.current?.focus();
    return () => void (shown.current = false);
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onClose]);
  const why = staysWhy(i.name, open);
  const sees = !i.sample && i.google !== null && share?.state !== "off";
  const go = async () => {
    if (busy.current || Date.now() - since.current < DOUBLE_TAP_MS) return;
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      // The card goes with the next read, and this box with it.
      await onDelete();
    } catch (cause) {
      if (!shown.current) return report(cause);
      setError(words(cause));
      setPending(false);
      busy.current = false;
    }
  };
  return createPortal(
    <div {...scope} className="lessons huroot">
      <div className="hu">
        <div ref={at} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={title} className="hubox">
          <h2 id={title}>{why === null ? `Delete ${i.name}?` : `${i.name} can't be deleted yet`}</h2>
          {why !== null ? (
            <p>{why}</p>
          ) : (
            <>
              <p>Their card, number and cut go. Lessons already settled keep their name. Your WhatsApp chat with them stays.</p>
              {sees ? <p>They stop seeing when you are open first.</p> : null}
            </>
          )}
          {pending ? <p role="status">Deleting...</p> : null}
          {error === null ? null : (
            <p role="alert" className="cerr">
              {error}
            </p>
          )}
          <div className="hubtns">
            {why !== null ? null : (
              <button type="button" className="b go" disabled={pending} onClick={() => void go()}>
                Delete
              </button>
            )}
            <button type="button" className="b" onClick={onClose}>
              {why !== null || pending ? "Close" : "Cancel"}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
