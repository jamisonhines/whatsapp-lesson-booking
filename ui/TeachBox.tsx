// Who teaches one lesson, under its Price: you (your own client), an
// instructor you handed it to (they collect and owe you a cut), or
// you teach a client someone sent you (you owe them a cut). Mark
// received / Mark paid / Undo set the day it was settled. The pencil opens the
// three choices, an instructor list (with "+ New instructor…" asked right
// there) and the percent; Done saves, by default for the booking's other
// lessons too. Styled by ui/style.ts (.cl, .ced).
import { useContext, useId, useRef, useState } from "react";
import type { Booking } from "../server";
import { PERCENT_ERROR, isPercent, type Handoff, type Lesson } from "../src/booking";
import { dayMonth } from "../src/board";
import { lessonCut, signedCut } from "../src/commission";
import { instructorName, percentFor, type InstructorBook } from "../src/instructors";
import { sameHandler, setHandoff, type Part } from "../src/lessons";
import type { ShareState } from "../src/share-rpc";
import { lookAt } from "../src/their-times";
import { I } from "./icons";
import type { Save } from "./LessonCard";
import { LessonRequests, RequestsContext, useTap } from "./Requests";
import { lessonLength } from "../src/format";
import { cn } from "@/lib/utils";

/** Adds an instructor by name; their id and the new book, or null when it was refused (the page says why). */
export type AddInstructor = (name: string) => Promise<{ id: string; book: InstructorBook } | null>;

type Way = "own" | Handoff["way"];
const NEW = "+new";

const CHOICES: { way: Way; title: string; note: string }[] = [
  { way: "own", title: "I teach it, my own client", note: "No commission." },
  { way: "out", title: "I hand it to another instructor", note: "They teach and owe you a cut." },
  { way: "in", title: "Someone sent me this client", note: "You teach and owe them a cut." },
];

/** The book, plus anyone added here that the list read has not brought yet. */
function withAdded(book: InstructorBook, added: InstructorBook | null): InstructorBook {
  if (added === null) return book;
  const extra = added.instructors.filter((a) => !book.instructors.some((i) => i.id === a.id));
  return { ...book, instructors: [...book.instructors, ...extra] };
}

/** ", looks open" when they look open for all these lessons, ", taken" when they are taken for any, else nothing. Their times are read for his usual length, so a lesson with another one says nothing. */
function lookWords(share: ShareState | null, instructor: string, lessons: Lesson[], usual: number): string {
  const looks = lessons.map((s) => (lessonLength(s, usual) === usual ? lookAt(share?.theirs[instructor], s.date, s.start, share?.starts) : null));
  if (looks.includes("taken")) return ", taken";
  return looks.every((look) => look === "open") ? ", looks open" : "";
}

