// The people picker: search the WhatsApp chats on the Macs and make someone a booking,
// a person on a booking or an instructor in two taps. Today's form by hand is always
// one tap away, and it is all there is when WhatsApp is off.
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { Rpc } from "../app";
import type { Sport } from "../src/booking";
import type { FoundPerson } from "../src/people";
import { initials } from "../src/format";
import { looksLikeNumber } from "../src/whatsapp";

export type Pick = { name: string; whatsapp: string; as: "booking" | "instructor" | "person"; sport: Sport };
type Found = { q: string; whatsapp: "off" | "on"; rows: FoundPerson[]; note: string | null };

/** How long typing rests before the search asks again. */
const WAIT_MS = 150;
const SPORTS: [Sport, string][] = [
  ["ski", "Ski"],
  ["snowboard", "Snowboard"],
];
const DAY_MS = 86_400_000;

/** When the last message was: "today", "3 d" under a week, then "12 Dec", with the year when not this one. Empty when unknown. */
export function chatWhen(at: string | null, now: Date = new Date()): string {
  const d = at === null ? null : new Date(at);
  if (d === null || Number.isNaN(d.getTime())) return "";
  const day = (x: Date) => Math.round(new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime() / DAY_MS);
  const n = day(now) - day(d);
  if (n <= 0) return "today";
  if (n < 7) return `${n} d`;
  const year = d.getFullYear() === now.getFullYear() ? undefined : "numeric";
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year }).format(d);
}

/** The name as the row shows it: "~ Name" for a name they set themselves, the number when there is no name. */
const shownName = (p: FoundPerson) => (p.name === null || p.nameKind === "number" ? p.phone : p.nameKind === "push" ? `~ ${p.name}` : p.name);
/** The name as the box fills: never a leading "~", empty for a number. */
const boxName = (p: FoundPerson) => (p.name === null || p.nameKind === "number" ? "" : p.name.replace(/^[~\s]+/, "").trim());

