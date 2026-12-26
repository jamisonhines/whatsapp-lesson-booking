// One person on the booking. Tapped, it opens in place: name, WhatsApp
// number, riding level, the lead's email, and (for anyone but the lead) Make
// lead and Take off.
import { useState } from "react";
import { LEVELS, type Guest, type Level } from "../src/booking";
import { EMAIL_SHAPE } from "../src/email-find";
import { removeGuest, updateGuest } from "../src/lessons";
import { waLink } from "../src/wa-link";
import { LEVEL_LABEL } from "../src/view";
import type { Rpc } from "../app";
import { Avatar } from "./bits";
import { usePhoto } from "./usePhoto";
import type { Save } from "./LessonCard";
import { SELECT_CLASS } from "./SelectBox";
import { cn } from "@/lib/utils";

/** The booking's email (the lead's), and how it is saved. */
type Email = { value: string | null; save: (email: string | null) => Promise<boolean> };

const FIELD = "flex flex-col gap-1 text-xs text-muted-foreground";
const INPUT = "h-10 rounded-lg border border-border bg-background px-2.5 text-base text-foreground sm:text-sm";

function Form({ guest, isClient, save, email, onClose, onMakeLead }: { guest: Guest; isClient: boolean; save: Save; email?: Email; onClose: () => void; onMakeLead?: () => void }) {
  // The person as the form opened: Save compares against this, not against a newer copy.
  const [g] = useState(guest);
  const [name, setName] = useState(g.name);
  const [whatsapp, setWhatsapp] = useState(g.whatsapp ?? "");
  const [level, setLevel] = useState<string>(g.level ?? "");
  const [was] = useState(email?.value ?? "");
  const [address, setAddress] = useState(was);
  const [badAddress, setBadAddress] = useState(false);
  const first = g.name.split(/\s+/)[0];
  return (
    <form
      aria-label={`Edit ${g.name}`}
      className="pcf flex flex-col gap-2 px-3 pb-3 pt-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const typed = address.trim();
        const emailChanged = email !== undefined && typed !== was;
        // Checked before anything is saved, so the form stays as typed.
        if (emailChanged && typed !== "" && !EMAIL_SHAPE.test(typed)) {
          setBadAddress(true);
          return;
        }
        // Only what was changed in this form: a field changed meanwhile elsewhere (an agent) is kept.
        const change: Parameters<typeof updateGuest>[2] = {};
        if (name !== g.name) change.name = name;
        if (whatsapp !== (g.whatsapp ?? "")) change.whatsapp = whatsapp.trim() === "" ? null : whatsapp;
        if (level !== (g.level ?? "")) change.level = level === "" ? null : (level as Level);
        let ok = Object.keys(change).length === 0 ? true : await save((p) => updateGuest(p, g.id, change));
        if (ok && emailChanged) ok = await email.save(typed === "" ? null : typed);
        if (ok) onClose();
      }}
    >
      <label className={FIELD}>
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={INPUT} />
      </label>
      <label className={FIELD}>
        WhatsApp number
        <input value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} inputMode="tel" placeholder="with country code, e.g. +44..." maxLength={120} className={INPUT} />
      </label>
      {email === undefined ? null : (
        <label className={FIELD}>
          Email
          <input
            value={address}
            onChange={(e) => {
              setAddress(e.target.value);
              setBadAddress(false);
            }}
            inputMode="email"
            placeholder="for calendar invites"
            maxLength={120}
            className={INPUT}
          />
        </label>
      )}
      {badAddress ? (
        <p role="alert" className="cerr">
          That doesn't look like an email address.
        </p>
      ) : null}
      <label className={FIELD}>
        Level
        <span className="relative block">
          <select value={level} onChange={(e) => setLevel(e.target.value)} className={cn(SELECT_CLASS, "h-10")}>
            <option value="">Not known yet</option>
            {LEVELS.map((l) => (
              <option key={l} value={l}>
                {LEVEL_LABEL[l]}
              </option>
            ))}
          </select>
        </span>
      </label>
      <div className="flex gap-2">
        <button type="button" onClick={onClose} className="h-10 flex-1 rounded-full border border-border text-sm font-semibold">
          Cancel
        </button>
        <button type="submit" className="h-10 flex-1 rounded-full bg-foreground text-sm font-semibold text-background">
          Save
        </button>
      </div>
      {isClient ? null : (
        <div className="flex items-center justify-between gap-2">
          <button type="button" onClick={() => void save((p) => removeGuest(p, g.id))} className="min-h-10 text-sm text-red-600 dark:text-red-400">
            Take off {first}
          </button>
          {onMakeLead === undefined ? null : (
            <button type="button" onClick={onMakeLead} className="min-h-10 shrink-0 rounded-full border border-border bg-background px-4 text-sm font-semibold">
              Make lead
            </button>
          )}
        </div>
      )}
    </form>
  );
}

export function PersonCard({
  guest: g,
  isClient,
  lessons,
  open,
  onToggle,
  save,
  email,
  rpc,
  showLead = false,
  onMakeLead,
}: {
  guest: Guest;
  /** The lead: the first person, whose name the booking shows in the list. */
  isClient: boolean;
  lessons: number;
  open: boolean;
  onToggle: () => void;
  save: Save;
  /** Given for the lead only. */
  email?: Email;
  rpc?: Rpc;
  /** Tag the lead "Lead" (when there is more than one person). */
  showLead?: boolean;
  onMakeLead?: () => void;
}) {
  const photo = usePhoto(rpc, g.whatsapp);
  const link = waLink(g.whatsapp);
  return (
    <div className={cn("pc", open && "open")}>
      <div className="flex items-center gap-2 pr-3">
        <button type="button" aria-expanded={open} onClick={onToggle} className="flex min-w-0 flex-1 items-center gap-2.5 py-2.5 pl-3 text-left hover:bg-secondary">
          <Avatar name={g.name} size="sm" src={photo} />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate font-semibold">{g.name}</span>
              {isClient && showLead ? <span className="shrink-0 rounded-full bg-primary/15 px-1.5 text-[11px] font-bold text-primary">Lead</span> : null}
              {g.level === null ? null : <span className="shrink-0 rounded-full bg-muted px-1.5 text-[11px] text-muted-foreground">{LEVEL_LABEL[g.level]}</span>}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {g.whatsapp ?? "no WhatsApp number"} · {lessons} {lessons === 1 ? "lesson" : "lessons"}
            </span>
          </span>
        </button>
        {link === null ? null : (
          <a href={link} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp ${g.name}`} className="grid size-9 shrink-0 place-items-center rounded-full border border-border text-emerald-600 dark:text-emerald-400">
            <svg aria-hidden viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 12a8 8 0 0 1-11.8 7L3 21l2-6A8 8 0 1 1 21 12z" />
            </svg>
          </a>
        )}
      </div>
      {open ? <Form guest={g} isClient={isClient} save={save} email={email} onClose={onToggle} onMakeLead={onMakeLead} /> : null}
    </div>
  );
}
