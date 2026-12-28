// The Overview's Commission tab: what is owed to you and what you owe, a card
// per instructor (open ones, then those with no lessons), the settled ones folded away, and the
// percents. The math is src/commission.ts. Styled by ui/style.ts (.comm).
import { useEffect, useRef, useState } from "react";
import type { Rpc } from "../app";
import type { Booking } from "../server";
import { PERCENT_ERROR, isPercent } from "../src/booking";
import { dayText } from "../src/calendar";
import { cutMoney, ledger, type CutItem, type Ledger } from "../src/commission";
import type { InstructorBook } from "../src/instructors";
import { money } from "../src/view";
import { I } from "./icons";

/** One save at a time: runs the call, refetches when it worked, reports when it did not. */
function useSave(report: (cause: unknown) => void, refetch: () => void) {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const save = async (work: () => Promise<unknown>): Promise<boolean> => {
    if (busy.current) return false;
    busy.current = true;
    setPending(true);
    try {
      await work();
      refetch();
      return true;
    } catch (cause) {
      report(cause);
      return false;
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  return { save, pending };
}

/** A percent with a pencil that opens a box for a new one. */
function Percent({
  text,
  label,
  field,
  value,
  onSave,
  onClear,
  pending,
}: {
  /** What shows beside the pencil. */
  text: string;
  /** The pencil's name. */
  label: string;
  /** The box's name. */
  field: string;
  value: number;
  onSave: (percent: number) => Promise<boolean>;
  /** "Use the usual": only when there is an own percent to clear. */
  onClear?: () => Promise<boolean>;
  pending: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const close = (ok: boolean) => ok && setDraft(null);
  return (
    <>
      <span className="usual">
        {text}
        <button
          type="button"
          className="pb"
          aria-label={label}
          aria-expanded={draft !== null}
          onClick={() => {
            setError(null);
            setDraft(draft === null ? String(value) : null);
          }}
        >
          <I.pen />
        </button>
      </span>
      {draft === null ? null : (
        <form
          className="nif"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const n = draft.trim() === "" ? Number.NaN : Number(draft);
            if (!isPercent(n)) return setError(PERCENT_ERROR);
            void onSave(n).then(close);
          }}
        >
          <label className="pin pct">
            <input
              type="number"
              inputMode="decimal"
              min={0}
              max={100}
              aria-label={field}
              value={draft}
              onChange={(e) => {
                setError(null);
                setDraft(e.target.value);
              }}
            />
            <span aria-hidden>%</span>
          </label>
          <button type="submit" className="b" disabled={pending}>
            Save
          </button>
          {onClear === undefined ? null : (
            <button type="button" className="b ghost" disabled={pending} onClick={() => void onClear().then(close)}>
              Use the usual
            </button>
          )}
          {error === null ? null : (
            <p role="alert" className="cerr">
              {error}
            </p>
          )}
        </form>
      )}
    </>
  );
}

function Items({ title, total, items, way, currency, onOpen }: { title: string; total: string; items: CutItem[]; way: "owed" | "owe"; currency: string; onOpen: (bookingId: string) => void }) {
  if (items.length === 0) return null;
  return (
    <>
      <div className="ilab">{title}</div>
      {items.map((i) => (
        <button key={`${i.bookingId}-${i.lessonId}`} type="button" className="kv" onClick={() => onOpen(i.bookingId)}>
          <span>{`${i.client} · ${i.date === null ? "no date" : dayText(i.date)}`}</span>
          {money(i.price, currency)}
        </button>
      ))}
      <div className="kv">
        <span>{total}</span>
        <b className={way}>{cutMoney(items.reduce((sum, i) => sum + i.cut, 0), currency)}</b>
      </div>
    </>
  );
}

/** The percent stored on all these lessons, else "cut": a lesson keeps its own when the instructor's changes. */
function cutWord(items: CutItem[]): string {
  return items.every((i) => i.percent === items[0]?.percent) ? `${items[0]?.percent}%` : "cut";
}

/** One instructor. An open card shows what is unsettled and can settle it; a settled one shows it all; one with no lessons says so. */
function Card({
  row,
  usual,
  rpc,
  save,
  pending,
  skipped,
  onSkipped,
  onOpen,
  currency,
  focus = false,
}: {
  row: Ledger;
  usual: number;
  rpc: Rpc;
  save: (work: () => Promise<unknown>) => Promise<boolean>;
  pending: boolean;
  /** How many lessons the last settle here could not mark. */
  skipped: number;
  onSkipped: (count: number) => void;
  onOpen: (bookingId: string) => void;
  /** settings.md's currency. */
  currency: string;
  /** Opened from the list's Instructors section: marked and scrolled into view. */
  focus?: boolean;
}) {
  const at = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focus) at.current?.scrollIntoView?.({ block: "start" });
  }, [focus]);
  const { instructor, balance, open } = row;
  const shown = (items: CutItem[]) => (open ? items.filter((i) => i.settled === null) : items);
  const sent = shown(row.sent);
  const received = shown(row.received);
  const percent = instructor.percent ?? usual;
  const set = (value: number | null) => save(() => rpc.call("instructor_set", { id: instructor.id, percent: value }));
  // The server does not throw for a booking it can't write: it counts it as skipped.
  const settle = () =>
    save(async () => {
      onSkipped(0);
      const out = await rpc.call("commission_settle", { instructor: instructor.id, items: [...sent, ...received].map((i) => ({ id: i.bookingId, lesson: i.lessonId })) });
      onSkipped(out.skipped);
    });
  const button = sent.length > 0 && received.length > 0 ? "Mark settled" : sent.length > 0 ? `Mark ${cutMoney(balance, currency)} received` : `Mark ${cutMoney(balance, currency)} paid`;
  return (
    <section ref={at} className="card" aria-label={instructor.name} aria-current={focus ? true : undefined}>
      <div className="ihead">
        <b>{instructor.name}</b>
        {instructor.sample ? <span className="chip q">Sample</span> : null}
        <Percent
          text={`${percent}%`}
          label={`Change ${instructor.name}'s cut`}
          field={`${instructor.name}'s percent`}
          value={percent}
          onSave={set}
          onClear={instructor.percent === null ? undefined : () => set(null)}
          pending={pending}
        />
        {!open ? null : <span className={balance > 0 ? "bal owed" : balance < 0 ? "bal owe" : "bal"}>{balance > 0 ? `owes you ${cutMoney(balance, currency)}` : balance < 0 ? `you owe ${cutMoney(balance, currency)}` : "even"}</span>}
      </div>
      {row.sent.length + row.received.length > 0 ? null : <p className="quiet">No lessons yet</p>}
      <Items title="You sent" total={`Your ${cutWord(sent)}`} items={sent} way="owed" currency={currency} onOpen={onOpen} />
      <Items title="Sent you" total={`${instructor.name}'s ${cutWord(received)}`} items={received} way="owe" currency={currency} onOpen={onOpen} />
      {!open ? null : (
        <div className="acts">
          <button type="button" className="b" disabled={pending} onClick={() => void settle()}>
            {button}
          </button>
        </div>
      )}
      {skipped > 0 ? (
        <p role="alert" className="cerr">
          {skipped === 1 ? "1 lesson couldn't be marked. Open its booking to see why." : `${skipped} lessons couldn't be marked. Open their bookings to see why.`}
        </p>
      ) : null}
    </section>
  );
}

