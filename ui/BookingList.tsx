// The list, like the Leads page's: Overview first with search and +, two
// dropdowns, then the bookings in groups, Requests on top. Paid and Cancelled start folded.
import { Fragment, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type { Booking } from "../server";
import type { Rpc } from "../app";
import { lessonsText, peopleText, type Sport } from "../src/booking";
import { defaultFilters, filterBookings, handChips, LIST_GROUPS, listGroup, myMove, rowNote, seasonOptions, type Filters, type ListGroup } from "../src/board";
import type { InstructorBook } from "../src/instructors";
import { initials } from "../src/format";
import { money } from "../src/view";
import { GENERAL_AGENT } from "../src/general-agent";
import { RobotIcon } from "./bits";
import { I } from "./icons";
import { usePhoto } from "./usePhoto";
import { InstructorList } from "./InstructorList";
import { PeoplePicker, type Pick as Picked } from "./PeoplePicker";
import { looksLikeNumber } from "../src/whatsapp";

const SPORT_LABEL: Record<Sport, string> = { ski: "Ski", snowboard: "Snowboard" };

const NOBODY: Record<string, number> = {};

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

/** Today's form for a booking by hand, filled from `text`: the number box when it looks like one, else the name. */
function HandForm({
  text,
  onAdd,
  onCancel,
  onKeyDown,
}: {
  text: string;
  onAdd: (client: string, whatsapp: string | null, sport: Sport) => Promise<void>;
  onCancel: () => void;
  onKeyDown: (e: KeyboardEvent) => void;
}) {
  const number = looksLikeNumber(text);
  const [name, setName] = useState(number ? "" : text);
  const [phone, setPhone] = useState(number ? text : "");
  const [lessonSport, setLessonSport] = useState<Sport>("ski");
  const [pending, setPending] = useState(false);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() === "" || pending) return;
    setPending(true);
    try {
      await onAdd(name.trim(), phone.trim() || null, lessonSport);
    } finally {
      setPending(false);
    }
  };

  return (
    <form className="addf" aria-label="Add a booking" onKeyDown={onKeyDown} onSubmit={add}>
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
        <button type="button" className="b ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function BookingList({
  rows,
  today,
  selected,
  onSelect,
  onOverview,
  onInstructor,
  onNewInstructor = onInstructor,
  selectedInstructor = null,
  asked = NOBODY,
  rpc,
  report,
  refetch,
  instructors,
  currency,
}: {
  rows: Booking[] | null;
  today: string | null;
  /** The booking (or the general Agent) shown on the right; null when that is the Overview. */
  selected: string | null;
  onSelect: (id: string) => void;
  onOverview: () => void;
  /** Opens an instructor (the Instructors section under the bookings). */
  onInstructor?: (id: string) => void;
  /** Opens one just added. */
  onNewInstructor?: (id: string) => void;
  /** The instructor whose chat or card is open, or null. */
  selectedInstructor?: string | null;
  /** How many lessons each instructor asks him about, not answered yet. */
  asked?: Record<string, number>;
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
  const searchIcon = useRef<HTMLButtonElement>(null);
  const addIcon = useRef<HTMLButtonElement>(null);

  const show = (f: typeof field) => {
    setField(f);
    setQ("");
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

  const add = async (client: string, whatsapp: string | null, lessonSport: Sport) => {
    try {
      const out = await rpc.call("booking_add", { client, whatsapp, sport: lessonSport });
      // The list first, so the new booking is there when it opens.
      await refetch();
      show(null);
      onSelect(out.id);
    } catch (cause) {
      report(cause);
    }
  };
  /** A chat picked from WhatsApp: a booking (opened) or an instructor (their Commission tab opened). */
  const picked = async (p: Picked) => {
    try {
      if (p.as === "instructor") {
        const out = await rpc.call("instructor_add", { name: p.name, whatsapp: p.whatsapp });
        await refetch();
        show(null);
        onNewInstructor?.(out.id);
      } else {
        await add(p.name, p.whatsapp, p.sport);
      }
    } catch (cause) {
      report(cause);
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
          <span className={myMove(b) ? "st move" : listGroup(b) === "requests" ? "st wait" : "st"}>{rowNote(b)}</span>
        </span>
        <span className="pr2">
          <span className="pl">
            {[b.sports.map((s) => SPORT_LABEL[s]).join(" + "), ...(b.slots.length === 0 ? ["not set yet"] : [peopleText(b.people), lessonsText(b.lessons)])]
              .filter((t) => t !== "")
              .join(" · ")}
            {handChips(b, instructors).map((c) => (
              <Fragment key={`${c.kind}-${c.id}`}>
                {" "}
                <span className={`chip ${c.kind}`}>{c.text}</span>
              </Fragment>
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
        <button type="button" className="ib" aria-label="Agent for all lessons" title="Agent for all lessons" aria-current={selected === GENERAL_AGENT} onClick={() => onSelect(GENERAL_AGENT)}>
          <RobotIcon className="i" />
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
          aria-label="Add someone"
          title="Add a booking or an instructor"
          aria-expanded={field === "add"}
          onClick={() => show(field === "add" ? null : "add")}
        >
          <I.plus />
        </button>
      </div>
      {/* data-keepnav: the search or the picker open holds the strip shown (ui/useHideNav). */}
      <div className="sift navi" data-keepnav={field === null ? undefined : ""}>
        {field === "search" ? (
          <div className="fr" onKeyDown={esc}>
            <input autoFocus className="srch" type="search" aria-label="Search bookings" placeholder="Search bookings" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        ) : null}
        {field === "add" ? (
          <PeoplePicker
            rpc={rpc}
            mode="list"
            onPick={picked}
            byHand={(text) => <HandForm text={text} onAdd={add} onCancel={close} onKeyDown={esc} />}
            onOpenBooking={(id) => {
              show(null);
              onSelect(id);
            }}
            onClose={close}
          />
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
              className={`gh ${group.key}`}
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
        <InstructorList rows={all} book={instructors} q={q} currency={currency} selected={selectedInstructor} asked={asked} onOpen={onInstructor} onAdded={onNewInstructor ?? onInstructor} rpc={rpc} report={report} refetch={refetch} />
      ) : null}
      {!ready ? <p className="none">Loading...</p> : null}
      {ready && all.length === 0 ? <p className="none">No bookings yet. Tap + to add one.</p> : null}
      {ready && all.length > 0 && shown.length === 0 ? <p className="none">No bookings match.</p> : null}
    </div>
  );
}
