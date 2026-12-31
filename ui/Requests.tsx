// Lesson requests on the page. Their request or details is a card in place of the bubble, with its
// buttons, and a block in the Timeline until he answers; my own has one line with what can be done next,
// under its last message and on the lesson's card. Every button only puts words in the chat's box or changes a booking: he taps Send himself.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Booking } from "../server";
import type { Rpc } from "../app";
import type { ChatMessage } from "../src/chat";
import type { DayOff } from "../src/daysoff";
import { LEVEL_LABEL, lengthText, money } from "../src/format";
import { instructorChatId } from "../src/instructor-chat";
import { instructorName, type InstructorBook } from "../src/instructors";
import { cutOf, longDay, readMessage, totalOf, wordsAround, type DetailLesson, type TermLesson } from "../src/request";
import { alsoOn, lastAbout, lengthOf, mineText, standing, type Ask } from "../src/request-view";
import type { RequestView } from "../src/requests";

export type RequestsHere = {
  rpc: Rpc;
  refetch: () => void;
  requests: RequestView[];
  /** The instructors' chats, for what is in their boxes. */
  chats: Booking[];
  book: InstructorBook;
  rows: Booking[];
  daysOff: DayOff[];
  calendarBusy: DayOff[];
  /** How long his own lessons are. */
  minutes: number;
  openChat: (instructor: string) => void;
  openBooking: (id: string) => void;
};
/** Null until the page has loaded: no requests are shown and nothing can be asked. */
export const RequestsContext = createContext<RequestsHere | null>(null);

