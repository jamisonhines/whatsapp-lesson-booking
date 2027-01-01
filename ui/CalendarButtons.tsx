// One lesson's calendar choices: copy the link for the client, add the lesson
// to your own calendar, and what the calendar sync says about it (its event,
// the invite's answer), and Invite by email. Pressing Send there makes Google
// email a real client, so it asks first and names the exact address. Drawn under
// Meeting point on the lesson card and inside the facts column's small menu. A
// cancelled lesson has none.
import { useEffect, useRef, useState } from "react";
import type { Rpc } from "../app";
import type { Booking } from "../server";
import type { Lesson } from "../src/booking";
import { calendarLines } from "../src/cal-words";
import { calendarLink } from "../src/callink";
import { dayText } from "../src/calendar";
import type { CalendarView } from "../src/calsync";
import { lessonLength, timeRange } from "../src/format";
import { inWindow, markerOf } from "../src/lesson-event";
import type { PlaceSettings } from "../src/settings";
import { I } from "./icons";

const COPIED_MS = 2000;

/** The link, or null until the lesson has a date and a time it can be made from. */
function linkFor(row: Booking, lesson: Lesson, place: PlaceSettings, minutes: number): string | null {
  if (lesson.date === null || lesson.start === null) return null;
  try {
    return calendarLink(row, lesson.id, place, minutes);
  } catch {
    return null; // a date or time the file holds in some other shape
  }
}

/** Writes to the clipboard and says "copied" for 2 seconds, or "failed". */
export function useCopy() {
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const write = async (text: string) => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      setCopy("failed");
      return;
    }
    setCopy("copied");
    timer.current = setTimeout(() => setCopy("idle"), COPIED_MS);
  };
  return [copy, write] as const;
}

/** The lessons an invite can be sent for; the server refuses the rest. */
function canInvite(row: Booking, l: Lesson, calendar: CalendarView, today: string): boolean {
  if (!calendar.on || row.sample || (l.status !== "offered" && l.status !== "booked")) return false;
  if (l.date === null || l.start === null || l.handoff?.way === "out" || l.date < today || !inWindow(l.date, today)) return false;
  return calendar.lessons[markerOf(row.id, l.id)]?.state !== "frozen";
}

/** Who is on this lesson's event as a guest. */
function guestsOf(row: Booking, l: Lesson, calendar: CalendarView): string[] {
  const cal = calendar.lessons[markerOf(row.id, l.id)];
  return cal?.state === "in" ? cal.guests.map((g) => g.email.toLowerCase()) : [];
}

type Source = "booking" | "chat";
/** The question on the page: what Send will do, word for word. */
type Ask = { ids: string[]; email: string; source: Source; when: string };
type Found = { found: string[]; unreadable: boolean; note: string | null };
type Invited = { invited: string[]; already: string[]; failed: { lesson: string; why: string }[]; draft: "saved" | "kept-yours"; draftText: string };