function Editor({
  row,
  lesson: l,
  book,
  share,
  save,
  onAddInstructor,
  onClose,
  usual,
}: {
  row: Booking;
  lesson: Lesson;
  book: InstructorBook;
  share: ShareState | null;
  save: Save;
  onAddInstructor: AddInstructor;
  onClose: () => void;
  usual: number;
}) {
  const h = l.handoff;
  const ids = useId();
  const [way, setWay] = useState<Way>(h?.way ?? "own");
  const [who, setWho] = useState(h?.instructor ?? "");
  const [pct, setPct] = useState(h === undefined ? "" : String(h.percent));
  const [all, setAll] = useState(true);
  const [newName, setNewName] = useState<string | null>(null);
  const [added, setAdded] = useState<InstructorBook | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One Done or Add at a time: a double tap must not save twice or add the instructor twice.
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const once = async (work: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await work();
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  const known = withAdded(book, added);
  // The checkbox only when another lesson is open to change (setHandoff skips cancelled and settled ones).
  const open = row.slots.filter((s) => s.id !== l.id && s.status !== "cancelled" && s.handoff?.settled === undefined);
  const others = open.length > 0;
  const kept = open.some((s) => !sameHandler(s.handoff, h));
  // The lessons Done would hand over: one that stays with someone else says nothing about who is free.
  const going = all ? [l, ...open.filter((s) => sameHandler(s.handoff, h))] : [l];

  const pickWho = (id: string) => {
    setError(null);
    if (id === NEW) {
      setNewName("");
      return;
    }
    setNewName(null);
    setWho(id);
    if (id !== "") setPct(String(percentFor(known, id)));
  };

  const addNew = () =>
    once(async () => {
      const name = (newName ?? "").trim();
      if (name === "") return;
      const out = await onAddInstructor(name);
      if (out === null) return;
      setAdded(out.book);
      setNewName(null);
      setWho(out.id);
      setPct(String(percentFor(out.book, out.id)));
    });

  const here = useContext(RequestsContext);
  const asking = useTap(here);
  // Only his own lesson, and only what is still to come.
  const canAsk = here !== null && way === "out" && h === undefined && !row.sample && ["requested", "offered", "booked"].includes(l.status);
  const askFirst = async () => {
    if (who === "") return setError("Pick an instructor");
    const percent = pct.trim() === "" ? Number.NaN : Number(pct);
    if (!isPercent(percent)) return setError(PERCENT_ERROR);
    setError(null);
    const lessons = going.filter((s) => ["requested", "offered", "booked"].includes(s.status)).map((s) => s.id);
    if (await asking.tap("request_ask", { id: row.id, lessons, instructor: who, percent })) here?.openChat(who);
  };

  const done = async () => {
    let next: Handoff | null = null;
    if (way !== "own") {
      if (who === "") return setError("Pick an instructor");
      const n = pct.trim() === "" ? Number.NaN : Number(pct);
      if (!isPercent(n)) return setError(PERCENT_ERROR);
      next = { way, instructor: who, percent: n };
      // The same handoff keeps the day it was settled.
      if (h?.settled !== undefined && h.way === way && h.instructor === who && h.percent === n) next.settled = h.settled;
    }
    setError(null);
    const change = (p: Part) => setHandoff(p, l.id, next, others && all ? "matching" : false);
    // Nothing would change on any of the booking's lessons: nothing to save.
    const handoffs = (slots: Lesson[]) => JSON.stringify(slots.map((s) => s.handoff ?? null));
    if (handoffs(change(row).slots) === handoffs(row.slots)) return onClose();
    await once(async () => {
      if (await save(change)) onClose();
    });
  };

  const listed = known.instructors.some((i) => i.id === who);
  return (
    <div className="ced">
      {CHOICES.map((c) => (
        <div key={c.way} className={cn("opt", way === c.way && "on")}>
          <label>
            <input
              type="radio"
              name={`${ids}-way`}
              checked={way === c.way}
              onChange={() => {
                setError(null);
                setWay(c.way);
              }}
            />
            <span>
              <b>{c.title}</b> <small>{c.note}</small>
            </span>
          </label>
          {way === c.way && c.way !== "own" ? (
            <>
              <div className="pk">
                <select aria-label="Instructor" value={newName === null ? who : NEW} onChange={(e) => pickWho(e.target.value)}>
                  <option value="">Pick an instructor</option>
                  {known.instructors.map((i) => (
                    <option key={i.id} value={i.id}>
                      {c.way === "out" ? `${i.name}${lookWords(share, i.id, going, usual)}` : i.name}
                    </option>
                  ))}
                  {who !== "" && !listed ? <option value={who}>{instructorName(known, who)}</option> : null}
                  <option value={NEW}>+ New instructor…</option>
                </select>
                <label className="pin pct">
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    max={100}
                    aria-label="Commission percent"
                    value={pct}
                    onChange={(e) => {
                      setError(null);
                      setPct(e.target.value);
                    }}
                  />
                  <span aria-hidden>%</span>
                </label>
              </div>
              {newName === null ? null : (
                <form
                  className="nif"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void addNew();
                  }}
                >
                  <input value={newName} onChange={(e) => setNewName(e.target.value)} aria-label="New instructor's name" placeholder="Their name" className="inp fld" />
                  <button type="submit" className="b" disabled={pending}>
                    Add
                  </button>
                  <button type="button" className="b ghost" onClick={() => setNewName(null)}>
                    Cancel
                  </button>
                </form>
              )}
            </>
          ) : null}
        </div>
      ))}
      {others ? (
        <label className="chk">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          <span>Same for this booking's other lessons</span>
        </label>
      ) : null}
      {kept ? <p className="hint">Lessons with someone else stay as they are.</p> : null}
      {error === null && asking.error === null ? null : (
        <p role="alert" className="cerr">
          {error ?? asking.error}
        </p>
      )}
      <div className="rqb">
        <button type="button" className="b go" disabled={pending || asking.pending} onClick={() => void done()}>
          Done
        </button>
        {canAsk ? (
          <button type="button" className="b" disabled={pending || asking.pending} onClick={() => void askFirst()}>
            Ask first
          </button>
        ) : null}
      </div>
      {canAsk ? <p className="hint">Done hands it over now. Ask first writes a message asking if they are free; you read it and tap Send.</p> : null}
    </div>
  );
}