export function PeoplePicker({
  rpc,
  mode,
  booking,
  onPick,
  byHand,
  onOpenBooking,
  onClose,
}: {
  rpc: Rpc;
  /** Which buttons an open row shows: the list's + (Booking, Instructor), a booking's People tab (Add), Add an instructor. */
  mode: "list" | "booking" | "instructor";
  /** The booking the People tab is on, for "On this booking". */
  booking?: string;
  /** The parent makes it; its errors go to the parent's report. */
  onPick: (pick: Pick) => Promise<void>;
  /** Today's form, prefilled with `text` (a name, or the number when it looks like one). `asked`: a tap here opened it. */
  byHand: (text: string, asked?: boolean) => ReactNode;
  onOpenBooking?: (id: string) => void;
  onClose: () => void;
}) {
  const [found, setFound] = useState<Found | null>(null);
  const [q, setQ] = useState("");
  // Not null: today's form instead, with this text.
  const [hand, setHand] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const [name, setName] = useState("");
  const [sport, setSport] = useState<Sport>("ski");
  const [busy, setBusy] = useState(false);
  const busyNow = useRef(false);
  const asked = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const radios = useId();

  const ask = async (text: string) => {
    const n = ++asked.current;
    let out: Found;
    try {
      const got = await rpc.call("people_find", booking === undefined ? { q: text } : { q: text, booking });
      out = { q: text, whatsapp: got.whatsapp, rows: got.rows ?? [], note: got.note ?? null };
    } catch {
      out = { q: text, whatsapp: "on", rows: [], note: "Couldn't read WhatsApp." };
    }
    // Only the answer to the newest question counts.
    if (n === asked.current) {
      setFound(out);
      setActive(-1);
      // An open row whose person is not in the new answer closes.
      setOpen((o) => (o !== null && out.rows.some((p) => p.phone === o) ? o : null));
    }
  };

  useEffect(() => {
    void ask("");
    return () => {
      asked.current += 1;
      if (timer.current !== null) clearTimeout(timer.current);
    };
    // Once, on mount; typing asks again.
  }, []);

  const asText = (text: string) => text.trim().slice(0, 100);
  const type = (text: string) => {
    setQ(text);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => void ask(asText(text)), WAIT_MS);
  };

  const openRow = (p: FoundPerson) => {
    setOpen(p.phone);
    setName(boxName(p));
    setSport("ski");
  };
  const closeRow = () => {
    if (open !== null) rowRefs.current.get(open)?.focus();
    setOpen(null);
  };

  const pick = async (p: FoundPerson, as: Pick["as"]) => {
    const n = name.trim();
    if (n === "" || busyNow.current) return;
    busyNow.current = true;
    setBusy(true);
    try {
      await onPick({ name: n, whatsapp: p.phone, as, sport });
    } finally {
      busyNow.current = false;
      setBusy(false);
    }
  };

  if (hand !== null) return <>{byHand(hand, true)}</>;
  const typeName = (focus?: boolean) => (
    <button autoFocus={focus} type="button" className="b ghost" onClick={() => setHand("")}>
      Type a name instead
    </button>
  );
  if (found === null) {
    // A Mac that does not answer never holds up adding. The focus is here so Escape works.
    return (
      <div
        className="ppk"
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
      >
        <p className="pkq">Reading WhatsApp on your Macs...</p>
        {typeName(true)}
      </div>
    );
  }
  if (found.whatsapp === "off") return <>{byHand("")}</>;
  // Every Mac failed: nothing to pick from.
  if (found.q === "" && found.rows.length === 0 && found.note !== null) {
    return (
      <div className="ppk">
        <p className="pkq">{found.note}</p>
        {byHand("")}
      </div>
    );
  }

  const rows = found.rows;
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (open !== null) closeRow();
      else onClose();
      return;
    }
    const target = e.target as HTMLElement;
    const onRow = target.classList.contains("pr");
    const inBox = target.classList.contains("srch") && target.getAttribute("type") === "search";
    if (!onRow && !inBox) return;
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && rows.length > 0) {
      e.preventDefault();
      const from = onRow ? rows.findIndex((p) => rowRefs.current.get(p.phone) === target) : active;
      const next = e.key === "ArrowDown" ? Math.min(from + 1, rows.length - 1) : Math.max(from - 1, 0);
      setActive(next);
      if (onRow) rowRefs.current.get(rows[next].phone)?.focus();
    } else if (e.key === "Enter" && inBox) {
      e.preventDefault();
      // Still waiting for the answer to what was typed: ask at once, never open a row of an older answer.
      if (asText(q) !== found.q) {
        if (timer.current !== null) clearTimeout(timer.current);
        void ask(asText(q));
      } else if (rows.length > 0) openRow(rows[Math.max(active, 0)]);
    }
  };

  /** What Enter in the Name box does: the mode's first button. Null when there is none (already on this booking). */
  const mainAction = (p: FoundPerson): Pick["as"] | null => (mode === "list" ? "booking" : mode === "instructor" ? "instructor" : p.onThis ? null : "person");

  const actions = (p: FoundPerson) => {
    const off = busy || name.trim() === "";
    if (mode === "booking") {
      return p.onThis ? (
        <span className="pkq">On this booking</span>
      ) : (
        <button type="submit" className="b go" disabled={off}>
          Add
        </button>
      );
    }
    if (mode === "instructor") {
      return (
        <button type="submit" className="b go" disabled={off}>
          Instructor
        </button>
      );
    }
    return (
      <>
        <span className="pks" role="radiogroup" aria-label="Lesson sport">
          {SPORTS.map(([value, label]) => (
            <label key={value}>
              <input type="radio" name={radios} value={value} checked={sport === value} onChange={() => setSport(value)} />
              {label}
            </label>
          ))}
        </span>
        <button type="submit" className="b go" disabled={off}>
          Booking
        </button>
        <button type="button" className="b" disabled={off} onClick={() => void pick(p, "instructor")}>
          Instructor
        </button>
      </>
    );
  };

  const row = (p: FoundPerson, i: number) => {
    const shown = shownName(p);
    const isOpen = open === p.phone;
    return (
      <li key={p.phone}>
        <button
          type="button"
          className={i === active ? "pr on" : "pr"}
          aria-expanded={isOpen}
          ref={(el) => {
            if (el === null) rowRefs.current.delete(p.phone);
            else rowRefs.current.set(p.phone, el);
          }}
          onClick={() => (isOpen ? closeRow() : openRow(p))}
        >
          <span className="av" aria-hidden>
            {initials(p.nameKind === "number" ? "" : (p.name ?? ""))}
          </span>
          <span className="prt">
            <span className="pr1">
              <span className="pn">{shown}</span>
              <span className="st">{chatWhen(p.lastAt)}</span>
            </span>
            <span className="pr2">
              <span className="pl">{shown === p.phone ? null : p.phone}</span>
              {p.bookings.length > 0 || p.instructor !== null || p.onThis ? (
                // Beside the number, never inside its ellipsis, so a tag is never cut off.
                <span className="pkt">
                  {p.bookings.length > 0 ? <span className="chip">On a booking</span> : null}
                  {p.instructor !== null ? <span className="chip hand">Instructor</span> : null}
                  {p.onThis ? <span className="chip">On this booking</span> : null}
                </span>
              ) : null}
            </span>
          </span>
        </button>
        {isOpen ? (
          <form
            className="pko"
            onSubmit={(e) => {
              e.preventDefault();
              const as = mainAction(p);
              if (as !== null) void pick(p, as);
            }}
          >
            <input
              autoFocus={name === ""}
              className="srch"
              aria-label="Name"
              placeholder="Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <div className="fr pka">{actions(p)}</div>
            {onOpenBooking !== undefined && p.bookings.length > 0 ? (
              <div className="pkb">
                {p.bookings.slice(0, 3).map((b) => (
                  <button key={b.id} type="button" className="b ghost" aria-label={`Open ${b.client}`} onClick={() => onOpenBooking(b.id)}>
                    <span>{b.client}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </form>
        ) : null}
      </li>
    );
  };

  const typed = found.q;
  return (
    <div className="ppk" onKeyDown={keys}>
      <div className="fr">
        <input autoFocus className="srch" type="search" aria-label="Search WhatsApp" placeholder="Search WhatsApp" value={q} onChange={(e) => type(e.target.value)} />
      </div>
      {typed === "" ? <h3 className="pkh">Recent chats</h3> : null}
      {rows.length > 0 ? <ul className="pkl">{rows.map(row)}</ul> : null}
      {found.note !== null ? <p className="pkq">{found.note}</p> : null}
      {rows.length === 0 && typed !== "" ? (
        <>
          {found.note === null ? <p className="pkq">{`No chat matches "${typed}".`}</p> : null}
          <button type="button" className="b ghost" onClick={() => setHand(typed)}>
            {`Add "${typed}" by hand`}
          </button>
        </>
      ) : (
        typeName()
      )}
    </div>
  );
}
