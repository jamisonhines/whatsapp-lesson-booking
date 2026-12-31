// The Overview's Settings tab: settings.md as cards, each with its own Save and Cancel, and the
// pop-up that asks before a save changes agreed prices, the currency, the lesson length or moves lessons. How a card keeps, sends and
// drops what he typed is ui/useSettingsCards.ts. Styled by ui/style.ts (.sett).
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Rpc } from "../app";
import { usePortalScopeProps } from "../lib/portal-scope";
import type { CalendarInfo } from "../src/connector";
import { currencySymbol, hoursText, money } from "../src/format";
import { WEEKDAYS, type OneDayRule, type Weekday } from "../src/one-day";
import type { PriceTier } from "../src/rules";
import { DAYS_OFF_FROM_THERE, type SaveAsk, type SaveChoice, type SettingsCalendars, type SettingsView } from "../src/settings-view";
import type { InstructorBook } from "../src/instructors";
import type { ShareState } from "../src/share-rpc";
import { I } from "./icons";
import { SelectBox } from "./SelectBox";
import { OthersOn, ShareWarnings } from "./ShareBox";
import { keepDrafts, useCard, useDrafts, useEdit, useSettings, useSharedCalendars, type Panel, type Step } from "./useSettingsCards";

const count = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;

const Wrong = ({ id, children }: { id?: string; children: string }) => (
  <p id={id} role="alert" className="cerr">
    {children}
  </p>
);

function Card({ title, card, panel, dirty, onSave, onCancel, foot, children }: { title: string; card: ReturnType<typeof useCard>; panel: Panel; dirty: boolean; onSave: () => void; onCancel: () => void; foot?: React.ReactNode; children: React.ReactNode }) {
  const { said, saving, asked, refused } = card;
  const form = useRef<HTMLFormElement>(null);
  // On a phone the bad box may stand far above Save: the focus scrolls it into sight.
  useEffect(() => {
    if (refused !== null) form.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus();
  }, [refused]);
  return (
    <section className="card" aria-label={title}>
      <h3>{title}</h3>
      <form
        ref={form}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty) onSave();
        }}
      >
        {/* While its own save runs, nothing typed here could be kept. */}
        <fieldset disabled={saving}>{children}</fieldset>
        {dirty ? (
          <div className="acts">
            <button type="submit" className="b go" disabled={panel.busy}>
              {saving ? "Saving..." : "Save"}
            </button>
            <button
              type="button"
              className="b"
              disabled={saving}
              onClick={() => {
                onCancel();
                card.reset();
              }}
            >
              Cancel
            </button>
            {refused === null ? null : (
              <p role="status" className="cerr">
                Something above needs fixing.
              </p>
            )}
          </div>
        ) : null}
      </form>
      {said.error === null ? null : <Wrong>{said.error}</Wrong>}
      {said.notes.map((note) => (
        <p key={note} role="status" className="said">
          {note}
        </p>
      ))}
      {foot}
      {asked === null ? null : <Question ask={asked.ask} alone={asked.steps.length === 1} currency={panel.view.currency} pending={saving} onAnswer={card.answer} onCancel={card.leave} />}
    </section>
  );
}

/** After a price save: the bookings whose draft may quote the old prices, until he taps Done. */
function DraftsToCheck({ onOpen }: { onOpen: (bookingId: string) => void }) {
  const drafts = useDrafts();
  if (drafts.length === 0) return null;
  return (
    <div className="said">
      <p>Check these drafts: they may quote the old prices.</p>
      <div className="row">
        {drafts.map((d) => (
          <button key={d.id} type="button" className="b" onClick={() => onOpen(d.id)}>
            {d.client}
          </button>
        ))}
        <button type="button" className="b ghost" onClick={() => keepDrafts([])}>
          Done
        </button>
      </div>
    </div>
  );
}

