// One lesson on the Lessons tab. Closed: status dot, date, start time (under a
// day heading, the time range and no date), one person icon per person, sport.
// Tapped, it opens in place, stacked:
// status and sport (dropdowns), date and time, who is on it (one row each),
// the price (a pencil opens one box for the whole lesson), the meeting point (a
// pencil opens a box), another lesson the same day, and delete (two taps).
// Two empty slots take what later parts add: under the price (commission) and
// under the meeting point (the calendar). Styled by ui/style.ts (.lc).
import { useEffect, useState, type ReactNode } from "react";
import type { Booking } from "../server";
import { dayText } from "../src/calendar";
import { LESSON_STATUSES, SPORTS, type Lesson, type LessonMoney, type LessonStatus, type Sport } from "../src/booking";
import { headsUpText } from "../src/headsup";
import { addLessonSameDay, deleteLesson, parsePrice, setOnLesson, updateLesson, type Part } from "../src/lessons";
import type { Rules } from "../src/rules";
import { currencySymbol, endTime, lessonLength, minutesTo, money } from "../src/format";
import { LESSON_STATUS_LABEL, LEVEL_LABEL, SPORT_LABEL, initials, timeRange } from "../src/view";
import { I } from "./icons";
import { cn } from "@/lib/utils";

const OWN = "own";
const ANOTHER = "another";
/** One of his usual lessons: a start in settings.md, and the usual length. */
const isUsual = (l: Lesson, rules: Rules) => l.start === null || (rules.starts.includes(l.start) && lessonLength(l, rules.lessonMinutes) === rules.lessonMinutes);
/** The time list: his usual lessons, this one's own time when it is another, and a way to type one. */
function timeOptions(l: Lesson, rules: Rules): { value: string; label: string }[] {
  return [
    { value: "", label: "Time not set" },
    ...rules.starts.map((t) => ({ value: t, label: timeRange(t, rules.lessonMinutes) })),
    ...(isUsual(l, rules) ? [] : [{ value: OWN, label: timeRange(l.start!, lessonLength(l, rules.lessonMinutes)) }]),
    { value: ANOTHER, label: "Another time" },
  ];
}

/** A from and a to, for a lesson at a time that is not one of his usual ones. */
function AnotherTime({ lesson: l, rules, change, onDone }: { lesson: Lesson; rules: Rules; change: (c: Parameters<typeof updateLesson>[2]) => Promise<boolean>; onDone: () => void }) {
  const [from, setFrom] = useState(l.start ?? "");
  const [to, setTo] = useState(l.start === null ? "" : (endTime(l.start, lessonLength(l, rules.lessonMinutes)) ?? ""));
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="mp at"
      aria-label="Another time"
      onSubmit={async (e) => {
        e.preventDefault();
        if (from === "" || to === "") return setError("Fill in both times.");
        let minutes: number;
        try {
          minutes = minutesTo(from, to);
        } catch (cause) {
          return setError((cause as Error).message);
        }
        if (await change({ start: from, minutes })) onDone();
      }}
    >
      <input type="time" aria-label="From" className="inp fld" value={from} onChange={(e) => setFrom(e.target.value)} />
      <span className="quiet">to</span>
      <input type="time" aria-label="To" className="inp fld" value={to} onChange={(e) => setTo(e.target.value)} />
      <div className="atb">
        <button type="submit" className="b">
          Save
        </button>
        <button type="button" className="b ghost" onClick={onDone}>
          Cancel
        </button>
      </div>
      {error === null ? null : (
        <span role="alert" className="perr">
          {error}
        </span>
      )}
    </form>
  );
}

export type Save = (op: (p: Part) => Part) => Promise<boolean>;

/** "Wed 6 Jan"; a date the file holds in some other shape shows as written. */
export const dateText = (l: Pick<Lesson, "date">) => {
  if (l.date === null) return "date not set";
  return /^\d{4}-\d{2}-\d{2}$/.test(l.date) && !Number.isNaN(Date.parse(l.date)) ? dayText(l.date) : l.date;
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function PriceBox({ label, value, list, currency, onCommit }: { label: string; value: number; list: number; currency: string; onCommit: (v: number | null) => Promise<boolean> }) {
  const symbol = currencySymbol(currency);
  const [text, setText] = useState(String(value));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setText(String(value)), [value]);
  const commit = async () => {
    let v: number | null;
    try {
      v = parsePrice(text, list);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setText(String(value));
      return;
    }
    setError(null);
    if ((v ?? list) === value) {
      setText(String(value));
      return;
    }
    if (!(await onCommit(v))) setText(String(value));
  };
  return (
    <span className="pbox">
      <label className={cn("pin", value !== list && "own")}>
        {symbol === null ? null : <span aria-hidden>{symbol}</span>}
        <input
          type="text"
          inputMode="decimal"
          aria-label={label}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
        {symbol === null ? <span aria-hidden>{currency}</span> : null}
      </label>
      {error === null ? null : (
        <span role="alert" className="perr">
          {error}
        </span>
      )}
    </span>
  );
}