/** Invite by email: the buttons, the question before anything goes, and what came of it. */
function Invite({ row, lesson, calendar, rpc, today, minutes }: { row: Booking; lesson: Lesson; calendar: CalendarView; rpc: Rpc; today: string; minutes: number }) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [looked, setLooked] = useState<Found | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [sent, setSent] = useState<{ email: string; out: Invited } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copy, write] = useCopy();

  const can = canInvite(row, lesson, calendar, today);
  const source: Source = row.email === null ? "chat" : "booking";
  const only = looked?.found.length === 1 ? looked.found[0] : null;
  const email = row.email ?? only ?? (chosen !== null && looked?.found.includes(chosen) ? chosen : null);
  const first = (row.guests[0]?.name ?? row.client).trim().split(/\s+/)[0];
  const invitedHere = email !== null && guestsOf(row, lesson, calendar).includes(email.toLowerCase());
  const open =
    email === null
      ? []
      : row.slots
          .filter((l) => canInvite(row, l, calendar, today) && !guestsOf(row, l, calendar).includes(email.toLowerCase()))
          .sort((a, b) => `${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`));
  const whenOf = (ids: string[]) =>
    ids
      .flatMap((id) => row.slots.filter((l) => l.id === id && l.date !== null && l.start !== null))
      .map((l) => `${dayText(l.date!)}, ${timeRange(l.start!, lessonLength(l, minutes))}`)
      .join(" and ");
  // The question stands only while it still says what would be sent.
  const asking = can && ask !== null && ask.email === email && ask.when === whenOf(ask.ids) ? ask : null;

  const question = (ids: string[]) => {
    if (email === null) return;
    setSent(null);
    setError(null);
    setAsk({ ids, email, source, when: whenOf(ids) });
  };

  const run = async (job: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setSent(null);
    setError(null);
    try {
      await job();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    busyRef.current = false;
    setBusy(false);
  };

  const send = (a: Ask) =>
    run(async () => {
      try {
        const out = (await rpc.call("calendar_invite", { id: row.id, lessons: a.ids, email: a.email, source: a.source })) as Invited;
        setSent({ email: a.email, out });
      } finally {
        setAsk(null);
      }
    });

  const look = () =>
    run(async () => {
      setAsk(null);
      setChosen(null);
      setLooked((await rpc.call("calendar_email_find", { id: row.id })) as Found);
    });

  return (
    <>
      {can && row.email === null ? (
        <>
          <p className="quiet calwhy">Add their email to invite them</p>
          <div className="calrow">
            <button type="button" className="b" disabled={busy} onClick={() => void look()}>
              Look in their chat
            </button>
          </div>
          {looked === null ? null : looked.found.length > 1 ? (
            <div className="calrow">
              {looked.found.map((address) => (
                <button key={address} type="button" className={address === chosen ? "b go" : "b"} aria-pressed={address === chosen} disabled={busy} onClick={() => setChosen(address)}>
                  {address}
                </button>
              ))}
            </div>
          ) : looked.found.length === 0 ? (
            <p className="quiet calwhy">
              {looked.unreadable ? "Something in their messages looks like an email but can't be read. Add it on People." : "No email in their messages. Add it on People."}
            </p>
          ) : null}
          {looked?.note ? <p className="warn calwhy">{looked.note}</p> : null}
        </>
      ) : null}
      {can && email !== null && (!invitedHere || open.length >= 2) ? (
        <div className="calrow">
          {invitedHere ? null : (
            <button type="button" className="b" disabled={busy} onClick={() => question([lesson.id])}>
              {guestsOf(row, lesson, calendar).length > 0 ? "Invite again" : `Invite ${first} by email`}
            </button>
          )}
          <span className="quiet caladdr">{email}</span>
          {open.length >= 2 ? (
            <button type="button" className="b" disabled={busy} onClick={() => question(open.map((l) => l.id))}>
              Invite to all their lessons
            </button>
          ) : null}
        </div>
      ) : null}
      {asking === null ? null : (
        <>
          <p className="calwhy">{`Google will email ${asking.email} an invite to ${asking.when}. Send?`}</p>
          <div className="calrow">
            <button type="button" className="b go" disabled={busy} onClick={() => void send(asking)}>
              Send
            </button>
            <button type="button" className="b" disabled={busy} onClick={() => setAsk(null)}>
              Cancel
            </button>
          </div>
        </>
      )}
      {error === null ? null : <p className="warn calwhy">{error}</p>}
      {sent === null ? null : (
        <>
          {sent.out.invited.length > 0 ? <p className="quiet calwhy">{`Calendar invite sent to ${sent.email}.`}</p> : null}
          {sent.out.invited.length === 0 && sent.out.failed.length === 0 && sent.out.already.length > 0 ? <p className="quiet calwhy">Already invited.</p> : null}
          {sent.out.failed.map((f) => (
            <p key={f.lesson} className="warn calwhy">
              {f.why}
            </p>
          ))}
          {sent.out.invited.length > 0 && sent.out.draft === "kept-yours" ? (
            <>
              <p className="quiet calwhy">Your draft was kept. The invite message:</p>
              <p className="calwhy">{sent.out.draftText}</p>
              <div className="calrow">
                <button type="button" className="b" onClick={() => void write(sent.out.draftText)}>
                  <I.copy />
                  {copy === "copied" ? "Copied" : "Copy"}
                </button>
              </div>
              {copy === "failed" ? (
                <p role="alert" className="cerr">
                  Couldn't copy. Select the message and copy it.
                </p>
              ) : null}
            </>
          ) : null}
        </>
      )}
    </>
  );
}

/** `minutes`: how long a lesson is (settings.md). */
export function CalendarButtons({ row, lesson, place, calendar, rpc, today, minutes }: { row: Booking; lesson: Lesson; place: PlaceSettings; calendar: CalendarView; rpc: Rpc; today: string; minutes: number }) {
  const [copy, copyLink] = useCopy();
  if (lesson.status === "cancelled") return null;
  const url = linkFor(row, lesson, place, minutes);
  const person = row.guests.find((g) => g.id === lesson.guests[0])?.name ?? row.client;
  const first = person.trim().split(/\s+/)[0];
  const lines = calendarLines(calendar, row, lesson, new Date().toISOString());
  const needsWhen = url === null && !lines.some((line) => line.text === "Set the date and time first");

  return (
    <>
      <p className="lab">Calendar</p>
      <div className="calrow">
        <button type="button" className="b" disabled={url === null} onClick={() => url !== null && void copyLink(url)}>
          <I.copy />
          {copy === "copied" ? "Copied" : `Copy link for ${first}`}
        </button>
        {/* With the sync on, an event added by hand would sit beside the synced one. */}
        {calendar.on ? null : url === null ? (
          <button type="button" className="b" disabled>
            <I.ext />
            Add to my calendar
          </button>
        ) : (
          <a className="b" href={url} target="_blank" rel="noopener noreferrer">
            <I.ext />
            Add to my calendar
          </a>
        )}
      </div>
      {needsWhen ? <p className="quiet calwhy">Set the date and time first.</p> : null}
      {copy === "failed" ? (
        <p role="alert" className="cerr">
          {calendar.on ? "Couldn't copy the link." : "Couldn't copy. Long-press Add to my calendar and copy its link."}
        </p>
      ) : null}
      {lines.map((line) => (
        <p key={line.text} className={line.amber ? "warn calwhy" : "quiet calwhy"}>
          {line.link === undefined ? (
            line.text
          ) : (
            <a className="lk" href={line.link} target="_blank" rel="noopener noreferrer">
              {line.text}
            </a>
          )}
        </p>
      ))}
      <Invite row={row} lesson={lesson} calendar={calendar} rpc={rpc} today={today} minutes={minutes} />
    </>
  );
}