/** What a save would do, before it does it; `alone`: no other step of the save follows. Drawn on document.body like ui/HeadsUp; Escape is Cancel. */
function Question({ ask, alone, currency, pending, onAnswer, onCancel }: { ask: SaveAsk; alone: boolean; currency: string; pending: boolean; onAnswer: (choice: SaveChoice) => void; onCancel: () => void }) {
  const title = useId();
  const scope = usePortalScopeProps();
  const at = useRef<HTMLDivElement>(null);
  // The box itself takes the focus, not a button: an Enter still held down from Save must not answer.
  useEffect(() => at.current?.focus(), [ask]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pending) onCancel();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onCancel, pending]);
  const button = (label: string, onClick: () => void, className = "b") => (
    <button type="button" className={className} disabled={pending} onClick={onClick}>
      {label}
    </button>
  );
  return createPortal(
    <div {...scope} className="lessons huroot">
      <div className="hu">
        <div ref={at} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={title} className="hubox">
          {ask.about === "currency" ? (
            <CurrencyQuestion ask={ask} title={title} button={button} onAnswer={onAnswer} onCancel={onCancel} />
          ) : ask.about === "length" ? (
            <>
              <h2 id={title}>{`Make each lesson ${hoursText(ask.to)}?`}</h2>
              {ask.coming === 0 ? null : <p>{`${count(ask.coming, "coming lesson goes", "coming lessons go")} from ${hoursText(ask.from)} to ${hoursText(ask.to)}.`}</p>}
              <p>{ask.calendar === null ? "Calendar sync is off, so invites can't be checked. Turning it on later may email invited clients." : inCalendar(ask.calendar)}</p>
              {alone ? <p>{PRICES_STAY}</p> : null}
              <div className="hubtns">
                {button("Change", () => onAnswer("change"), "b go")}
                {button("Cancel", onCancel)}
              </div>
            </>
          ) : ask.about === "prices" ? (
            <>
              <h2 id={title}>{`This changes ${ask.impact.lessons === 1 ? "1 lesson that already has a price" : `${ask.impact.lessons} lessons that already have a price`}`}</h2>
              <ul>
                {ask.impact.rows.map((r) => (
                  <li key={r.id}>{`${r.client}: ${money(r.from, currency)} to ${money(r.to, currency)}`}</li>
                ))}
              </ul>
              <Requests count={ask.impact.requests} />
              <p className="quiet">{KEPT_STAY}</p>
              <div className="hubtns">
                {button("Keep their old price", () => onAnswer("keep"), "b go")}
                {button("Change them too", () => onAnswer("change"))}
                {button("Cancel", onCancel)}
              </div>
            </>
          ) : (
            <>
              <h2 id={title}>{`Move bookings to ${ask.to}?`}</h2>
              {ask.missing ? <p>{`I can't find ${ask.from} in your Google account, so nothing can be taken out of it.`}</p> : <p>{moveLine(ask.move, ask.from)}</p>}
              {ask.stay === 0 ? null : <p>{ask.stay === 1 ? `1 past lesson with an invite is copied too, and also stays in ${ask.from}.` : `${ask.stay} past lessons with an invite are copied too, and also stay in ${ask.from}.`}</p>}
              <div className="hubtns">
                {button(ask.missing ? `Use ${ask.to}` : "Move them", () => onAnswer("move"), "b go")}
                {button("Cancel", onCancel)}
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

const PRICES_STAY = "Prices are per lesson and stay as they are.";
const KEPT_STAY = "Kept lessons stay at their price, also when more lessons are added to the trip.";
const Requests = ({ count: n }: { count: number }) => (n === 0 ? null : <p>{`${count(n, "request", "requests")} will use the new prices.`}</p>);

/**
 * Another currency, alone or with new prices. No amount is ever converted, so with new prices neither
 * answer leaves things as they were agreed: the line says what each makes of it, and no button leads.
 */
function CurrencyQuestion({ ask, title, button, onAnswer, onCancel }: { ask: Extract<SaveAsk, { about: "currency" }>; title: string; button: (label: string, onClick: () => void, className?: string) => React.ReactNode; onAnswer: (choice: SaveChoice) => void; onCancel: () => void }) {
  const { from, to, rows } = ask;
  const alone = ask.lessons === 0;
  const line = (r: (typeof rows)[number]) => {
    const was = `${money(r.now, from)} becomes ${money(r.now, to)}`;
    if (alone) return `${was} for ${r.client}.`;
    return r.now === r.next ? `${r.client}: ${was}.` : `${r.client}: ${was} if kept, ${money(r.next, to)} with the new prices.`;
  };
  return (
    <>
      <h2 id={title}>{alone ? `Change the currency to ${to}?` : `Change the currency to ${to} and the prices too?`}</h2>
      <ul>
        {rows.map((r) => (
          <li key={r.id}>{line(r)}</li>
        ))}
      </ul>
      <p>{alone ? "The numbers stay the same." : `Nothing is converted. Keep holds the old number, now in ${to}.`}</p>
      <Requests count={ask.requests} />
      {alone ? null : <p className="quiet">{KEPT_STAY}</p>}
      <div className="hubtns">
        {alone ? button("Change", () => onAnswer("change"), "b go") : button("Keep the old numbers", () => onAnswer("keep"))}
        {alone ? null : button("Use the new prices", () => onAnswer("change"))}
        {button("Cancel", onCancel)}
      </div>
    </>
  );
}

function inCalendar({ name, coming, past }: { name: string; coming: number; past: number }): string {
  if (coming + past === 0) return `None of them is in ${name} yet.`;
  const parts = [...(coming === 0 ? [] : [count(coming, "coming lesson", "coming lessons")]), ...(past === 0 ? [] : [count(past, "past lesson", "past lessons")])];
  return `In ${name} ${parts.join(" and ")} ${coming + past === 1 ? "gets" : "get"} the new length. Nobody is emailed.`;
}

function moveLine(move: number, from: string): string {
  if (move === 0) return `There is nothing to take out of ${from}. Nobody is emailed.`;
  return `${count(move, "lesson is", "lessons are")} copied there and taken out of ${from}. Nobody is emailed.`;
}

/** A box for a number, with what is wrong with it. Plain text, so a typo like "12o" is seen and refused, not read as empty. */
function NumberBox({ label, value, onChange, wrong, lead, wrongId }: { label: string; value: string; onChange: (v: string) => void; wrong: boolean; lead?: string | null; wrongId?: string }) {
  return (
    <label className={wrong ? "pin wrong" : "pin"}>
      {lead ? <span aria-hidden>{lead}</span> : null}
      <input type="text" inputMode="decimal" autoComplete="off" aria-label={label} aria-invalid={wrong || undefined} aria-describedby={wrong ? wrongId : undefined} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** A typed number, or null. Some phones' number keys have only a comma for the decimals. At most two of them: "1,500" and "1.500" could mean fifteen hundred. */
function typed(text: string, min: number, max: number): number | null {
  const t = text.trim();
  if (!/^\d+([.,]\d{1,2})?$/.test(t)) return null;
  const n = Number(t.replace(",", "."));
  return n >= min && n <= max ? n : null;
}
const typedWhole = (text: string, min: number, max: number) => {
  const n = typed(text, min, max);
  return n !== null && Number.isInteger(n) ? n : null;
};

const PRICE_ERROR = "Write a price from 0 to 100000.";
/** The price table as typed: a column per trip size, up to `to` lessons; the last one has no end, so its `to` is not used. */
type Column = { to: string; prices: string[] };
const columnsOf = (tiers: PriceTier[]): Column[] => tiers.map((t, i) => ({ to: i === tiers.length - 1 ? "" : String(tiers[i + 1].fromLessons - 1), prices: t.byPeople.map(String) }));
const price = (text: string) => typed(text, 0, 100000);
const endsAt = (cols: Column[], i: number) => typedWhole(cols[i].to, 1, Number.MAX_SAFE_INTEGER - 1);
/** The size before it ends one lesson earlier; null while that end can't be read. */
const startsAt = (cols: Column[], i: number): number | null => {
  if (i === 0) return 1;
  const end = endsAt(cols, i - 1);
  return end === null ? null : end + 1;
};
const badTo = (cols: Column[], i: number) => {
  if (i === cols.length - 1) return false;
  const end = endsAt(cols, i);
  // A bad box before this one has its own line.
  return end === null || end < (startsAt(cols, i) ?? 1);
};

/** "1 or 2 lessons", "3 or more lessons"; a column whose start can't be read yet goes by its place. */
function tripText(cols: Column[], i: number): string {
  const from = startsAt(cols, i);
  if (from === null || (i > 0 && badTo(cols, i - 1))) return `Trip size ${i + 1}`;
  if (i === cols.length - 1) return `${from} or more lessons`;
  if (badTo(cols, i)) return `From ${count(from, "lesson", "lessons")}`;
  const to = endsAt(cols, i)!;
  return to === from ? count(from, "lesson", "lessons") : `${from} ${to === from + 1 ? "or" : "to"} ${to} lessons`;
}
const peopleText = (row: number) => count(row + 1, "person", "people");

const CURRENCIES: Record<string, string> = {
  USD: "US dollar", EUR: "Euro", GBP: "British pound", CHF: "Swiss franc", GEL: "Georgian lari", CZK: "Czech koruna",
  CAD: "Canadian dollar", AUD: "Australian dollar", NZD: "New Zealand dollar", JPY: "Japanese yen", NOK: "Norwegian krone", SEK: "Swedish krona",
};
const OTHER = "other";

/** 30 minutes to 4 hours in quarters, and the length in the file when it is another. */
const LENGTHS = Array.from({ length: 15 }, (_, i) => 30 + i * 15);
const lengthOptions = (now: number) => [...new Set([...LENGTHS, now])].sort((a, b) => a - b).map((m) => ({ value: String(m), label: hoursText(m) }));
const minutesAt = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
/** The first of these sorted starts that comes before a lesson from the one before it is over, or -1. */
const tooClose = (starts: string[], minutes: number) => starts.findIndex((start, i) => i > 0 && minutesAt(start) - minutesAt(starts[i - 1]) < minutes);

function Prices({ panel }: { panel: Panel }) {
  const { view } = panel;
  const id = useId();
  const card = useCard(panel);
  /** `other`: the letters typed under "Other"; null while the drop-down says it all. */
  const edit = useEdit<{ cols: Column[]; currency: string; other: string | null }>("prices", { cols: columnsOf(view.tiers), currency: view.currency, other: null }, view.hash);
  // Kept apart from the prices: each is its own step of a save, and stays typed when the other one is refused.
  const length = useEdit("length", view.lessonMinutes, view.hash);
  const { cols, other } = edit.value;
  const people = cols[0].prices.length;
  const last = cols.length - 1;
  const code = other === null ? edit.value.currency : other.trim().toUpperCase();
  const badCode = !/^[A-Z]{3}$/.test(code);
  const change = (next: Partial<typeof edit.value>) => {
    card.touch();
    edit.set({ ...edit.value, ...next });
  };
  const set = (next: Column[]) => change({ cols: next });
  const setCol = (i: number, col: Partial<Column>) => set(cols.map((c, n) => (n === i ? { ...c, ...col } : c)));
  /** Its lessons go to the size before it; those of the first one to the next, which then starts at 1. */
  const removeSize = (i: number) => set(cols.flatMap((c, n) => (n === i ? [] : [n === i - 1 ? { ...c, to: cols[i].to } : c])));
  const addSize = () => {
    const from = startsAt(cols, last);
    set([...cols.slice(0, last), { ...cols[last], to: from === null ? "" : String(from + 1) }, { to: "", prices: [...cols[last].prices] }]);
  };
  const save = () => {
    if (edit.dirty && (badCode || cols.some((c, i) => badTo(cols, i) || c.prices.some((p) => price(p) === null)))) return card.bad();
    const starts = [...view.starts].sort();
    const close = tooClose(starts, length.value);
    // The file's own line would not say where the starts are changed.
    if (length.dirty && close !== -1) return card.refuse(`Lessons of ${hoursText(length.value)} don't fit the starts ${starts[close - 1]} and ${starts[close]}. Change the start times first, under Times, and save them.`);
    const tiers = cols.map((c, i) => ({ fromLessons: startsAt(cols, i)!, byPeople: c.prices.map((p) => price(p)!) }));
    const lengthStep: Step[] = length.dirty ? [{ change: { kind: "starts", starts: view.starts, lessonMinutes: length.value }, hash: length.hash, done: length.clear, name: "The lesson length was" }] : [];
    const pricesStep: Step[] = edit.dirty ? [{ change: { kind: "prices", tiers, ...(code === view.currency ? {} : { currency: code }) }, hash: edit.hash, done: edit.clear, name: "The prices were" }] : [];
    void card.run([...lengthStep, ...pricesStep]);
  };
  const cancel = () => {
    edit.clear();
    length.clear();
  };
  return (
    <Card title="Prices" card={card} panel={panel} dirty={edit.dirty || length.dirty} onSave={save} onCancel={cancel} foot={<DraftsToCheck onOpen={panel.onOpen} />}>
      <div className="cur">
        <SelectBox
          label="Currency" className="fieldl"
          value={other === null ? edit.value.currency : OTHER}
          options={[
            ...(view.currency in CURRENCIES ? [] : [{ value: view.currency, label: view.currency }]),
            ...Object.entries(CURRENCIES).map(([value, name]) => ({ value, label: `${value}, ${name}` })),
            { value: OTHER, label: "Other" },
          ]}
          onChange={(v) => change(v === OTHER ? { other: "" } : { currency: v, other: null })}
        />
        {other === null ? null : (
          <input
            type="text" aria-label="Currency code" className="inp" placeholder="3 letters" autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={10}
            aria-invalid={(card.tried && badCode) || undefined} aria-describedby={card.tried && badCode ? `${id}-code` : undefined}
            value={other} onChange={(e) => change({ other: e.target.value })}
          />
        )}
      </div>
      {card.tried && badCode ? <Wrong id={`${id}-code`}>Write 3 letters, like USD.</Wrong> : null}
      {code === view.currency || badCode ? null : <p className="quiet">The amounts are not converted.</p>}
      <div>
        <p className="offl">Trip sizes</p>
        <ul className="sizes" aria-label="Trip sizes">
          {cols.map((c, i) => {
            const from = i > 0 && badTo(cols, i - 1) ? null : startsAt(cols, i);
            const wrong = card.tried && badTo(cols, i);
            return (
              <li key={i}>
                {i === last ? (
                  <span>{`${from ?? "?"} or more lessons`}</span>
                ) : (
                  <>
                    <span>{`${from ?? "?"} to `}</span>
                    <NumberBox label={`Trip size ${i + 1} ends at`} value={c.to} wrong={wrong} wrongId={`${id}-to-${i}`} onChange={(to) => setCol(i, { to })} />
                    <span>lessons</span>
                  </>
                )}
                {last === 0 ? null : (
                  <button type="button" className="pb" aria-label={`Remove ${tripText(cols, i)}`} onClick={() => removeSize(i)}>
                    <I.x />
                  </button>
                )}
                {wrong ? <Wrong id={`${id}-to-${i}`}>{`Write a whole number of lessons, ${startsAt(cols, i) ?? 1} or more.`}</Wrong> : null}
              </li>
            );
          })}
        </ul>
        <button type="button" className="b" onClick={addSize}>
          + Trip size
        </button>
      </div>
      <div className="cur">
        <SelectBox
          label="Each lesson is" className="fieldl" value={String(length.value)} options={lengthOptions(view.lessonMinutes)}
          onChange={(v) => {
            card.touch();
            length.set(Number(v));
          }}
        />
        {length.dirty && !edit.dirty ? <p className="quiet">{PRICES_STAY}</p> : null}
      </div>
      <div>
        <p className="offl">The price of one whole lesson</p>
        <div className="pgrid" style={{ "--n": cols.length } as React.CSSProperties}>
          <span />
          {cols.map((_, i) => (
            <b key={i}>{tripText(cols, i)}</b>
          ))}
          <span />
          {Array.from({ length: people }, (_, row) => {
            const wrong = cols.map((c) => card.tried && price(c.prices[row]) === null);
            return (
              <div key={row} className="prow">
                <span className="quiet">{peopleText(row)}</span>
                {cols.map((c, i) => (
                  <NumberBox
                    key={i}
                    label={`${peopleText(row)}, ${tripText(cols, i)}`}
                    lead={currencySymbol(code)}
                    value={c.prices[row]}
                    wrong={wrong[i]}
                    wrongId={`${id}-${row}`}
                    onChange={(v) => setCol(i, { prices: c.prices.map((p, n) => (n === row ? v : p)) })}
                  />
                ))}
                {/* The rows are a count, so only the last one can go. */}
                {row === people - 1 && people > 1 ? (
                  <button type="button" className="pb" aria-label={`Remove the row for ${peopleText(row)}`} onClick={() => set(cols.map((c) => ({ ...c, prices: c.prices.slice(0, -1) })))}>
                    <I.x />
                  </button>
                ) : (
                  <span />
                )}
                {wrong.includes(true) ? <Wrong id={`${id}-${row}`}>{PRICE_ERROR}</Wrong> : null}
              </div>
            );
          })}
        </div>
      </div>
      <button type="button" className="b plus" onClick={() => set(cols.map((c) => ({ ...c, prices: [...c.prices, ""] })))}>
        {`+ Row for ${peopleText(people)}`}
      </button>
    </Card>
  );
}

/** What "+ Time" opens, with the cursor in its box; Escape puts it away. */
function Adding({ onLeave, children }: { onLeave: () => void; children: React.ReactNode }) {
  const at = useRef<HTMLDivElement>(null);
  useEffect(() => at.current?.querySelector("input")?.focus(), []);
  return (
    <div
      ref={at}
      className="row newone"
      onKeyDown={(e) => {
        if (e.key === "Escape") onLeave();
      }}
    >
      {children}
    </div>
  );
}

/** Whether a name in settings.md stands for exactly one of these calendars (findCalendar's rule: with an @ it is only ever an id). */
function known(list: CalendarInfo[], value: string): boolean {
  if (list.some((c) => c.id === value || (value === "primary" && c.primary))) return true;
  if (value === "primary" || value.includes("@")) return false;
  const exact = list.filter((c) => c.name.trim() === value).length;
  return exact === 1 || (exact === 0 && list.filter((c) => c.name.trim().toLowerCase() === value.toLowerCase()).length === 1);
}

type Shared = { share: ShareState | null; book: InstructorBook; /** Opens their Calendar tab, where the switch is. */ onInstructor: (id: string) => void; rpc: Rpc; refetch: () => void };

const SEES = { on: "on", off: "off", starting: "being set up", "cant-check": "can't check" } as const;

/** The value of "Make a new one": no calendar's id, as those hold an @. */
const NEW = "new";

/** Which calendar other instructors see: his pick until it is saved, and after that until share_state says it too. */
function useShared({ share, rpc, refetch }: Shared, panel: Panel, askGoogle: () => void) {
  const { on, bookings, daysOff } = panel.view.calendar;
  const calendar = share?.calendar ?? null;
  const [picked, setPicked] = useState<{ id: string; name: string; over: string | null } | null>(null);
  const waits = picked !== null && calendar !== null && calendar.id === picked.over;
  const now = waits ? picked : calendar;
  // It was said, or is another one by now: from then on share_state is right.
  useEffect(() => {
    if (picked !== null && calendar !== null && !waits) setPicked(null);
  }, [picked, calendar, waits]);
  const { found, ask } = useSharedCalendars(rpc, on && now !== null ? JSON.stringify([now.id, bookings, daysOff]) : null);
  const edit = useEdit("shared", now?.id ?? "", panel.view.hash, now !== null);
  const list = found?.calendars ?? null;
  const name = now === null ? "" : now.id === null ? `${now.name} (made when you first share)` : (list?.find((c) => c.id === now.id)?.name ?? now.name);
  const others = (list ?? []).filter((c) => c.id !== now?.id);
  const options = [
    // Named also while the list isn't there, or doesn't have it yet.
    ...(list?.some((c) => c.id === now?.id) ? [] : [{ value: now?.id ?? "", label: name }]),
    ...(list ?? []).filter((c) => c.id === now?.id || c.why === null).map((c) => ({ value: c.id, label: c.name })),
    // Not made yet: the first choice is that already.
    ...(found?.fresh != null && now?.id != null ? [{ value: NEW, label: "Make a new one" }] : []),
    ...others.flatMap((c) => (c.why === null ? [] : [{ value: c.id, label: `${c.name} (${c.why})`, disabled: true }])),
  ];
  const step: Step = {
    name: "The calendar instructors see was",
    done: edit.clear,
    send: async () => {
      const out = await rpc.call("share_pick", { id: edit.value === NEW ? null : edit.value });
      setPicked({ id: out.id, name: out.name, over: calendar?.id ?? null });
      refetch();
      // The two above leave out the calendar that is shared.
      askGoogle();
      return out;
    },
  };
  return { calendar: now, name, error: found?.error ?? null, ready: list !== null, options, edit, dirty: now !== null && list !== null && edit.dirty, step, ask };
}

/** The calendar other instructors see: a drop-down like the two above it. `box` false: as text, while those are text. Nothing while it isn't known. */
function SharedCalendar({ shared: { share, book, onInstructor }, sees, box, touch }: { shared: Shared; sees: ReturnType<typeof useShared>; box: boolean; touch: () => void }) {
  const { calendar, name, error, ready, options, edit } = sees;
  if (share === null || calendar === null) return null;
  const states = book.instructors.filter((i) => !i.sample).map((i) => ({ id: i.id, name: i.name, state: share.people[i.id]?.state ?? "cant-check" }));
  const someone = share.others.length > 0 || states.some((p) => p.state === "on" || p.state === "starting");
  // A doubt is never "nobody".
  const seen = share.unread || states.some((p) => p.state === "cant-check") ? "Can't check who sees it right now. " : someone ? "" : "Nobody sees it now. ";
  return (
    <div className="shcal">
      {box ? (
        <SelectBox
          label="Instructors see" className="fieldl"
          disabled={!ready}
          // One that can't be picked any more since he picked it: never shown as the first one.
          value={options.some((o) => o.value === edit.value) ? edit.value : ""}
          placeholder={ready ? "Pick another calendar" : name}
          options={options}
          onChange={(id) => {
            touch();
            edit.set(id);
          }}
        />
      ) : (
        <p className="kv">
          <span>Instructors see</span>
          <b>{name}</b>
        </p>
      )}
      {!box || error === null ? null : (
        <>
          <Wrong>{error}</Wrong>
          <button type="button" className="b" onClick={sees.ask}>
            Try again
          </button>
        </>
      )}
      <p className="quiet">{`${seen}It holds only "Open" and "Taken" times: no names, prices or places.`}</p>
      <p className="links">
        {calendar.id === null ? null : (
          <a href={`https://calendar.google.com/calendar/embed?src=${encodeURIComponent(calendar.id)}`} target="_blank" rel="noopener noreferrer">
            See what they see ↗
          </a>
        )}
        {states.map((p) => (
          <button key={p.id} type="button" className="lk" onClick={() => onInstructor(p.id)}>
            {`${p.name}: ${SEES[p.state]}`}
          </button>
        ))}
      </p>
    </div>
  );
}

function Calendars({ panel, google, askGoogle, shared }: { panel: Panel; google: SettingsCalendars | null; askGoogle: () => void; shared: Shared }) {
  const { view } = panel;
  const { on, why, bookings, daysOff } = view.calendar;
  // A refusal may be about a calendar that changed in Google since the list was read.
  const sees = useShared(shared, panel, askGoogle);
  const card = useCard(panel, () => {
    askGoogle();
    sees.ask();
  });
  const list = google?.calendars ?? null;
  const into = useEdit("bookings", google?.chosen.bookings ?? "", view.hash, list !== null);
  const name = (c: CalendarInfo) => c.name.trim() || c.id;
  const writable = list?.filter((c) => c.canWrite) ?? [];
  const listed = writable.some((c) => c.id === into.value);
  const lost = list === null ? [] : daysOff.filter((v) => !known(list, v));
  // The ones that can't be matched are part of the present choice: another one in its place takes them out.
  const off = useEdit("daysOff", { ids: google?.chosen.daysOff ?? [], lost }, view.hash, list !== null);
  const bookingsNow = list?.find((c) => c.id === google?.chosen.bookings);
  // Named for both in the file: said until another is picked.
  const both = bookingsNow !== undefined && off.value.ids.includes(bookingsNow.id);
  const offOptions = [{ value: "none", label: "None" }, ...(list ?? []).filter((c) => c !== bookingsNow).map((c) => ({ value: c.id, label: name(c) }))];
  // What the file names when no option says it: several, one that can't be matched, or the one the bookings go into.
  const named = [...(google?.chosen.daysOff ?? []).flatMap((id) => list?.find((c) => c.id === id) ?? []).map(name), ...lost.map((v) => `${v} (not found)`)];
  const oneOption = lost.length === 0 && (google?.chosen.daysOff ?? []).length < 2 && google?.chosen.daysOff[0] !== bookingsNow?.id;
  const NOW = "now";
  const offPicked = off.dirty || oneOption || named.length === 0 ? (off.value.ids[0] ?? "none") : NOW;
  const save = () => {
    if (into.dirty && off.value.ids.includes(into.value)) return card.refuse(DAYS_OFF_FROM_THERE);
    if (sees.dirty && (sees.edit.value === into.value || off.value.ids.includes(sees.edit.value))) return card.refuse(`"${sees.options.find((o) => o.value === sees.edit.value)?.label}" is picked twice. Pick another one for instructors.`);
    const daysOffStep: Step[] = off.dirty ? [{ change: { kind: "days_off_calendars", values: off.value.ids }, hash: off.hash, done: off.clear, name: "The days off calendar was" }] : [];
    const bookingsStep: Step[] = into.dirty ? [{ change: { kind: "lessons_calendar", value: into.value }, hash: into.hash, done: into.clear, name: "The bookings calendar was" }] : [];
    // Days off first, as a calendar no longer picked there may be the one the bookings go into now.
    void card.run([...daysOffStep, ...bookingsStep, ...(sees.dirty ? [sees.step] : [])]);
  };
  const cancel = () => {
    into.clear();
    off.clear();
    sees.edit.clear();
  };
  return (
    <Card title="Calendars" card={card} panel={panel} dirty={on && list !== null && (into.dirty || off.dirty || sees.dirty)} onSave={save} onCancel={cancel}>
      {!on ? (
        <p>{why ?? "Calendar sync is off (settings.md)"}</p>
      ) : list === null ? (
        <>
          <p className="kv">
            <span>Bookings go into</span>
            <b>{bookings}</b>
          </p>
          <p className="kv">
            <span>Days off come from</span>
            <b>{daysOff.length === 0 ? "none" : daysOff.join(", ")}</b>
          </p>
          {google === null ? (
            <p className="quiet">Reading your Google calendars...</p>
          ) : (
            <>
              <Wrong>{google.error ?? "Your Google calendars can't be read."}</Wrong>
              <button type="button" className="b" onClick={askGoogle}>
                Try again
              </button>
            </>
          )}
        </>
      ) : (
        <>
          <SelectBox
            label="Bookings go into" className="fieldl"
            // One he can't write to, or that is gone, is not in the list: it is named, never shown as the first one.
            value={listed ? into.value : ""}
            placeholder={into.dirty ? "Pick another calendar" : `${bookings} (${into.value === "" ? "not found" : "you can't add events to it"})`}
            options={writable.map((c) => ({ value: c.id, label: name(c) }))}
            onChange={(id) => {
              card.touch();
              into.set(id);
            }}
          />
          <SelectBox
            label="Days off come from" className="fieldl"
            // One gone from Google since he picked it: never shown as the first one.
            value={offPicked === NOW || offOptions.some((o) => o.value === offPicked) ? offPicked : ""}
            placeholder="Pick another calendar"
            options={oneOption || named.length === 0 ? offOptions : [{ value: NOW, label: named.join(", ") }, ...offOptions]}
            onChange={(v) => {
              card.touch();
              if (v === NOW) off.clear();
              else off.set({ ids: v === "none" ? [] : [v], lost: [] });
            }}
          />
          {both ? <p className="quiet">{`Bookings go into ${name(bookingsNow)}, so it can't be used for days off. Pick another.`}</p> : null}
          {off.dirty || lost.length === 0 ? null : <p className="quiet">{`${lost.join(", ")} can't be matched to a calendar in your Google account. Picking another here takes it out.`}</p>}
        </>
      )}
      {view.left === null || view.left.count === 0 ? null : (
        <p className="said">{`${count(view.left.count, "lesson is", "lessons are")} still in ${view.left.from} too. The calendar sync keeps trying to take ${view.left.count === 1 ? "it" : "them"} out.`}</p>
      )}
      <SharedCalendar shared={shared} sees={sees} box={on && list !== null} touch={card.touch} />
      <OthersOn share={shared.share} rpc={shared.rpc} refetch={shared.refetch} />
      <p className="links">
        <a href="https://calendar.google.com/calendar/" target="_blank" rel="noopener noreferrer">
          Open Google Calendar ↗
        </a>
      </p>
    </Card>
  );
}

function Times({ panel }: { panel: Panel }) {
  const { view } = panel;
  const card = useCard(panel);
  // A picked time not put in yet is a change too: Save takes it along.
  const edit = useEdit("times", { starts: view.starts, next: "" }, view.hash);
  const { starts, next } = edit.value;
  // Null until "+ Time" was tapped once: after that the button takes the focus back when the box goes. A time typed
  // before he went to another tab opens the box again.
  const [adding, setAdding] = useState<boolean | null>(next === "" ? null : true);
  const leave = () => {
    set({ next: "" });
    setAdding(false);
  };
  const set = (value: Partial<typeof edit.value>) => {
    card.touch();
    edit.set({ ...edit.value, ...value });
  };
  /** The starts with the picked time in, or null once the card says why not. */
  const withNext = (): string[] | null => {
    if (!starts.includes(next)) return [...starts, next].sort();
    card.refuse(`${next} is already there.`);
    return null;
  };
  const clear = () => {
    edit.clear();
    setAdding(null);
  };
  const box = useRef<HTMLInputElement>(null);
  /** A half-typed time reads as empty, so it would be dropped unsaid. */
  const halfTyped = () => {
    if (box.current?.validity.badInput !== true) return false;
    card.refuse("Finish the time first.");
    box.current.focus();
    return true;
  };
  const plus = () => {
    if (halfTyped()) return;
    if (next === "") return card.refuse("Pick a time first.");
    const all = withNext();
    if (all === null) return;
    set({ starts: all, next: "" });
    setAdding(false);
  };
  const save = () => {
    if (halfTyped()) return;
    const all = next === "" ? starts : withNext();
    if (all === null) return;
    // The file's own line would not say where the length is changed.
    if (tooClose([...all].sort(), view.lessonMinutes) !== -1) return card.refuse(`Lessons are ${hoursText(view.lessonMinutes)}: these starts are too close. Make the lesson shorter first, in Prices.`);
    void card.run([{ change: { kind: "starts", starts: all }, hash: edit.hash, done: clear }]);
  };
  return (
    <Card title="Times" card={card} panel={panel} dirty={edit.dirty} onSave={save} onCancel={clear}>
      <p className="offl">Lessons start at</p>
      <ul className="row" aria-label="Lesson starts">
        {starts.map((start) => (
          <li key={start} className="time">
            <span>{start}</span>
            {/* There is always one start: another goes in before the last one goes. */}
            {starts.length === 1 ? null : (
              <button type="button" className="pb" aria-label={`Remove ${start}`} onClick={() => set({ starts: starts.filter((s) => s !== start) })}>
                <I.x />
              </button>
            )}
          </li>
        ))}
      </ul>
      {adding === true ? (
        <Adding onLeave={leave}>
          <input
            ref={box}
            type="time"
            aria-label="New start time"
            className="inp dark"
            value={next}
            onChange={(e) => set({ next: e.target.value })}
            onKeyDown={(e) => {
              // Enter puts the time in the list; it must not save the card.
              if (e.key !== "Enter") return;
              e.preventDefault();
              plus();
            }}
          />
          <button type="button" className="b" onClick={plus}>
            Add
          </button>
          <button type="button" className="b" aria-label="Cancel the new time" onClick={leave}>
            Cancel
          </button>
        </Adding>
      ) : (
        <button type="button" className="b plus" autoFocus={adding === false} onClick={() => setAdding(true)}>
          + Time
        </button>
      )}
    </Card>
  );
}

const DAY: Record<Weekday, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
const dayOptions = (days: readonly Weekday[]) => days.map((d) => ({ value: d as string, label: DAY[d] }));

function MyWeek({ panel }: { panel: Panel }) {
  const { view } = panel;
  const card = useCard(panel);
  const edit = useEdit<OneDayRule | null>("week", view.oneDay, view.hash);
  const rule = edit.value;
  const set = (next: OneDayRule | null) => {
    card.touch();
    edit.set(next);
  };
  /** Another day in place of one: "Offer first" goes along when it was that day. */
  const setDay = (i: 0 | 1, day: Weekday) => {
    if (rule === null) return;
    const days: OneDayRule["days"] = i === 0 ? [day, rule.days[1]] : [rule.days[0], day];
    set({ days, prefer: rule.prefer === rule.days[i] ? day : rule.prefer });
  };
  return (
    <Card title="My week" card={card} panel={panel} dirty={edit.dirty} onSave={() => void card.run([{ change: { kind: "one_day", rule }, hash: edit.hash, done: edit.clear }])} onCancel={edit.clear}>
      <label className="tick">
        <input type="checkbox" checked={rule !== null} onChange={(e) => set(e.target.checked ? (view.oneDay ?? { days: ["mon", "fri"], prefer: null }) : null)} />
        <span>Only one of these two days a week</span>
      </label>
      {rule === null ? null : (
        <div className="days">
          <SelectBox label="One of" className="fieldl" value={rule.days[0]} options={dayOptions(WEEKDAYS.filter((d) => d !== rule.days[1]))} onChange={(d) => setDay(0, d as Weekday)} />
          <SelectBox label="Or" className="fieldl" value={rule.days[1]} options={dayOptions(WEEKDAYS.filter((d) => d !== rule.days[0]))} onChange={(d) => setDay(1, d as Weekday)} />
          <SelectBox label="Offer first" className="fieldl" value={rule.prefer ?? ""} options={[{ value: "", label: "Either" }, ...dayOptions(rule.days)]} onChange={(d) => set({ ...rule, prefer: d === "" ? null : (d as Weekday) })} />
        </div>
      )}
    </Card>
  );
}

function Drafts({ panel }: { panel: Panel }) {
  const { view } = panel;
  const id = useId();
  const card = useCard(panel);
  const edit = useEdit("drafts", { on: view.auto.on, quiet: String(view.auto.quietMinutes), confirm: String(view.confirmHours) }, view.hash);
  const { on, quiet, confirm } = edit.value;
  const set = (next: Partial<typeof edit.value>) => {
    card.touch();
    edit.set({ ...edit.value, ...next });
  };
  const quietMinutes = typedWhole(quiet, 1, 60);
  const confirmHours = typed(confirm, 1, 720);
  const save = () => {
    if (quietMinutes === null || confirmHours === null) return card.bad();
    void card.run([{ change: { kind: "drafts", on, quietMinutes, confirmHours }, hash: edit.hash, done: edit.clear }]);
  };
  const line = (label: string, value: string, wrong: string | null, onChange: (v: string) => void, wrongId: string) => (
    <>
      <div className="line">
        <span aria-hidden>{label}</span>
        <NumberBox label={label} value={value} wrong={wrong !== null} wrongId={wrongId} onChange={onChange} />
      </div>
      {wrong === null ? null : <Wrong id={wrongId}>{wrong}</Wrong>}
    </>
  );
  return (
    <Card title="Drafts and invites" card={card} panel={panel} dirty={edit.dirty} onSave={save} onCancel={edit.clear}>
      {view.auto.present ? (
        <>
          <label className="tick">
            <input type="checkbox" checked={on} onChange={(e) => set({ on: e.target.checked })} />
            <span>Auto drafts</span>
          </label>
          {line("Minutes of quiet before a draft", quiet, card.tried && quietMinutes === null ? "Write whole minutes from 1 to 60." : null, (v) => set({ quiet: v }), `${id}-quiet`)}
        </>
      ) : (
        <p className="quiet">Auto drafts are not set up. Ask Claude to set them up in settings.md.</p>
      )}
      {line("Hours an invite may wait for a Yes", confirm, card.tried && confirmHours === null ? "Write hours from 1 to 720." : null, (v) => set({ confirm: v }), `${id}-confirm`)}
    </Card>
  );
}

function FileOnly({ view }: { view: SettingsView }) {
  const rows = [
    ["Name", view.name ?? "not set"],
    ["Place", view.place ?? "not set"],
    ["Time zone", view.timeZone],
  ];
  return (
    <details className="card">
      <summary>
        <h3>Only in the file</h3>
        <span className="chev" aria-hidden>
          ▼
        </span>
      </summary>
      {rows.map(([label, value]) => (
        <div key={label} className="kv">
          <span>{label}</span>
          <div>{value}</div>
        </div>
      ))}
      <p className="quiet">Ask Claude to change these, and your own rules.</p>
    </details>
  );
}

const NO_BOOK: InstructorBook = { default_percent: 0, instructors: [] };
const nothing = () => {};

/** `share`, `book`: who can see his times, for the calendar instructors see; `onInstructor` opens their Calendar tab. */
export function SettingsPanel({ rpc, report, onOpen, share = null, book = NO_BOOK, onInstructor = nothing, refetch = nothing }: { rpc: Rpc; report: (cause: unknown) => void; onOpen: (bookingId: string) => void; share?: ShareState | null; book?: InstructorBook; onInstructor?: (id: string) => void; refetch?: () => void }) {
  const { view, error, first, google, askGoogle, panel } = useSettings(rpc, report, onOpen);
  if (panel === null || view === null) {
    return (
      <div className="comm sett">
        {error === null ? (
          <p className="quiet">Loading...</p>
        ) : (
          <>
            <Wrong>{error}</Wrong>
            <button type="button" className="b plus" onClick={first}>
              Try again
            </button>
            {/* Taking someone off his times must not wait for settings.md. */}
            <ShareWarnings share={share} />
            <OthersOn share={share} rpc={rpc} refetch={refetch} />
          </>
        )}
      </div>
    );
  }
  return (
    <div className="comm sett">
      <ShareWarnings share={share} />
      <Prices panel={panel} />
      <Calendars panel={panel} google={google} askGoogle={askGoogle} shared={{ share, book, onInstructor, rpc, refetch }} />
      <Times panel={panel} />
      <MyWeek panel={panel} />
      <Drafts panel={panel} />
      <FileOnly view={view} />
    </div>
  );
}
