// An instructor's Calendar tab: their Google address, the switch that lets them see when you are
// open, and when they look open. And the notes about that: who else can see your times (in
// Settings), and what is wrong with them. A doubt never reads as "off". Styled by ui/style.ts (.seer).
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Rpc } from "../app";
import { usePortalScopeProps } from "../lib/portal-scope";
import { checkGoogle, type Instructor, type InstructorBook } from "../src/instructors";
import type { SettingsCalendars } from "../src/settings-view";
import type { PersonShare } from "../src/share";
import type { ShareState } from "../src/share-rpc";
import { monthBlocks } from "../src/calendar";
import { useCopy } from "./CalendarButtons";
import { CalendarView } from "./CalendarView";
import { I } from "./icons";
import { SelectBox } from "./SelectBox";
import { UNANSWERED, words, type ShareCards } from "./useShareCards";

/** NEEDS_OK of src/gws-share.ts, which the page can't import (it runs gws). A test keeps them the same. */
export const NEEDS_OK = "Google needs your OK once before Lessons can share. Ask Claude to set up sharing.";
/** The same for NO_ACCOUNT of src/share-record.ts and ADDRESS_CHANGED of src/share-rpc.ts. */
export const NO_ACCOUNT = "Set up your Google Calendar first.";
export const ADDRESS_CHANGED = "The address changed. Look again.";
const CHECKING = "Still checking with Google.";
const CANT_CHECK = "Can't check with Google right now.";
const ADDRESS_FIRST = "Add their Google address first.";
/** A second tap this soon belongs to the first: the pop-up comes and goes under the finger. */
const DOUBLE_TAP_MS = 400;

/** After a failed share_state: nobody is known to be off, and whoever was listed stays listed. */
export function unknownShare(was: ShareState | null): ShareState {
  return { people: {}, others: was?.others ?? [], old: was?.old ?? null, needsOk: was?.needsOk ?? false, theirs: {}, offers: {}, me: was?.me ?? null, starts: was?.starts ?? [], calendar: was?.calendar ?? null };
}

/** What an instructor is asked to do, to paste in a chat. */
export function askText(me: string | null): string {
  return `Hi! Can we see each other's open times, so we can pass on lessons? In Google Calendar on a computer: Settings, your calendar, Shared with, Add people, put in ${me ?? "my Google address (ask me for it)"}, and pick "See only free/busy".`;
}

/** His Google calendars, asked for when a Calendar tab opens. */
function useCalendars(rpc: Rpc) {
  const [found, setFound] = useState<SettingsCalendars | null>(null);
  useEffect(() => {
    let here = true;
    const failed = (error: string | null) => here && setFound({ calendars: null, error, chosen: { bookings: null, daysOff: [] } });
    rpc.call("settings_calendars").then((out) => here && setFound(out), (cause) => failed(words(cause)));
    return () => void (here = false);
  }, [rpc]);
  return found;
}

