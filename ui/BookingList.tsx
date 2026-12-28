// The list, like the Leads page's: Overview first with search and +, two
// dropdowns, then the bookings in groups, Requests on top. Paid and Cancelled start folded.
import { useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type { Booking } from "../server";
import type { Rpc } from "../app";
import { lessonsText, peopleText, type Sport } from "../src/booking";
import { defaultFilters, filterBookings, handChips, LIST_GROUPS, listGroup, rowNote, seasonOptions, type Filters, type ListGroup } from "../src/board";
import type { InstructorBook } from "../src/instructors";
import { initials } from "../src/format";
import { money } from "../src/view";
import { I } from "./icons";
import { usePhoto } from "./usePhoto";
import { InstructorList } from "./InstructorList";

const SPORT_LABEL: Record<Sport, string> = { ski: "Ski", snowboard: "Snowboard" };

export function SampleTag() {
  return <span className="rounded-full bg-muted px-1.5 py-px text-[11px] font-medium text-muted-foreground">Sample</span>;
}

/** The client's WhatsApp photo, or initials; samples never ask. */
function RowAvatar({ b, rpc }: { b: Booking; rpc: Rpc }) {
  const src = usePhoto(rpc, b.sample ? null : b.whatsapp);
  return (
    <span className="av" aria-hidden>
      {src === null ? initials(b.client) : <img src={src} alt="" style={{ width: "100%", height: "100%", borderRadius: "50%", objectFit: "cover" }} />}
    </span>
  );
}

export function BookingList({
  rows,
  today,
  selected,
  onSelect,
  onOverview,
  onInstructor,
  selectedInstructor = null,
  rpc,
  report,
  refetch,
  instructors,
  currency,
}: {
  rows: Booking[] | null;
  today: string | null;
  /** The booking shown on the right; null when that is the Overview. */
  selected: string | null;
  onSelect: (id: string) => void;
  onOverview: () => void;
  /** Opens an instructor's card on the Commission tab (the Instructors section under the bookings). */
  onInstructor?: (id: string) => void;
  /** The instructor whose card is open, or null. */
  selectedInstructor?: string | null;
  rpc: Rpc;
  report: (cause: unknown) => void;
  refetch: () => Promise<void> | void;
  /** For the names on the "1 to Giorgi" and "from Nika" chips. */
  instructors?: InstructorBook;
  /** settings.md's currency; null until the rules are read, and then no price is shown. */
  currency: string | null;
}) {
  // The one field open under the first row. Closing the search also clears it, so no hidden search can hide bookings.
  const [field, setField] = useState<"search" | "add" | null>(null);
  const [q, setQ] = useState("");
  const [sport, setSport] = useState<Filters["sport"]>("all");
  // null: not picked, so this season.
  const [season, setSeason] = useState<Filters["season"] | null>(null);
  const [folded, setFolded] = useState<Partial<Record<ListGroup, boolean>>>({});
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [lessonSport, setLessonSport] = useState<Sport>("ski");
  const [pending, setPending] = useState(false);
  const searchIcon = useRef<HTMLButtonElement>(null);
  const addIcon = useRef<HTMLButtonElement>(null);

  const show = (f: typeof field) => {
    setField(f);
    setQ("");
    setName("");
    setPhone("");
    setLessonSport("ski");
  };
  /** Close from inside the field: the keyboard goes back to its icon. */
  const close = () => {
    (field === "search" ? searchIcon : addIcon).current?.focus();
    show(null);
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || field === null) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() === "" || pending) return;
    setPending(true);
    try {
      const out = await rpc.call("booking_add", { client: name.trim(), whatsapp: phone.trim() || null, sport: lessonSport });
      // The list first, so the new booking is there when it opens.
      await refetch();
      show(null);
      onSelect(out.id);
    } catch (cause) {
      report(cause);
    } finally {
      setPending(false);
    }
  };

  const all = rows ?? [];
  const ready = rows !== null && today !== null;
  const filters: Filters | null = today === null ? null : { sport, season: season ?? defaultFilters(today).season, q };
  const shown = filters === null ? [] : filterBookings(all, filters, today!);
  // The Overview sums up everything, whatever the list is filtered to.
  const requests = all.filter((b) => listGroup(b) === "requests").length;

  const row = (b: Booking) => (
    <button key={b.id} type="button" className="pr" aria-current={selected === b.id} onClick={() => onSelect(b.id)}>
      <RowAvatar b={b} rpc={rpc} />
      <span className="prt">
        <span className="pr1">
          {b.problems.length > 0 ? <span role="img" aria-label="Needs a look" title="Needs a look" className="flag" /> : null}
          <span className="pn">{b.client}</span>
          {b.sample ? <span className="chip q">Sample</span> : null}
          {b.auto?.state === "ready" ? <span className="chip q">Draft ready</span> : null}
          {b.auto?.state === "no-reply" ? <span className="noreply">No reply needed</span> : null}
          <span className="st">{rowNote(b)}</span>
        </span>
        <span className="pr2">
          <span className="pl">
            {[b.sports.map((s) => SPORT_LABEL[s]).join(" + "), ...(b.slots.length === 0 ? ["not set yet"] : [peopleText(b.people), lessonsText(b.lessons)])]
              .filter((t) => t !== "")
              .join(" · ")}
            {handChips(b, instructors).map((c) => (
              <span key={`${c.kind}-${c.id}`} className={`chip ${c.kind}`}>
                {c.text}
              </span>
            ))}
          </span>
          {currency === null ? null : <span className="sc">{money(b.money.total, currency)}</span>}
        </span>
      </span>
    </button>
  );

  return (
    <div className="people">
      <div className="first" onKeyDown={esc}>
        <button type="button" className="nav" aria-current={selected === null} onClick={onOverview}>
          Overview
          {requests > 0 ? <span className="count">{requests}</span> : null}
          <svg className="i go-in" viewBox="0 0 24 24" aria-hidden>
            <path d="m9 5 7 7-7 7" />
          </svg>
        </button>
        <button
          type="button"
          className="ib"
          ref={searchIcon}
          aria-label="Search bookings"
          title="Search bookings"
          aria-expanded={field === "search"}
          onClick={() => show(field === "search" ? null : "search")}
        >
          <I.search />
        </button>
        <button
          type="button"
          className="ib plus"
          ref={addIcon}
          aria-label="Add a booking"
          title="Add a booking"
          aria-expanded={field === "add"}
          onClick={() => show(field === "add" ? null : "add")}
        >
          <I.plus />
        </button>
      </div>
      <div className="sift">
        {field === "search" ? (
          <div className="fr" onKeyDown={esc}>
            <input autoFocus className="srch" type="search" aria-label="Search bookings" placeholder="Search bookings" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        ) : null}
        {field === "add" ? (
          <form className="addf" aria-label="Add a booking" onKeyDown={esc} onSubmit={add}>
            <div className="fr">
              <input autoFocus className="srch" aria-label="Name" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
              <select aria-label="Sport" value={lessonSport} onChange={(e) => setLessonSport(e.target.value as Sport)}>
                <option value="ski">Ski</option>
                <option value="snowboard">Snowboard</option>
              </select>
            </div>
            <div className="fr">
              <input
                className="srch"
                type="tel"
                aria-label="WhatsApp number (optional)"
                placeholder="WhatsApp number (optional)"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
              <button type="submit" className="b go" disabled={pending || name.trim() === ""}>
                Add
              </button>
              <button type="button" className="b ghost" onClick={close}>
                Cancel
              </button>
            </div>
          </form>
        ) : null}
        <div className="fr">
          <select aria-label="Sport" className={sport === "all" ? undefined : "set"} value={sport} onChange={(e) => setSport(e.target.value as Filters["sport"])}>
            <option value="all">All sports</option>
            <option value="ski">Ski</option>
            <option value="snowboard">Snowboard</option>
          </select>
          {filters === null ? null : (
            <select
              aria-label="Season"
              className={filters.season === defaultFilters(today!).season ? undefined : "set"}
              value={String(filters.season)}
              onChange={(e) => setSeason(e.target.value === "all" ? "all" : Number(e.target.value))}
            >
              {seasonOptions(all, today!).map((y) => (
                <option key={y} value={y}>
                  Season {y}
                </option>
              ))}
              <option value="all">All seasons</option>
            </select>
          )}
        </div>
      </div>
      {LIST_GROUPS.map((group) => {
        const inGroup = shown.filter((b) => listGroup(b) === group.key);
        if (inGroup.length === 0) return null;
        // A search shows every match, folded or not.
        const closed = q.trim() === "" && (folded[group.key] ?? group.folded);
        return (
          <section key={group.key}>
            <button
              type="button"
              className={group.key === "requests" ? "gh move" : "gh"}
              aria-expanded={!closed}
              onClick={() => setFolded((f) => ({ ...f, [group.key]: !closed }))}
            >
              <span>{group.label}</span>
              <span>{inGroup.length}</span>
            </button>
            {closed ? null : inGroup.map(row)}
          </section>
        );
      })}
      {ready && onInstructor !== undefined && instructors !== undefined ? (
        <InstructorList rows={all} book={instructors} q={q} currency={currency} selected={selectedInstructor} onOpen={onInstructor} rpc={rpc} report={report} refetch={refetch} />
      ) : null}
      {!ready ? <p className="none">Loading...</p> : null}
      {ready && all.length === 0 ? <p className="none">No bookings yet. Tap + to add one.</p> : null}
      {ready && all.length > 0 && shown.length === 0 ? <p className="none">No bookings match.</p> : null}
    </div>
  );
}