type Call = "request_answer" | "request_details" | "request_off" | "request_said" | "request_add" | "request_drop" | "request_again" | "request_ask";
/** One tap at a time; a refusal is said right there. True when it went through. */
export function useTap(here: RequestsHere | null) {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tap = async (method: Call, input: object): Promise<boolean> => {
    if (here === null || busy.current) return false;
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      await here.rpc.call(method, input as never);
      here.refetch();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  return { tap, pending, error };
}

/** Whether that instructor's box holds a message about this request. */
const inBoxOf = (here: RequestsHere, instructor: string, code: string) => readMessage(here.chats.find((c) => c.id === instructorChatId(instructor))?.draft ?? null)?.code === code;

const Refused = ({ error }: { error: string | null }) =>
  error === null ? null : (
    <p role="alert" className="cerr">
      {error}
    </p>
  );

/** Where my request stands, and what he can do next. `inChat`: under a message, so there is no chat to open. */
function Mine({ r, here, inChat }: { r: RequestView; here: RequestsHere; inChat: boolean }) {
  const { tap, pending, error } = useTap(here);
  const name = instructorName(here.book, r.instructor);
  const key = r.key;
  const inBox = inBoxOf(here, r.instructor, r.code);
  const button = (label: string, onClick: () => void, go = false) => (
    <button key={label} type="button" className={go ? "b go" : "b"} disabled={pending} onClick={onClick}>
      {label}
    </button>
  );
  /** Then to the chat, where he reads the words and taps Send. */
  const write = async (method: Call) => {
    if ((await tap(method, { key })) && !inChat) here.openChat(r.instructor);
  };
  const off = button("Call it off", () => void write("request_off"));
  const buttons: ReactNode[] = [];
  if (r.wrote !== null) {
    if (!inBox) buttons.push(button("Write it again", () => void write("request_again"), true));
    else if (!inChat) buttons.push(button("Open the chat", () => here.openChat(r.instructor), true));
    if (r.wrote !== "off") buttons.push(off);
    // They may never have got the request, so there may be nothing to call off.
    else if (r.state === null) buttons.push(button("Remove", () => void tap("request_off", { key })));
  } else if (r.state === "yes" && !r.handed) buttons.push(button("Send name and number", () => void write("request_details"), true), off);
  else if (r.state === "no") buttons.push(button(r.handed ? "Take it back" : "Remove", () => void tap("request_off", { key })));
  else if (r.state === "asked" || r.state === null) {
    buttons.push(button("They said yes", () => void tap("request_said", { key, yes: true })), button("They said no", () => void tap("request_said", { key, yes: false })), off);
  } else if (r.state !== "off") buttons.push(off);
  return (
    <div className="rq mine">
      <p>
        <b>{mineText(r, name)}</b>
        {!inChat && r.lessons.length > 1 ? <small>{` ${r.lessons.length} lessons together`}</small> : null}
      </p>
      {buttons.length === 0 ? null : <div className="rqb">{buttons}</div>}
      <Refused error={error} />
    </div>
  );
}

/** On a lesson's card: my open requests for it. Looks for answers once when the card opens. */
export function LessonRequests({ booking, lesson }: { booking: string; lesson: string }) {
  const here = useContext(RequestsContext);
  const mine = (here?.requests ?? []).filter((r) => r.way === "out" && r.booking === booking && r.state !== "off" && r.lessons.includes(lesson));
  const any = mine.length > 0;
  const rpc = here?.rpc;
  useEffect(() => {
    // Only a look: when WhatsApp can't be read, the line stays as it was.
    if (any && rpc !== undefined) void Promise.resolve(rpc.call("request_check", { id: booking })).catch(() => undefined);
  }, [any, rpc, booking]);
  return here === null ? null : (
    <>
      {mine.map((r) => (
        <Mine key={r.key} r={r} here={here} inChat={false} />
      ))}
    </>
  );
}

const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
/** "Fri 15 Jan" */
const day = (date: string) => longDay(date).slice(0, -5);

function LessonLines({ l, currency, count, who, meet = null }: { l: Pick<TermLesson, "date" | "start" | "end" | "sport" | "price">; currency: string; count: number; who: string | null; meet?: string | null }) {
  return (
    <>
      <div className="rql">
        <b>{`${day(l.date)}, ${l.start} to ${l.end}`}</b>
        <span>{money(l.price, currency)}</span>
      </div>
      <p className="q">{`${l.sport === "ski" ? "Ski" : "Snowboard"}, ${people(count)}`}</p>
      {who === null ? null : <p className="q">{who}</p>}
      {meet === null ? null : <p className="q">{`Meet: ${meet}`}</p>}
    </>
  );
}

function Sums({ t }: { t: { currency: string; percent: number; lessons: { price: number }[] } }) {
  const line = (label: string, n: number, strong = false) => (
    <div className={strong ? "rql keep" : "rql q"}>
      <span>{label}</span>
      <span>{money(n, t.currency)}</span>
    </div>
  );
  return (
    <div className="rqs">
      {line("Total", totalOf(t))}
      {line(`Their cut, ${t.percent}%`, cutOf(t))}
      {line("You keep", Math.round((totalOf(t) - cutOf(t)) * 100) / 100, true)}
    </div>
  );
}

const levels = (l: TermLesson) => (l.levels.every((x) => x === null) ? null : l.levels.map((x) => (x === null ? "Level not known" : LEVEL_LABEL[x])).join(", "));
const names = (l: DetailLesson) => l.who.map((p) => (p.level === null ? p.name : `${p.name} (${LEVEL_LABEL[p.level].toLowerCase()})`)).join(", ");

/** What else he has then, and what is different from his own lessons. */
function Then({ l, here, except }: { l: TermLesson; here: RequestsHere; except: string | null }) {
  const on = alsoOn(l, here, except);
  const long = lengthOf(l);
  return (
    <>
      {on.length === 0 ? <p className="free">Nothing else on then.</p> : <p className="also">{`Same time: ${on.join("; ")}`}</p>}
      {long === here.minutes ? null : <p className="also">{`This one is ${lengthText(long)}. Yours are ${lengthText(here.minutes)}.`}</p>}
    </>
  );
}

/** Their request, details or calling off. `last`: the newest message about it, the only one with buttons. */
function Theirs({ m, messages, instructor, here, last, time }: { m: ChatMessage; messages: ChatMessage[]; instructor: string; here: RequestsHere; last: boolean; time: string }) {
  const { tap, pending, error } = useTap(here);
  const said = readMessage(m.text)!;
  const { code } = said;
  const row = here.requests.find((r) => r.way === "in" && r.instructor === instructor && r.code === code) ?? null;
  const state = standing(row, messages, code);
  const name = instructorName(here.book, instructor);
  const booking = here.rows.find((b) => b.id === row?.booking) ?? null;
  const kept = booking?.slots.some((s) => row!.lessons.includes(s.id) && ["requested", "offered", "booked"].includes(s.status)) ?? false;
  const button = (label: string, method: Call, input: object, go = false) => (
    <button key={label} type="button" className={go ? "b go" : "b"} disabled={pending} onClick={() => void tap(method, input)}>
      {label}
    </button>
  );
  const answer = (label: string, yes: boolean, go = false) => button(label, "request_answer", { instructor, code, yes }, go);
  const see = booking === null ? null : (
    <button key="see" type="button" className="b" onClick={() => here.openBooking(booking.id)}>
      Open the booking
    </button>
  );

  let words: string | null = null;
  let buttons: ReactNode[] = [];
  if (state === "off") {
    words = kept ? `${name} called this off. The lessons are still on your schedule.` : `${name} called this off.`;
    buttons = kept ? [button("Cancel the lessons", "request_drop", { key: row!.key }, true), see] : [];
  } else if (row?.wrote === "yes" || row?.wrote === "no") {
    const inBox = inBoxOf(here, instructor, code);
    words = inBox ? `Your ${row.wrote} is in the box. Read it, then tap Send.` : `Your ${row.wrote} isn't sent yet.`;
    const turn = said.kind === "details" ? (row.wrote === "yes" ? "I can't after all" : "I can after all") : row.wrote === "yes" ? "Decline" : "Accept";
    buttons = [inBox ? null : button("Write it again", "request_again", { key: row.key }, true), answer(turn, row.wrote === "no"), row.wrote === "yes" ? see : null];
  } else if (said.kind === "details" && state !== "no") {
    words = row?.added && booking !== null ? "On your booking." : null;
    buttons = words === null ? [button("Add to the booking", "request_add", { instructor, code }, true)] : [see, kept ? answer("I can't after all", false) : null];
  } else if (state === "yes") {
    words = `You said yes. ${name} sends the name and number once it is confirmed.`;
    // A yes typed by hand keeps nothing yet: the tap does.
    buttons = kept ? [see, answer("I can't after all", false)] : [answer("Keep the lessons", true, true), answer("I can't after all", false)];
  } else if (state === "no") {
    words = "You said no.";
    buttons = [answer("I can after all", true)];
  } else if (state === "sent") words = `${name} sent the name and number.`;
  else buttons = [answer("Accept", true, true), answer("Decline", false)];

  const foot = !last ? null : (
    <>
      {words === null ? null : <p className="rqw">{words}</p>}
      {buttons.length === 0 ? null : <div className="rqb">{buttons}</div>}
      <Refused error={error} />
    </>
  );
  if (said.kind === "off") return foot === null ? null : <div className="rq">{foot}</div>;
  const terms = said.kind === "request" ? said.terms : null;
  const details = said.kind === "details" ? said.details : null;
  if (terms === null && details === null) return null;
  const around = wordsAround(m.text!);
  return (
    <div className="rq card" role="group" aria-label={details === null ? `Lesson request from ${name}` : `Lesson details from ${name}`}>
      <p className="rqh">
        <b>{details === null ? "Lesson request" : "Name and number"}</b>
        <small>{code}</small>
      </p>
      {details === null ? null : (
        <p className="rqc">
          <b>{details.client}</b>
          <span>{details.whatsapp}</span>
        </p>
      )}
      <ol>
        {terms?.lessons.map((l, i) => (
          <li key={i}>
            <LessonLines l={l} currency={terms.currency} count={l.people} who={levels(l)} />
            {last && state !== "off" ? <Then l={l} here={here} except={row?.booking ?? null} /> : null}
          </li>
        ))}
        {details?.lessons.map((l, i) => (
          <li key={i}>
            <LessonLines l={l} currency={details.currency} count={l.who.length} who={names(l)} meet={l.meet} />
          </li>
        ))}
      </ol>
      <Sums t={(terms ?? details)!} />
      {around.length === 0 ? null : <p className="rqa">{`${name} also wrote: ${around.join("\n")}`}</p>}
      {foot}
      <span className="rqt">{time}</span>
    </div>
  );
}

/** In the Timeline: a lesson he is asked about, with the answer. After it, to the chat, where the words wait for Send. */
export function AskBlock({ ask }: { ask: Ask }) {
  const here = useContext(RequestsContext);
  const { tap, pending, error } = useTap(here);
  if (here === null) return null;
  const also = alsoOn(ask, here, null);
  const all = ask.others.length + 1;
  const answer = async (yes: boolean) => {
    if (await tap("request_answer", { instructor: ask.instructor, code: ask.code, yes })) here.openChat(ask.instructor);
  };
  return (
    <div className="askb" role="group" aria-label={`${ask.name} asks you, ${day(ask.date)} ${ask.start}`}>
      <p className="tm">{ask.start}</p>
      <div>
        <p className="top">
          <b>{`${ask.name} asks you`}</b>
          <span>Your answer?</span>
        </p>
        <p>{`${ask.sport === "ski" ? "Ski" : "Snowboard"}, ${people(ask.people)}, ${money(ask.price, ask.currency)}, their cut ${ask.percent}%`}</p>
        {all === 1 ? null : <p>{`Together with ${ask.others.map((o) => `${day(o.date)}, ${o.start}`).join(" and ")}`}</p>}
        {also.length === 0 ? null : <p className="also">{`Same time: ${also.join("; ")}`}</p>}
        {ask.late ? <p>One of these days is over, so you can't accept it as it stands.</p> : null}
        <div className="rqb">
          {ask.late ? null : (
            <button type="button" className="b go" disabled={pending} onClick={() => void answer(true)}>
              {all === 1 ? "Accept" : all === 2 ? "Accept both" : `Accept all ${all}`}
            </button>
          )}
          <button type="button" className="b" disabled={pending} onClick={() => void answer(false)}>
            Decline
          </button>
          <button type="button" className="b" onClick={() => here.openChat(ask.instructor)}>
            Open the chat
          </button>
        </div>
        <Refused error={error} />
      </div>
    </div>
  );
}

/** What a chat shows for one message: `card` in place of the bubble, or `under` it; null for an ordinary message. */
export type Special = (m: ChatMessage, messages: ChatMessage[], time: string) => { card?: ReactNode; under?: ReactNode } | null;

export function useRequestMessages(instructor: string | null): Special | undefined {
  const here = useContext(RequestsContext);
  if (here === null || instructor === null) return undefined;
  return (m, messages, time) => {
    const said = readMessage(m.text);
    if (said === null) return null;
    const mine = here.requests.find((r) => r.way === "out" && r.instructor === instructor && r.code === said.code);
    const last = lastAbout(messages, (code) => here.requests.some((r) => r.way === "out" && r.instructor === instructor && r.code === code)).get(said.code) === m.id;
    if (mine !== undefined) return last ? { under: <Mine r={mine} here={here} inChat /> } : null;
    if (m.fromMe || said.kind === "yes" || said.kind === "no") return null;
    if ((said.kind === "request" && said.terms === null) || (said.kind === "details" && said.details === null)) {
      return { under: <p className="rq rqw">The words of this message were changed, so it has no buttons. Ask them to send it again.</p> };
    }
    const theirs = <Theirs m={m} messages={messages} instructor={instructor} here={here} last={last} time={time} />;
    return said.kind === "off" ? { under: theirs } : { card: theirs };
  };
}