/** A summary box: the sum of the balances on one side, who, and how many lessons. Left out at nothing. */
function Sum({ title, way, rows, currency }: { title: string; way: "owed" | "owe"; rows: Ledger[]; currency: string }) {
  if (rows.length === 0) return null;
  const lessons = rows.reduce((n, r) => n + (way === "owed" ? r.sent : r.received).filter((i) => i.settled === null).length, 0);
  return (
    <div className="card">
      <h4>{title}</h4>
      <span className={`big ${way}`}>{cutMoney(rows.reduce((sum, r) => sum + r.balance, 0), currency)}</span>
      <div className="hint">{`${rows.map((r) => r.instructor.name).join(", ")}, ${lessons} ${lessons === 1 ? "lesson" : "lessons"}`}</div>
    </div>
  );
}

export function CommissionView({
  rows,
  currency,
  book,
  rpc,
  report,
  refetch,
  onOpen,
  focus = null,
}: {
  rows: Booking[];
  /** settings.md's currency. */
  currency: string;
  book: InstructorBook;
  rpc: Rpc;
  report: (cause: unknown) => void;
  refetch: () => void;
  onOpen: (bookingId: string) => void;
  /** The instructor opened from the list's Instructors section, or null. */
  focus?: string | null;
}) {
  const { save, pending } = useSave(report, refetch);
  const [newName, setNewName] = useState<string | null>(null);
  const [newRate, setNewRate] = useState("");
  const [newError, setNewError] = useState<string | null>(null);
  // Kept here, not in the page's error line: the read after a save clears that one.
  const [skipped, setSkipped] = useState<{ id: string; count: number } | null>(null);
  const all = ledger(rows, book);
  const open = all.filter((r) => r.open);
  const idle = all.filter((r) => r.sent.length + r.received.length === 0);
  const settled = all.filter((r) => !r.open && !idle.includes(r));
  const card = (r: Ledger) => <Card key={r.instructor.id} row={r} usual={book.default_percent} rpc={rpc} save={save} pending={pending} skipped={skipped?.id === r.instructor.id ? skipped.count : 0} onSkipped={(count) => setSkipped({ id: r.instructor.id, count })} onOpen={onOpen} currency={currency} focus={focus === r.instructor.id} />;
  const add = async () => {
    const name = (newName ?? "").trim();
    const percent = newRate.trim() === "" ? Number.NaN : Number(newRate);
    if (!isPercent(percent)) return setNewError(PERCENT_ERROR);
    if (name !== "" && (await save(() => rpc.call("instructor_add", { name, percent })))) setNewName(null);
  };
  return (
    <div className="comm">
      <div className="top">
        <Percent
          text={`Usual cut ${book.default_percent}%`}
          label="Change the usual cut"
          field="Usual cut percent"
          value={book.default_percent}
          onSave={(percent) => save(() => rpc.call("default_percent_set", { percent }))}
          pending={pending}
        />
      </div>
      {all.length === 0 ? <p className="quiet">No lessons handed over yet. Pick who teaches on a lesson's card.</p> : null}
      <div className="csum">
        <Sum title="Owed to you" way="owed" rows={all.filter((r) => r.balance > 0)} currency={currency} />
        <Sum title="You owe" way="owe" rows={all.filter((r) => r.balance < 0)} currency={currency} />
      </div>
      {open.map(card)}
      {idle.map(card)}
      {all.length === 0 ? null : (
        <details className="settled">
          <summary>{`Settled ${settled.length}`}</summary>
          {settled.map(card)}
        </details>
      )}
      {newName === null ? (
        <button
          type="button"
          className="b plus"
          onClick={() => {
            setNewName("");
            setNewRate(String(book.default_percent));
            setNewError(null);
          }}
        >
          + Add an instructor
        </button>
      ) : (
        <form
          className="nif"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <input value={newName} onChange={(e) => setNewName(e.target.value)} aria-label="New instructor's name" placeholder="Their name" className="inp dark" />
          <label className="pin pct">
            <input
              type="number"
              inputMode="decimal"
              min={0}
              max={100}
              aria-label="New instructor's percent"
              value={newRate}
              onChange={(e) => {
                setNewError(null);
                setNewRate(e.target.value);
              }}
            />
            <span aria-hidden>%</span>
          </label>
          <button type="submit" className="b" disabled={pending}>
            Add
          </button>
          <button type="button" className="b ghost" onClick={() => setNewName(null)}>
            Cancel
          </button>
          {newError === null ? null : (
            <p role="alert" className="cerr">
              {newError}
            </p>
          )}
        </form>
      )}
    </div>
  );
}
