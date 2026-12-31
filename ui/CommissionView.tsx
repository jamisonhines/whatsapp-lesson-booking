// The Overview's Commission tab: what is owed to you and what you owe, a card
// per instructor (open ones, then those with no lessons), the settled ones folded away, and the
// usual cut. And the Commission tab of one instructor, where their cut, number and Delete are. The math is src/commission.ts. Styled by ui/style.ts (.comm).
import { useEffect, useRef, useState } from "react";
import type { Rpc } from "../app";
import type { Booking } from "../server";
import { PERCENT_ERROR, isPercent } from "../src/booking";
import { dayText } from "../src/calendar";
import { cutMoney, ledger, openCuts, type CutItem, type Ledger } from "../src/commission";
import { numberError, type Instructor, type InstructorBook } from "../src/instructors";
import { money } from "../src/view";
import type { ShareState } from "../src/share-rpc";
import { waLink } from "../src/wa-link";
import { DeleteInstructor } from "./DeleteInstructor";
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

/** An instructor's number, Open in WhatsApp, and a box to change it; saved empty, it is removed. */
function Phone({ name, value, onSave, pending }: { name: string; value: string | null; onSave: (whatsapp: string | null) => Promise<boolean>; pending: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const link = waLink(value);
  return (
    <>
      <div className="num">
        {value === null ? null : <span>{value}</span>}
        {link === null ? null : (
          <a href={link} target="_blank" rel="noopener noreferrer">
            Open in WhatsApp ↗
          </a>
        )}
        <button
          type="button"
          className="b ghost"
          aria-expanded={draft !== null}
          onClick={() => {
            setError(null);
            setDraft(draft === null ? (value ?? "") : null);
          }}
        >
          {value === null ? "Add number" : "Change number"}
        </button>
      </div>
      {draft === null ? null : (
        <form
          className="nif"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const typed = draft.trim();
            const refused = typed === "" ? null : numberError(typed);
            if (refused !== null) return setError(refused);
            void onSave(typed === "" ? null : typed).then((ok) => ok && setDraft(null));
          }}
        >
          <input
            type="tel"
            maxLength={40}
            aria-label={`${name}'s WhatsApp number`}
            placeholder="+44 ..."
            className="inp dark"
            value={draft}
            onChange={(e) => {
              setError(null);
              setDraft(e.target.value);
            }}
          />
          <button type="submit" className="b" disabled={pending}>
            Save
          </button>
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

/** What stands between you, on the right of the head; nothing once all is settled. */
function Balance({ row: { balance, open }, currency }: { row: Ledger; currency: string }) {
  if (!open) return null;
  return <span className={balance > 0 ? "bal owed" : balance < 0 ? "bal owe" : "bal"}>{balance > 0 ? `owes you ${cutMoney(balance, currency)}` : balance < 0 ? `you owe ${cutMoney(balance, currency)}` : "even"}</span>;
}

type Saving = {
  rpc: Rpc;
  save: (work: () => Promise<unknown>) => Promise<boolean>;
  pending: boolean;
};
type CutsProps = Saving & {
  row: Ledger;
  /** How many lessons the last settle here could not mark. */
  skipped: number;
  onSkipped: (count: number) => void;
  onOpen: (bookingId: string) => void;
  /** settings.md's currency. */
  currency: string;
};

/** The lessons of one instructor and their cuts. While something is open, only that, with the button that settles it; else all of them. */
function Cuts({ row, rpc, save, pending, skipped, onSkipped, onOpen, currency }: CutsProps) {
  const { instructor, balance, open } = row;
  const shown = (items: CutItem[]) => (open ? items.filter((i) => i.settled === null) : items);
  const sent = shown(row.sent);
  const received = shown(row.received);
  // The server does not throw for a booking it can't write: it counts it as skipped.
  const settle = () =>
    save(async () => {
      onSkipped(0);
      const out = await rpc.call("commission_settle", { instructor: instructor.id, items: [...sent, ...received].map((i) => ({ id: i.bookingId, lesson: i.lessonId })) });
      onSkipped(out.skipped);
    });
  const button = sent.length > 0 && received.length > 0 ? "Mark settled" : sent.length > 0 ? `Mark ${cutMoney(balance, currency)} received` : `Mark ${cutMoney(balance, currency)} paid`;
  return (
    <>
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
    </>
  );
}

/** One instructor on the Overview: what is unsettled; a settled one shows it all; one with no lessons says so. Their name opens their own Commission tab. */
function Card({ usual, focus, onInstructor, ...cuts }: CutsProps & {
  usual: number;
  /** Picked out by the address ("commission/<id>"): marked and scrolled into view. */
  focus: boolean;
  /** Undefined for one who was deleted, or never in the file: only their lessons are left. */
  onInstructor?: () => void;
}) {
  const at = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focus) at.current?.scrollIntoView?.({ block: "start" });
  }, [focus]);
  const { instructor } = cuts.row;
  return (
    <section ref={at} className="card" aria-label={instructor.name} aria-current={focus ? true : undefined}>
      <div className="ihead">
        {onInstructor === undefined ? (
          <b>{instructor.name}</b>
        ) : (
          <button type="button" className="who" onClick={onInstructor}>
            {instructor.name}
            <span aria-hidden> ›</span>
          </button>
        )}
        {instructor.sample ? <span className="chip q">Sample</span> : null}
        {onInstructor === undefined ? null : <span className="usual">{`${instructor.percent ?? usual}%`}</span>}
        <Balance row={cuts.row} currency={cuts.currency} />
      </div>
      <Cuts {...cuts} />
    </section>
  );
}

