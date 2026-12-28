// The list's Instructors section, under the bookings: one row per instructor
// (their cut, lessons handed over either way, what is owed), and + Add an
// instructor. A row opens their card on the Overview's Commission tab. The
// math is src/commission.ts.
import { useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type { Rpc } from "../app";
import type { Booking } from "../server";
import { lessonsText } from "../src/booking";
import { cutMoney, ledger } from "../src/commission";
import { initials } from "../src/format";
import { percentFor, type InstructorBook } from "../src/instructors";

export function InstructorList({
  rows,
  book,
  q,
  currency,
  selected,
  onOpen,
  rpc,
  report,
  refetch,
}: {
  rows: Booking[];
  book: InstructorBook;
  /** The list's search: only matching names show. */
  q: string;
  currency: string | null;
  /** The instructor whose card is open, or null. */
  selected: string | null;
  onOpen: (id: string) => void;
  rpc: Rpc;
  report: (cause: unknown) => void;
  refetch: () => Promise<void> | void;
}) {
  const [folded, setFolded] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const needle = q.trim().toLowerCase();
  const all = ledger(rows, book);
  const shown = all.filter((r) => needle === "" || r.instructor.name.toLowerCase().includes(needle));
  // A search shows every match, folded or not; a search that matches nobody hides the section.
  if (needle !== "" && shown.length === 0) return null;
  const closed = needle === "" && folded;

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const n = (name ?? "").trim();
    if (n === "" || pending) return;
    setPending(true);
    try {
      const out = await rpc.call("instructor_add", { name: n });
      await refetch();
      setName(null);
      onOpen(out.id);
    } catch (cause) {
      report(cause);
    } finally {
      setPending(false);
    }
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    setName(null);
  };

  return (
    <section aria-label="Instructors">
      <button type="button" className="gh" aria-expanded={!closed} onClick={() => setFolded(!closed)}>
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
                    <span className="pl">{[`${percentFor(book, i.id)}% cut`, count === 0 ? "no lessons yet" : lessonsText(count)].join(" · ")}</span>
                  </span>
                </span>
              </button>
            );
          })}
      {closed ? null : name === null ? (
        <button type="button" className="pr addi" aria-label="Add an instructor" onClick={() => setName("")}>
          <span className="av" aria-hidden>
            +
          </span>
          <span className="prt">
            <span className="pn">Add an instructor</span>
          </span>
        </button>
      ) : (
        <form className="addf" aria-label="Add an instructor" onKeyDown={esc} onSubmit={add}>
          <div className="fr">
            <input autoFocus className="srch" aria-label="Instructor's name" placeholder="Their name" value={name} onChange={(e) => setName(e.target.value)} />
            <button type="submit" className="b go" disabled={pending || name.trim() === ""}>
              Add
            </button>
            <button type="button" className="b ghost" onClick={() => setName(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