/** Asks before anyone is shared with. Closing it while the share is on its way does not stop that. Drawn on document.body like ui/HeadsUp; Escape is Cancel. */
function AskShare({ name, google, pending, onShare, onCancel }: { name: string; google: string; pending: boolean; onShare: () => void; onCancel: () => void }) {
  const title = useId();
  const scope = usePortalScopeProps();
  const at = useRef<HTMLDivElement>(null);
  // The box itself takes the focus, not a button: an Enter still held down must not answer.
  useEffect(() => at.current?.focus(), []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onCancel]);
  return createPortal(
    <div {...scope} className="lessons huroot">
      <div className="hu">
        <div ref={at} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={title} className="hubox">
          <h2 id={title}>{`Share with ${name}?`}</h2>
          <p>{`Google emails ${google} a link. They see blocks that say only Open or Taken, for the next 60 days. No names, prices, chats or places.`}</p>
          {pending ? <p role="status">Setting up...</p> : null}
          <div className="hubtns">
            <button type="button" className="b go" disabled={pending} onClick={onShare}>
              Share
            </button>
            <button type="button" className="b" onClick={onCancel}>
              {pending ? "Close" : "Cancel"}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const Wrong = ({ children }: { children: string }) => (
  <p role="alert" className="cerr">
    {children}
  </p>
);

type CardProps = {
  instructor: Instructor;
  book: InstructorBook;
  /** share_state's answer; null until the first one. */
  share: ShareState | null;
  rpc: Rpc;
  refetch: () => void;
  /** What he typed and tapped here. */
  cards: ShareCards;
};

/** Their Google address and a box to change it; saved empty, it is removed. A refusal is said here, on the card. */
function Address({ instructor: i, book, rpc, refetch, cards }: Omit<CardProps, "share">) {
  const { text, open } = cards.of(i.id);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  // One in the file that isn't an address is there to be corrected.
  const written = i.google ?? (typeof i.unread?.google === "string" ? i.unread.google : "");
  const typed = text ?? written;
  const save = async () => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      const google = checkGoogle(book, typed, i.id);
      const changed = google !== i.google || i.unread?.google !== undefined;
      if (changed) await rpc.call("instructor_set", { id: i.id, google });
      // Only what was sent: the card may have been drawn anew since, and typed in.
      cards.change(i.id, (was) => ({ ...(was.text === text ? { text: null, open: false } : {}), ...(changed ? { failed: null } : {}) }));
      if (changed) refetch();
    } catch (cause) {
      setError(words(cause));
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  return (
    <>
      <div className="num">
        <span>
          <span className="quiet">Google address</span>
          {i.google === null ? null : ` ${i.google}`}
        </span>
        <button
          type="button"
          className="b ghost"
          aria-label={`${i.google === null ? "Add" : "Change"} ${i.name}'s Google address`}
          aria-expanded={open}
          onClick={() => {
            setError(null);
            // Closing it keeps what he typed.
            cards.change(i.id, (was) => ({ open: !was.open }));
          }}
        >
          {i.google === null ? "Add" : "Change"}
        </button>
      </div>
      {!open ? null : (
        <form
          className="nif"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <input
            type="email"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            aria-label={`${i.name}'s Google address`}
            placeholder="name@gmail.com"
            className="inp dark"
            value={typed}
            readOnly={pending}
            onChange={(e) => {
              setError(null);
              const now = e.target.value;
              cards.change(i.id, () => ({ text: now === written ? null : now }));
            }}
          />
          <button type="submit" className="b" disabled={pending}>
            Save
          </button>
          {error === null ? null : <Wrong>{error}</Wrong>}
        </form>
      )}
    </>
  );
}

/** The switch, the line under it, and the pop-up that asks first. */
function Switch({ instructor: i, share, cards }: Omit<CardProps, "book" | "rpc" | "refetch">) {
  const line = useId();
  // The address the pop-up shows: it stays the one he read, and the server refuses when the card has another by then.
  const [asking, setAsking] = useState<string | null>(null);
  const shown = useRef(false);
  const popped = useRef(0);
  /** Counts the pop-ups: an answer closes only the one it was tapped in. */
  const nth = useRef(0);
  const pop = (address: string | null) => {
    if (address === null && !shown.current) return;
    shown.current = address !== null;
    popped.current = Date.now();
    if (address !== null) nth.current++;
    setAsking(address);
  };
  const shareWith = async (address: string) => {
    const mine = nth.current;
    await cards.send(i.id, address);
    if (nth.current === mine) pop(null);
  };
  const doubleTap = () => Date.now() - popped.current < DOUBLE_TAP_MS;

  const { going, sharing, did, failed } = cards.of(i.id);
  const seen: PersonShare = share?.people[i.id] ?? { state: "cant-check", why: null };
  const now: PersonShare =
    going === "on" && seen.state !== "on" ? { state: "starting", why: null }
    : did !== null ? { state: did.state, why: null }
    : seen;
  // Share may still reach the server after the turning off, so "off" can't be believed yet.
  const { state, why }: PersonShare = sharing && now.state === "off" ? { state: "cant-check", why: UNANSWERED } : now;

  // Google's OK is asked for once, above the cards.
  const short = (text: string) => (text === NEEDS_OK && share?.needsOk ? "See the note at the top." : text);
  const noAddress = state === "off" && i.google === null;
  // The first answer is still out: a tap could mean on or off.
  const checking = share === null;
  // Refused for that a moment ago: nothing was done, though no read has said so yet.
  const unset = why === NO_ACCOUNT || (did?.state === "cant-check" && failed?.why === NO_ACCOUNT);
  const cant = short(why ?? CANT_CHECK);
  const said =
    checking ? CHECKING
    : going === "off" ? "Turning off..."
    : state === "on" ? "On"
    : state === "starting" ? "Setting up..."
    : noAddress ? ADDRESS_FIRST
    // Nothing can be turned off from here before that.
    : unset ? NO_ACCOUNT
    : state === "cant-check" ? `${/[.!?]$/.test(cant) ? cant : `${cant}.`} Tap to turn off.`
    : why === null ? "Off" : short(why);
  // A refusal to turn off means nothing once they are off, nor one to turn on once they are on. One about the
  // address that was sent is over with another on the card, but for the one that says so.
  const stands = failed !== null && (failed.turning === "off" ? state !== "off" : (failed.why === ADDRESS_CHANGED || failed.google === i.google) && (state === "off" || state === "cant-check"));
  const refusal = stands ? short(failed.why) : null;
  return (
    <>
      <button
        type="button"
        className={state === "cant-check" ? "swi maybe" : "swi"}
        // Not known is neither on nor off, and a switch has no third word for it.
        {...(state === "cant-check" ? {} : { role: "switch", "aria-checked": state !== "off" })}
        aria-describedby={line}
        aria-disabled={checking || undefined}
        disabled={noAddress}
        onClick={() => {
          if (checking || going === "off" || doubleTap()) return;
          if (state === "off") {
            cards.change(i.id, () => ({ failed: null }));
            pop(i.google);
          }
          else void cards.send(i.id, null);
        }}
      >
        <span>They can see when you are open</span>
        <i aria-hidden />
      </button>
      <p id={line} role="status" className="quiet">
        {said}
      </p>
      {refusal === null || refusal === said ? null : <Wrong>{refusal}</Wrong>}
      {asking !== null ? (
        <AskShare name={i.name} google={asking} pending={going === "on"} onShare={() => doubleTap() || void shareWith(asking)} onCancel={() => pop(null)} />
      ) : null}
    </>
  );
}

/** When they look open, a month per block, or why that isn't known; and which calendar it comes from. */
function TheirTimes({ instructor: i, share, rpc, refetch, today, onDay }: Omit<CardProps, "book" | "cards"> & { today: string; onDay: (date: string) => void }) {
  const [copy, write] = useCopy();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // What he picked, until the instructors are read anew.
  const [picked, setPicked] = useState<{ value: string; over: Instructor } | null>(null);
  const found = useCalendars(rpc);

  const chosen = i.their_calendar ?? "";
  const value = picked !== null && (saving || picked.over === i) ? picked.value : chosen;
  const list = found?.calendars ?? [];
  const theirs = share?.theirs[i.id];
  const byItself = theirs?.found;
  const offer = share?.offers[i.id];
  const MAIN = "Their main calendar";
  const name = (id: string) => (id === i.google ? MAIN : list.find((c) => c.id === id)?.name.trim() || id);
  const ids = list.filter((c) => !c.canWrite && c.id !== byItself?.id).map((c) => c.id);
  // The first choice no longer stands for their main calendar then, and an offer may be someone else's.
  if ((byItself !== undefined || offer !== undefined || theirs?.several) && i.google !== null && !ids.includes(i.google)) ids.push(i.google);
  // The one chosen is named, also when Google can't be asked or he may write to it by now.
  if (chosen !== "" && !ids.includes(chosen)) ids.push(chosen);
  const pick = async (next: string) => {
    setError(null);
    setPicked({ value: next, over: i });
    setSaving(true);
    try {
      await rpc.call("instructor_set", { id: i.id, their_calendar: next === "" ? null : next });
      refetch();
    } catch (cause) {
      setPicked(null);
      setError(words(cause));
    } finally {
      setSaving(false);
    }
  };

  // Not in an answer that has no word on them at all: share_state failed.
  const unchecked = theirs === undefined ? share !== null && share.people[i.id] === undefined : theirs.state === "unchecked";
  const nothingToAsk = i.google === null && i.their_calendar === null;
  const why =
    offer !== undefined ? `"${offer.name}" is in your Google calendars.`
    : theirs?.several ? "Two calendars may be theirs. Pick one."
    : nothingToAsk ? ADDRESS_FIRST
    : unchecked ? "Couldn't check with Google."
    : theirs === undefined ? CHECKING
    : theirs.state === "not-shared" ? `${i.name} hasn't shared their calendar with you yet.`
    : null;
  const text = askText(share?.me ?? null);
  return (
    <>
      <section className="card seer" aria-label="When they look open">
        <h4>When they look open</h4>
        {why !== null ? <p>{why}</p> : theirs === undefined ? null : (
          <CalendarView alone days={[]} months={monthBlocks(today, theirs.to)} today={today} onDay={onDay} others={[{ id: i.id, name: i.name, times: theirs }]} who={i.id} starts={share?.starts} />
        )}
        {offer === undefined ? null : (
          <button type="button" className="b" disabled={saving} onClick={() => void pick(offer.id)}>
            Use it
          </button>
        )}
        {byItself === undefined ? null : <p className="quiet">{`From their calendar "${byItself.name}".`}</p>}
        {theirs?.state === "not-shared" ? <p className="quiet">If Google emailed you about it, open that email and add the calendar.</p> : null}
        {offer === undefined && !theirs?.several && !nothingToAsk && (unchecked || theirs?.state === "not-shared") ? (
          <>
            <button type="button" className="b" onClick={() => void write(text)}>
              <I.copy />
              {copy === "copied" ? "Copied" : "Copy what to ask"}
            </button>
            {copy === "failed" ? (
              <>
                <Wrong>Couldn't copy. Select this and copy it:</Wrong>
                <p>{text}</p>
              </>
            ) : null}
          </>
        ) : null}
      </section>
      <section className="card seer" aria-label="Their times come from">
        <SelectBox
          label="Their times come from"
          className="fieldl"
          value={value}
          disabled={saving}
          options={[{ value: "", label: byItself?.name ?? (offer !== undefined || theirs?.several ? "Not picked yet" : "Their Google address") }, ...ids.map((id) => ({ value: id, label: name(id) }))]}
          onChange={(next) => void pick(next)}
        />
        {found === null ? <p className="quiet">Reading your Google calendars...</p> : found.calendars === null ? <p className="quiet">{found.error ?? "Your Google calendars can't be read."}</p> : null}
        {error === null ? null : <Wrong>{error}</Wrong>}
      </section>
    </>
  );
}

/** The Calendar tab of an instructor: who may see your times, then theirs. A sample shares nothing. */
export function InstructorCalendar({ today, onDay, ...card }: CardProps & { today: string; onDay: (date: string) => void }) {
  if (card.instructor.sample) return <div className="comm"><p className="quiet">A sample has no Google Calendar to share.</p></div>;
  return (
    <div className="comm">
      <ShareWarnings share={card.share} />
      <section className="card seer" aria-label="Your times">
        <Address {...card} />
        <Switch {...card} />
      </section>
      <TheirTimes {...card} today={today} onDay={onDay} />
    </div>
  );
}

/** Google's OK, and times that may be old: on top of Settings and of each instructor's Calendar tab. */
export function ShareWarnings({ share }: { share: ShareState | null }) {
  if (share === null) return null;
  const { old, needsOk } = share;
  return (
    <>
      {/* When that is also why the times are old, it is said once, in that line. */}
      {needsOk && old !== NEEDS_OK ? <p className="needs">{NEEDS_OK}</p> : null}
      {old === null ? null : <p className="needs">{`Your shared times may be out of date: ${old}`}</p>}
    </>
  );
}

/** In Settings, under the calendar instructors see: everyone on it who is none of the instructors. */
export function OthersOn({ share, rpc, refetch }: { share: ShareState | null; rpc: Rpc; refetch: () => void }) {
  const [failed, setFailed] = useState<{ rule: string; why: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const busy = useRef(false);
  if (share === null) return null;
  const { others, needsOk } = share;
  if (others.length === 0) return null;
  const remove = async (rule: string) => {
    if (busy.current) return;
    busy.current = true;
    setRemoving(rule);
    setFailed(null);
    try {
      await rpc.call("share_off", { rule });
    } catch (cause) {
      setFailed({ rule, why: words(cause) });
    } finally {
      busy.current = false;
      setRemoving(null);
      refetch();
    }
  };
  return (
    <section className="seer" aria-label="Also on your shared times">
      <b>Also on your shared times:</b>
      <ul>
        {others.map((o) => (
          <li key={o.rule}>
            <span>{o.wide ? `${o.who} has more access than Lessons gives.` : o.who}</span>
            <button type="button" className="b" aria-label={`${removing === o.rule ? "Removing" : "Remove"} ${o.who}`} disabled={removing !== null} onClick={() => void remove(o.rule)}>
              {removing === o.rule ? "Removing..." : "Remove"}
            </button>
            {failed?.rule === o.rule ? <Wrong>{failed.why === NEEDS_OK && needsOk ? "See the note at the top." : failed.why}</Wrong> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