/** The Commission tab of one instructor: their cut and what is owed, then their number and Delete. */
export function InstructorCommission({ instructor, rows, book, share, currency, rpc, report, refetch, onOpen, onDeleted }: {
  instructor: Instructor;
  rows: Booking[];
  book: InstructorBook;
  share: ShareState | null;
  currency: string;
  rpc: Rpc;
  report: (cause: unknown) => void;
  refetch: () => Promise<void> | void;
  onOpen: (bookingId: string) => void;
  /** Their card is gone, and with the next read this page too. */
  onDeleted: () => void;
}) {
  const { save, pending } = useSave(report, refetch);
  const [skipped, setSkipped] = useState(0);
  const row = ledger(rows, book).find((r) => r.instructor.id === instructor.id) ?? { instructor, sent: [], received: [], balance: 0, open: false };
  const percent = instructor.percent ?? book.default_percent;
  const set = (change: { percent?: number | null; whatsapp?: string | null }) => save(() => rpc.call("instructor_set", { id: instructor.id, ...change }));
  return (
    <div className="comm">
      <section className="card" aria-label="Their cut">
        <div className="ihead">
          <Percent
            text={`Their cut ${percent}%`}
            label={`Change ${instructor.name}'s cut`}
            field={`${instructor.name}'s percent`}
            value={percent}
            onSave={(value) => set({ percent: value })}
            onClear={instructor.percent === null ? undefined : () => set({ percent: null })}
            pending={pending}
          />
          {row.open ? <Balance row={row} currency={currency} /> : row.sent.length + row.received.length > 0 ? <span className="bal">All settled</span> : null}
        </div>
        <Cuts row={row} rpc={rpc} save={save} pending={pending} skipped={skipped} onSkipped={setSkipped} onOpen={onOpen} currency={currency} />
      </section>
      <section className="card" aria-label="WhatsApp number">
        <h4>WhatsApp number</h4>
        <Phone name={instructor.name} value={instructor.whatsapp} onSave={(whatsapp) => set({ whatsapp })} pending={pending} />
      </section>
      <DeleteInstructor
        instructor={instructor}
        open={openCuts(rows, instructor.id)}
        share={share?.people[instructor.id]}
        report={report}
        onDelete={async () => {
          await rpc.call("instructor_remove", { id: instructor.id });
          onDeleted();
          await refetch();
        }}
      />
    </div>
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
  onInstructor,
  focus = null,
}: {
  rows: Booking[];
  /** settings.md's currency. */
  currency: string;
  book: InstructorBook;
  rpc: Rpc;
  report: (cause: unknown) => void;
  refetch: () => Promise<void> | void;
  onOpen: (bookingId: string) => void;
  /** Opens an instructor's own Commission tab. */
  onInstructor: (instructorId: string) => void;
  /** The one the address picks out, or null. */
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
  const card = (r: Ledger) => {
    const { id } = r.instructor;
    const there = book.instructors.some((i) => i.id === id);
    return <Card key={id} row={r} usual={book.default_percent} rpc={rpc} save={save} pending={pending} skipped={skipped?.id === id ? skipped.count : 0} onSkipped={(count) => setSkipped({ id, count })} onOpen={onOpen} onInstructor={there ? () => onInstructor(id) : undefined} currency={currency} focus={focus === id} />;
  };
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
