// The list's Instructors section, under the bookings: one row per instructor
// (their cut, lessons handed over either way, what is owed), and + Add an
// instructor. A row opens their chat; someone just added opens
// their own Commission tab, where the cut is set. The
// math is src/commission.ts.
import { useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type { Rpc } from "../app";
import type { Booking } from "../server";
import { lessonsText } from "../src/booking";
import { cutMoney, ledger } from "../src/commission";
import { initials } from "../src/format";
import { percentFor, type InstructorBook } from "../src/instructors";
import { PeoplePicker, type Pick as Picked } from "./PeoplePicker";
import { looksLikeNumber } from "../src/whatsapp";

/** The form by hand: only their name. A typed number is not a name, so the box starts empty. */
function HandInstructor({ text, onAdd, onCancel }: { text: string; onAdd: (name: string) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState(looksLikeNumber(text) ? "" : text);
  const [pending, setPending] = useState(false);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const n = name.trim();
    if (n === "" || pending) return;
    setPending(true);
    try {
      await onAdd(n);
    } finally {
      setPending(false);
    }
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    onCancel();
  };

  return (
    <form className="addf" aria-label="Add an instructor" onKeyDown={esc} onSubmit={add}>
      <div className="fr">
        <input autoFocus className="srch" aria-label="Instructor's name" placeholder="Their name" value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="b go" disabled={pending || name.trim() === ""}>
          Add
        </button>
        <button type="button" className="b ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function InstructorList({
  rows,
  book,
  q,
  currency,
  selected,
  asked,
  onOpen,
  onAdded,
  rpc,
  report,
  refetch,
}: {
  rows: Booking[];
  book: InstructorBook;
  /** The list's search: only matching names show. */
  q: string;
  currency: string | null;
  /** The instructor whose chat or card is open, or null. */
  selected: string | null;
  /** How many lessons each instructor asks him about, not answered yet. */
  asked: Record<string, number>;
  onOpen: (id: string) => void;
  /** Someone was just added. */
  onAdded: (id: string) => void;
  rpc: Rpc;
  report: (cause: unknown) => void;
  refetch: () => Promise<void> | void;
}) {
  const [folded, setFolded] = useState(false);
  const [adding, setAdding] = useState(false);
  // Set when the picker closes: the keyboard goes back to "Add an instructor".
  const refocus = useRef(false);
  const needle = q.trim().toLowerCase();
  const all = ledger(rows, book);
  const shown = all.filter((r) => needle === "" || r.instructor.name.toLowerCase().includes(needle));
  // A search shows every match, folded or not; a search that matches nobody hides the section.
  if (needle !== "" && shown.length === 0) return null;
  const closed = needle === "" && folded;

  /** A new instructor, their Commission tab opened. */
  const add = async (input: { name: string; whatsapp?: string }) => {
    try {
      const out = await rpc.call("instructor_add", input);
      await refetch();
      setAdding(false);
      onAdded(out.id);
    } catch (cause) {
      report(cause);
    }
  };

  return (
    <section aria-label="Instructors">
      <button type="button" className="gh inst" aria-expanded={!closed} onClick={() => setFolded(!closed)}>
        <span>Instructors</span>
        <span>{shown.length}</span>
      </button>
      {closed
        ? null
        : shown.map(({ instructor: i, sent, received, balance }) => {
            const count = sent.length + received.length;
            const owed = currency === null || balance === 0 ? null : balance > 0 ? `owes you ${cutMoney(balance, currency)}` : `you owe ${cutMoney(balance, currency)}`;
            return (
              <button key={i.id} type="button" className="pr" aria-current={selected === i.id} onClick={() => onOpen(i.id)}>
                <span className="av" aria-hidden>
                  {initials(i.name)}
                </span>
                <span className="prt">
                  <span className="pr1">
                    <span className="pn">{i.name}</span>
                    {i.sample ? <span className="chip q">Sample</span> : null}
                    {owed === null ? null : <span className={balance > 0 ? "st owed" : "st owe"}>{owed}</span>}
                  </span>
                  <span className="pr2">
                    <span className="pl">
                      {[...(book.instructors.some((x) => x.id === i.id) ? [`${percentFor(book, i.id)}% cut`] : []), count === 0 ? "no lessons yet" : lessonsText(count)].join(" · ")}
                      {asked[i.id] === undefined ? null : <>{" "}<span className="chip ask">{`${lessonsText(asked[i.id])} to answer`}</span></>}
                    </span>
                  </span>
                </span>
              </button>
            );
          })}
      {closed ? null : adding ? (
        <PeoplePicker
          rpc={rpc}
          mode="instructor"
          onPick={(p: Picked) => add({ name: p.name, whatsapp: p.whatsapp })}
          byHand={(text) => <HandInstructor text={text} onAdd={(name) => add({ name })} onCancel={() => setAdding(false)} />}
          onClose={() => {
            refocus.current = true;
            setAdding(false);
          }}
        />
      ) : (
        <button
          type="button"
          className="pr addi"
          aria-label="Add an instructor"
          ref={(el) => {
            if (el === null || !refocus.current) return;
            refocus.current = false;
            el.focus();
          }}
          onClick={() => setAdding(true)}
        >
          <span className="av" aria-hidden>
            +
          </span>
          <span className="prt">
            <span className="pn">Add an instructor</span>
          </span>
        </button>
      )}
    </section>
  );
}
