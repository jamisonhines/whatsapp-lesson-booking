// Every change to one booking, shared by its tabs and the facts column. Each
// change builds the new people and lessons with src/lessons.ts and sends them
// whole with the hash of what the page showed, so a change made meanwhile by
// an agent or AI draft is never overwritten.
import { useEffect, useRef, useState } from "react";
import type { Booking } from "../server";
import type { Rpc } from "../app";
import { CHANGED_MEANWHILE, isSafeId } from "../src/booking";
import type { HeadsUpLine } from "../src/headsup";
import { addGuest, landedLesson, partHash, type Part } from "../src/lessons";
import { looksLikeNumber, whatsappDigits } from "../src/whatsapp";
import type { Save } from "./LessonCard";
import type { Rules } from "../src/rules";

const partOf = (b: Booking): Part => ({ guests: b.guests, slots: b.slots, client: b.client, whatsapp: b.whatsapp, past_guests: b.past_guests });

/** What `booking_patch` takes to store these people and lessons. */
const partPatch = (p: Part) => ({ guests: p.guests, slots: p.slots, ...(p.past_guests.length > 0 ? { past_guests: p.past_guests } : {}) });

const UNDO_TOO_LATE = "The booking changed after this, so Undo was not done. Change it on the lesson card.";

/** The last save put a lesson on a date and time that has heads-up lines. `moved`: the lesson existed before. */
export type Landed = { lessonId: string; moved: boolean; lines: HeadsUpLine[]; before: Part; saved: Booking };

/** Null when the save landed no lesson, or all there is to say is that the calendar couldn't be checked. */
function landing(before: Part, saved: Booking): Landed | null {
  const lessonId = landedLesson(before, partOf(saved));
  if (lessonId === null) return null;
  const lines = saved.headsUp[lessonId] ?? [];
  if (!lines.some((l) => l.kind !== "unchecked")) return null;
  return { lessonId, moved: before.slots.some((s) => s.id === lessonId), lines, before, saved };
}

export type BookingEdit = {
  /** The booking as the last save returned it, until the next list read brings the same. */
  cur: Booking;
  /** settings.md's rules (bookings_list): the most people on a lesson, the price table. */
  rules: Rules;
  /** An old-format file or a bad file name: every edit is refused. */
  locked: boolean;
  save: Save;
  addPerson: (text: string, lessonId?: string) => Promise<boolean>;
  /** A person picked from WhatsApp; refused when their number is already on the booking. */
  addPicked: (name: string, whatsapp: string, lessonId?: string) => Promise<boolean>;
  makeLead: (guestId: string) => Promise<boolean>;
  /** The lead's email, for calendar invites; null clears it. */
  saveEmail: (email: string | null) => Promise<boolean>;
  addNote: (note: string) => Promise<boolean>;
  /** Set by the last save when it landed a lesson that has heads-up lines. */
  landed: Landed | null;
  /** Keeps that save: closes the pop-up. */
  keep: () => void;
  /** Puts the people and lessons back as they were before that save. */
  undo: () => Promise<boolean>;
  /** True while that Undo runs: the pop-up waits for it. */
  undoing: boolean;
};

export function useBookingEdit({ row, rules, rpc, report, refetch }: { row: Booking; rules: Rules; rpc: Rpc; report: (e: unknown) => void; refetch: () => void }): BookingEdit {
  // What the last save returned, until the next list read brings the same.
  const [latest, setLatest] = useState<Booking | null>(null);
  useEffect(() => setLatest(null), [row]);
  const cur = latest ?? row;
  const busy = useRef(false);
  // Its own state: the list read that follows a save must not close the pop-up.
  const [landed, setLanded] = useState<Landed | null>(null);

  const [undoing, setUndoing] = useState(false);

  const locked = !isSafeId(cur.id) || cur.legacy;

  /** True, with the reason reported, when a change can't be taken now. */
  const refused = (): boolean => {
    if (locked) {
      report(new Error(cur.legacy ? "This booking is in the old format. Run bb lessons migrate first." : "This file's name must be fixed before it can be changed here."));
      return true;
    }
    if (busy.current) {
      report(new Error("Wait a moment, another change is still saving."));
      return true;
    }
    return false;
  };

  /** One change at a time: `call` returns the saved booking. Ask `refused` first. */
  const run = async (call: () => Promise<unknown>, reword = (cause: unknown) => cause): Promise<boolean> => {
    busy.current = true;
    try {
      setLatest((await call()) as Booking);
      refetch();
      return true;
    } catch (cause) {
      report(reword(cause));
      refetch();
      return false;
    } finally {
      busy.current = false;
    }
  };

  const save: Save = async (op) => {
    if (refused()) return false;
    let next: Part;
    try {
      next = op(partOf(cur));
    } catch (cause) {
      report(cause);
      return false;
    }
    return run(async () => {
      const saved = (await rpc.call("booking_patch", { id: cur.id, patch: partPatch(next), baseHash: partHash(cur) })) as Booking;
      setLanded(landing(partOf(cur), saved));
      return saved;
    });
  };

  const keep = () => setLanded(null);

  /** Never sets `landed`: taking a change back asks nothing. */
  const undo = async (): Promise<boolean> => {
    if (landed === null || refused()) return false;
    const { before, saved } = landed;
    setUndoing(true);
    const done = await run(
      () => rpc.call("booking_patch", { id: saved.id, patch: partPatch(before), baseHash: partHash(saved) }),
      (cause) => (cause instanceof Error && cause.message === CHANGED_MEANWHILE ? new Error(UNDO_TOO_LATE) : cause),
    );
    setUndoing(false);
    setLanded(null);
    return done;
  };

  /** A name, or a number whose name comes from WhatsApp (the number itself when none is found). */
  const addPerson = async (text: string, lessonId?: string): Promise<boolean> => {
    const typed = text.trim();
    if (typed === "") return false;
    let name = typed;
    let whatsapp: string | null = null;
    if (looksLikeNumber(typed)) {
      whatsapp = typed;
      try {
        name = (await rpc.call("name_lookup", { phone: typed })).name ?? typed;
      } catch {
        name = typed;
      }
    }
    return save((p) => addGuest(p, { name, whatsapp }, rules, lessonId));
  };

  const addPicked = async (name: string, whatsapp: string, lessonId?: string): Promise<boolean> => {
    const digits = whatsappDigits(whatsapp);
    if (digits !== null && [cur.whatsapp, ...cur.guests.map((g) => g.whatsapp)].some((n) => whatsappDigits(n) === digits)) {
      report(new Error(`${name} is already on this booking.`));
      return false;
    }
    return save((p) => addGuest(p, { name, whatsapp }, rules, lessonId));
  };

  /** Makes a person the lead: the name the booking shows in the list. Ids and lessons stay. */
  const makeLead = async (guestId: string): Promise<boolean> => !refused() && run(() => rpc.call("lead_set", { id: cur.id, guest: guestId }));

  const saveEmail = async (email: string | null): Promise<boolean> => !refused() && run(() => rpc.call("booking_patch", { id: cur.id, patch: { email } }));

  const addNote = async (note: string): Promise<boolean> => {
    if (note.trim() === "" || busy.current) return false;
    busy.current = true;
    try {
      await rpc.call("booking_note", { id: cur.id, note: note.trim() });
      refetch();
      return true;
    } catch (cause) {
      report(cause);
      return false;
    } finally {
      busy.current = false;
    }
  };

  return { cur, rules, locked, save, addPerson, addPicked, makeLead, saveEmail, addNote, landed, keep, undo, undoing };
}