export function TeachBox({
  row,
  lesson: l,
  book,
  share = null,
  save,
  onAddInstructor,
  today,
  currency,
  usual,
}: {
  row: Booking;
  lesson: Lesson;
  book: InstructorBook;
  /** When the instructors look open (share_state). */
  share?: ShareState | null;
  save: Save;
  onAddInstructor: AddInstructor;
  /** yyyy-mm-dd: the day Mark received / Mark paid records. */
  today: string;
  /** settings.md's currency. */
  currency: string;
  /** settings.md's lesson length. */
  usual: number;
}) {
  const [editing, setEditing] = useState(false);
  const h = l.handoff;
  // Null when there is no handoff, or the lesson is cancelled.
  const cut = lessonCut(row, l.id);
  const name = h === undefined ? "" : instructorName(book, h.instructor);
  /** Sets or clears the settled day on the lesson as saved (not as drawn), keeping its way, instructor and percent. */
  const settle = (settled: string | null) =>
    void save((p: Part) => {
      const saved = p.slots.find((s) => s.id === l.id)?.handoff;
      if (saved === undefined) throw new Error("This lesson is no longer handed over");
      const { settled: _, ...open } = saved;
      return setHandoff(p, l.id, settled === null ? open : { ...open, settled });
    });

  let title = "You teach, your own client";
  let note = "No commission";
  if (h !== undefined) {
    title = h.way === "out" ? `${name} teaches` : `Sent by ${name}`;
    note = cut === null ? "Cancelled: no commission" : h.way === "out" ? `Owes you ${h.percent}%` : `You owe ${name} ${h.percent}%`;
  }

  return (
    <>
      <div className={cn("cl", h === undefined ? "none" : h.way === "out" ? "to" : "from")}>
        <div className="t">
          <span className="l">
            {title} <small>{note}</small>
          </span>
          {h === undefined || cut === null ? null : <b className={cn("a", h.way === "out" ? "owed" : "owe")}>{signedCut(h.way, cut.cut, currency)}</b>}
          <button type="button" className="pb" aria-label="Change who teaches" aria-expanded={editing} onClick={() => setEditing((x) => !x)}>
            <I.pen />
          </button>
        </div>
        {h === undefined || cut === null ? null : (
          <div className="ln">
            {h.settled === undefined ? (
              <>
                <span>{h.way === "out" ? "Not received yet" : "Not paid yet"}</span>{" "}
                <button type="button" className="b" onClick={() => settle(today)}>
                  {h.way === "out" ? "Mark received" : "Mark paid"}
                </button>
              </>
            ) : (
              <>
                <span>{`${h.way === "out" ? "Received" : "Paid"} ${dayMonth(h.settled)}`}</span>{" "}
                <button type="button" className="b" onClick={() => settle(null)}>
                  Undo
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <LessonRequests booking={row.id} lesson={l.id} />
      {editing ? <Editor usual={usual} row={row} lesson={l} book={book} share={share} save={save} onAddInstructor={onAddInstructor} onClose={() => setEditing(false)} /> : null}
    </>
  );
}
