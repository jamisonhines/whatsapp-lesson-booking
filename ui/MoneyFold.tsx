// Money, on the Lessons tab and in the facts column: a card folded to
// "<due> / <total>" (in settings.md's currency) that opens downward to one line per lesson (tap to open its
// card), then Total, Paid and Due; then a commission line per handed lesson
// and who owes whom, in a sentence.
import type { Booking } from "../server";
import { stepDay } from "../src/board";
import { cutMoney, lessonCut, signedCut, type CutItem } from "../src/commission";
import { instructorName, type InstructorBook } from "../src/instructors";
import { money } from "../src/format";
import { sortKey } from "../src/price";
import { LESSON_DOT, shortDate } from "../src/view";
import { cn } from "@/lib/utils";

/** One sentence per instructor and way, over what is still open: "Giorgi collects the lesson's $200 from Tom and owes you $40." The client by first name. */
function owing(row: Booking, open: CutItem[], book: InstructorBook | undefined, currency: string): { key: string; text: string }[] {
  const client = row.client.trim().split(/\s+/)[0] || row.client;
  const groups = new Map<string, { way: CutItem["way"]; who: string; items: CutItem[] }>();
  for (const c of open) {
    const who = row.slots.find((s) => s.id === c.lessonId)?.handoff?.instructor ?? "";
    const key = `${c.way} ${who}`;
    groups.set(key, { way: c.way, who, items: [...(groups.get(key)?.items ?? []), c] });
  }
  return [...groups].map(([key, { way, who, items }]) => {
    const name = instructorName(book, who);
    const price = items.reduce((t, c) => t + c.price, 0);
    const cut = cutMoney(items.reduce((t, c) => t + c.cut, 0), currency);
    const what = items.length === 1 ? `the lesson's ${money(price, currency)}` : `the ${items.length} lessons' ${money(price, currency)}`;
    return { key, text: way === "out" ? `${name} collects ${what} from ${client} and owes you ${cut}.` : `You collect ${what} from ${client} and owe ${name} ${cut}.` };
  });
}

export function MoneyFold({
  row,
  currency,
  book,
  open,
  onToggle,
  onPick,
}: {
  row: Booking;
  /** settings.md's currency. */
  currency: string;
  /** The instructors, for their names. */
  book?: InstructorBook;
  open: boolean;
  onToggle: () => void;
  onPick: (lessonId: string) => void;
}) {
  const lines = row.slots.map((s, i) => ({ s, m: row.money.lessons[i] })).sort((a, b) => sortKey(a.s).localeCompare(sortKey(b.s)));
  const cuts = lines.map(({ s }) => lessonCut(row, s.id)).filter((c): c is CutItem => c !== null);
  const sentences = owing(row, cuts.filter((c) => c.settled === null), book, currency);
  return (
    <section aria-label="Money" className="money">
      <details className="card" open={open}>
        {/* The page decides whether it is open (the route can open it), so the summary only asks. */}
        <summary
          role="button"
          aria-expanded={open}
          onClick={(e) => {
            e.preventDefault();
            onToggle();
          }}
        >
          <span>
            <span className="ttl">Money</span>
            <span className={cn("big", row.money.due > 0 && "owe")}>{money(row.money.due, currency)}</span> <span className="of">/ {money(row.money.total, currency)}</span>
          </span>
          <span aria-hidden className="chev">
            &#9660;
          </span>
        </summary>
        {open ? (
          <div className="opens">
            {lines.map(({ s, m }) => (
              <button key={s.id} type="button" onClick={() => onPick(s.id)} className={cn("kv", s.status === "cancelled" && "line-through")}>
                <span>
                  <i aria-hidden className={cn("ldot", LESSON_DOT[s.status])} />
                  {s.date === null ? "date not set" : shortDate(s.date)} · {m.people}ppl
                </span>{" "}
                <em>
                  {money(m.price, currency)} <span aria-hidden>&#8250;</span>
                </em>
              </button>
            ))}
            <div className="kv sum">
              <b>Total</b>
              <b>{money(row.money.total, currency)}</b>
            </div>
            <div className="kv">
              <span>
                Paid <small>(lessons marked Paid)</small>
              </span>
              <em>{money(row.money.paid, currency)}</em>
            </div>
            <div className="kv owe">
              <b>Due</b>
              <b>{money(row.money.due, currency)}</b>
            </div>
            {cuts.map((c, i) => (
              <div key={c.lessonId} className={cn("kv", i === 0 && "sum")}>
                <span>
                  Commission, {c.percent}% of {c.date === null ? "date not set" : stepDay(c.date)}
                  {c.settled === null ? null : <small> · settled</small>}
                </span>{" "}
                <b className={c.way === "out" ? "owed" : "owe"}>{signedCut(c.way, c.cut, currency)}</b>
              </div>
            ))}
            {sentences.map((t) => (
              <p key={t.key} className="hint">
                {t.text}
              </p>
            ))}
          </div>
        ) : null}
      </details>
    </section>
  );
}