/** "This lesson" and its amount, a pencil, and under it one box for the whole lesson's price once the pencil is tapped. */
function Price({ money: m, currency, change }: { money: LessonMoney; currency: string; change: (c: Parameters<typeof updateLesson>[2]) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  if (m.people === 0) return <p className="quiet">Add who is on this lesson.</p>;
  return (
    <>
      <div className={cn("price", m.own && "own")}>
        <span className="l">
          This lesson<small>{m.own ? "your own price" : `price list, ${plural(m.people, "person", "people")}`}</small>
        </span>
        <span className="amt">{money(m.price, currency)}</span>
        <button type="button" className="pb" aria-label="Change price" aria-expanded={editing} onClick={() => setEditing((x) => !x)}>
          <I.pen />
        </button>
      </div>
      {editing ? (
        <div className="ped">
          <div className="per">
            <span className="l">
              Price
              <small>
                {plural(m.people, "person", "people")} · <span>{m.tier > 1 ? `${m.tier}+ lessons rate` : "standard rate"}</span>
              </small>
            </span>
            {/* A price equal to the list's is no override: the lesson follows the table again. */}
            <PriceBox label="Price" value={m.price} list={m.listPrice} currency={currency} onCommit={(v) => change({ price: v })} />
          </div>
          <div className="per sum">
            <span className="l">
              <b>This lesson</b>
              <small>
                price list says {money(m.listPrice, currency)}
                {m.own ? (
                  <>
                    {" · "}
                    <button type="button" onClick={() => void change({ price: null })}>
                      reset
                    </button>
                  </>
                ) : null}
              </small>
            </span>
            <b>{money(m.price, currency)}</b>
          </div>
          <button type="button" className="b go" onClick={() => setEditing(false)}>
            Done
          </button>
        </div>
      ) : null}
    </>
  );
}

type CardProps = {
  lesson: Lesson;
  money: LessonMoney;
  row: Booking;
  /** settings.md's rules: the most people on a lesson, the price table. */
  rules: Rules;
  open: boolean;
  /** Under a day heading: the closed card shows the time range in place of the date. */
  inDay?: boolean;
  /** The id of the day heading the card sits under. */
  describedBy?: string;
  onToggle: () => void;
  save: Save;
  addPerson: (text: string, lessonId: string) => Promise<boolean>;
  onAdded: (p: Part) => void;
  /** Drawn under the price, when given (commission). */
  underPrice?: ReactNode;
  /** Drawn under the meeting point, when given (the calendar). */
  underMeet?: ReactNode;
};

function Body({ lesson: l, money: m, row, rules, save, addPerson, onAdded, underPrice, underMeet }: CardProps) {
  const [picking, setPicking] = useState(false);
  const [newPerson, setNewPerson] = useState("");
  const [meet, setMeet] = useState<string | null>(null);
  const [another, setAnother] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const change = (c: Parameters<typeof updateLesson>[2]) => save((p) => updateLesson(p, l.id, c, rules));
  // Date and time save when the box is left, not per keystroke (desktop fires a change per digit).
  const [date, setDate] = useState<string | null>(null);
  const commitWhen = async (typed: string | null, was: string | null, reset: (v: null) => void, c: (v: string | null) => Parameters<typeof updateLesson>[2]) => {
    if (typed !== null && typed !== (was ?? "")) await change(c(typed === "" ? null : typed));
    reset(null);
  };
  const who = new Map(row.guests.map((g) => [g.id, g]));
  const others = row.guests.filter((g) => !l.guests.includes(g.id));
  const full = l.guests.length >= rules.maxPeople;

  return (
    <div role="group" aria-label={`Lesson ${dateText(l)}`} className="lcb">
      <p className="lab">Status and sport</p>
      <div className="two">
        <label className="sel">
          <span aria-hidden className="sd" data-st={l.status} />
          <select aria-label="Status" value={l.status} onChange={(e) => void change({ status: e.target.value as LessonStatus })}>
            {LESSON_STATUSES.map((s) => (
              <option key={s} value={s}>
                {LESSON_STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
        <select aria-label="Sport" className="w" value={l.sport} onChange={(e) => void change({ sport: e.target.value as Sport })}>
          {SPORTS.map((s) => (
            <option key={s} value={s}>
              {SPORT_LABEL[s]}
            </option>
          ))}
        </select>
      </div>
      <div className="two">
        <input
          type="date"
          aria-label="Date"
          className="inp fld"
          value={date ?? l.date ?? ""}
          onChange={(e) => setDate(e.target.value)}
          onBlur={() => void commitWhen(date, l.date, setDate, (v) => ({ date: v }))}
        />
        <select aria-label="Start time" className="w" value={another ? ANOTHER : isUsual(l, rules) ? (l.start ?? "") : OWN} onChange={(e) => {
            const picked = e.target.value;
            setAnother(picked === ANOTHER);
            if (picked !== ANOTHER && picked !== OWN) void change({ start: picked === "" ? null : picked, minutes: null });
          }}>
          {timeOptions(l, rules).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      {another ? <AnotherTime lesson={l} rules={rules} change={change} onDone={() => setAnother(false)} /> : null}

      {row.headsUp[l.id]
        ?.filter((line) => line.kind !== "unchecked")
        .map((line, i) => (
          <p key={i} className="quiet calwhy">
            {headsUpText(line)}
          </p>
        ))}

      <div className="lab">
        <span>Who's on this lesson</span>
        {full ? (
          <small>{rules.maxPeople} max</small>
        ) : (
          <button type="button" className="plus" onClick={() => setPicking((x) => !x)}>
            {picking ? "Done" : "+ Add"}
          </button>
        )}
      </div>
      {l.guests.length === 0 ? <p className="quiet">No one yet.</p> : null}
      {l.guests.map((id) => {
        const g = who.get(id);
        if (g === undefined) return null;
        return (
          <div key={id} className="lcp">
            <span aria-hidden className="av">
              {initials(g.name)}
            </span>
            <span className="pn">
              {g.name}
              <small>{g.level === null ? "Level not set" : LEVEL_LABEL[g.level]}</small>
            </span>
            <button type="button" className="xb" aria-label={`Take ${g.name} off this lesson`} onClick={() => void save((p) => setOnLesson(p, l.id, id, false, rules))}>
              <I.x />
            </button>
          </div>
        );
      })}
      {picking && !full ? (
        <div className="lpick">
          {others.map((g) => (
            <button key={g.id} type="button" className="lpo" aria-label={`Put ${g.name} on this lesson`} onClick={() => void save((p) => setOnLesson(p, l.id, g.id, true, rules))}>
              <span aria-hidden className="av">
                {initials(g.name)}
              </span>
              <span className="pn">{g.name}</span>
              <I.plus />
            </button>
          ))}
          <form
            className="pform"
            onSubmit={async (e) => {
              e.preventDefault();
              if (newPerson.trim() === "") return;
              if (await addPerson(newPerson, l.id)) setNewPerson("");
            }}
          >
            <input value={newPerson} onChange={(e) => setNewPerson(e.target.value)} placeholder="New: name or number" aria-label="New: name or number" className="inp fld" />
            <button type="submit" className="b">
              Add
            </button>
          </form>
        </div>
      ) : null}

      <p className="lab">Price</p>
      <Price money={m} currency={rules.currency} change={change} />
      {underPrice}

      <p className="lab">Meeting point</p>
      {meet === null ? (
        <div className="mp">
          <span className={l.meeting_point === undefined ? "quiet" : undefined}>{l.meeting_point ?? "Not set"}</span>
          <button type="button" className="pb" aria-label="Change meeting point" onClick={() => setMeet(l.meeting_point ?? "")}>
            <I.pen />
          </button>
        </div>
      ) : (
        <form
          className="mp"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await change({ meeting_point: meet })) setMeet(null);
          }}
        >
          <input value={meet} onChange={(e) => setMeet(e.target.value)} aria-label="Meeting point" maxLength={200} className="inp fld" />
          <button type="submit" className="b">
            Save
          </button>
          <button type="button" className="b ghost" onClick={() => setMeet(null)}>
            Cancel
          </button>
        </form>
      )}
      {underMeet}

      <div className="lcf">
        <button
          type="button"
          className="plus"
          onClick={async () => {
            const made: { part?: Part } = {};
            const ok = await save((p) => (made.part = addLessonSameDay(p, l.id, rules)));
            if (ok && made.part !== undefined) onAdded(made.part);
          }}
        >
          + Another lesson this day
        </button>
        <button
          type="button"
          className="del"
          onClick={() => {
            if (!confirmDelete) setConfirmDelete(true);
            else void save((p) => deleteLesson(p, l.id));
          }}
        >
          {confirmDelete ? "Tap again to delete this lesson" : "Delete lesson"}
        </button>
      </div>
    </div>
  );
}

export function LessonCard(props: CardProps) {
  const { lesson: l, open, onToggle, inDay, describedBy, rules } = props;
  const cancelled = l.status === "cancelled";
  const people = l.guests.length;
  return (
    <div id={`lesson-${l.id}`} className={cn("lc", open && "open", inDay && "inday")}>
      <button type="button" className="lch" aria-expanded={open} aria-describedby={describedBy} onClick={onToggle}>
        <span aria-hidden className="sd" data-st={l.status} />
        {inDay ? null : <b className={cancelled ? "struck" : undefined}>{dateText(l)}</b>}
        <span className={cn("tm", cancelled && "struck")}>{l.start === null ? "time not set" : inDay ? timeRange(l.start, lessonLength(l, rules.lessonMinutes)) : l.start}</span>
        <span role="img" aria-label={plural(people, "person", "people")} className="pp">
          {l.guests.map((g) => (
            <I.pers key={g} />
          ))}
        </span>
        <span className="chip">{l.sport === "ski" ? "SKI" : "SNB"}</span>
        <span className="vh">{LESSON_STATUS_LABEL[l.status]}</span>
      </button>
      {open ? <Body {...props} /> : null}
    </div>
  );
}
