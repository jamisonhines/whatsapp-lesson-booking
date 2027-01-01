// The people found in WhatsApp on every Mac: one row per phone, the note about Macs
// that could not be read, search, the merged list kept in memory, and the tags from the
// bookings and instructors. No I/O.

import type { Booking } from "./booking";
import { SEARCH_MAX, type PeopleRead, type PersonRow, type SearchRead, type SearchRow } from "./chat";
import type { Instructor } from "./instructors";
import type { NameKind } from "./people-names";
import { whatsappDigits } from "./whatsapp";

export type Person = PersonRow;
/** One Mac's answer. `mac` is its name from the plugin setting ("Air"). */
export type MacPeople = { mac: string; read: PeopleRead | null; error: string | null };

const KIND_RANK: Record<NameKind, number> = { saved: 2, push: 1, number: 0 };

/** Newest first, no date last. The dates are all the same ISO format, so text order is time order. */
function newer(a: string | null, b: string | null): number {
  const x = a ?? "";
  const y = b ?? "";
  return x === y ? 0 : x > y ? -1 : 1;
}

const byNewest = (a: Person, b: Person) => newer(a.lastAt, b.lastAt);

/** Joins by phone: the newest date any Mac has, and the best name (a tie goes to the newer copy). */
export function mergePeople(reads: MacPeople[]): Person[] {
  const found = new Map<string, Person[]>();
  for (const { read } of reads) {
    for (const row of read?.people ?? []) {
      const rows = found.get(row.phone);
      if (rows) rows.push(row);
      else found.set(row.phone, [row]);
    }
  }
  return Array.from(found.values(), (rows) => {
    const best = [...rows].sort((a, b) => KIND_RANK[b.nameKind] - KIND_RANK[a.nameKind] || byNewest(a, b))[0];
    const lastAt = [...rows].sort(byNewest)[0].lastAt;
    return { ...best, lastAt };
  }).sort(byNewest);
}

/** The Macs' searches as one: a number once, with the most hits any Mac has (they hold the same chats). `dropped`: left out past SEARCH_MAX. */
export function mergeSearch(reads: { mac: string; read: SearchRead | null; error: string | null }[]): { people: SearchRow[]; dropped: number } {
  const rows = reads.flatMap((r) => r.read?.people ?? []);
  const people = mergePeople(reads).map((p) => ({ ...p, hits: Math.max(...rows.filter((r) => r.phone === p.phone).map((r) => r.hits)) }));
  return { people: people.slice(0, SEARCH_MAX), dropped: Math.max(0, people.length - SEARCH_MAX, ...reads.map((r) => r.read?.dropped ?? 0)) };
}

const theMacs = (reads: MacPeople[], joint: string) => reads.map((r) => `the ${r.mac}`).join(joint);

/** The line about Macs that could not be read, or null when all were. */
export function readNote(reads: MacPeople[]): string | null {
  const failed = reads.filter((r) => !r.read);
  if (failed.length === 0) return null;
  const ok = reads.filter((r) => r.read);
  if (ok.length === 0) return `Couldn't read WhatsApp on ${theMacs(failed, " or ")} (${failed[0].error ?? "no answer"}).`;
  return `Only ${theMacs(ok, " and ")}'s chats are shown (${theMacs(failed, " and ")} couldn't be read).`;
}

/** Text as search compares it: no accents, lower case. */
export function fold(s: string): string {
  return s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

const wordsOf = (s: string) => fold(s).split(/\s+/).filter(Boolean);

/** Names that start with the first typed word, then other names, then numbers. */
export function findPeople(people: Person[], q: string, limit = 20): Person[] {
  const typed = wordsOf(q);
  const newest = [...people].sort(byNewest);
  if (typed.length === 0) return newest.slice(0, Math.min(12, limit));
  const compact = q.replace(/[\s+()-]/g, "");
  const digits = /^\d{3,}$/.test(compact) ? compact : null;
  const first: Person[] = [];
  const other: Person[] = [];
  const number: Person[] = [];
  for (const person of newest) {
    const words = wordsOf(person.name ?? "");
    if (typed.every((t) => words.some((w) => w.startsWith(t)))) (words[0].startsWith(typed[0]) ? first : other).push(person);
    else if (digits && person.phone.includes(digits)) number.push(person);
  }
  return [...first, ...other, ...number].slice(0, limit);
}

type Listed = { people: Person[]; note: string | null; counts: { mac: string; rows: number; error: boolean }[] };

/** The merged list, kept in memory for a short time so typing does not read the Macs again. */
export class PeopleList {
  private kept: { key: string; at: number; list: Listed } | null = null;
  private expiry: ReturnType<typeof setTimeout> | null = null;
  private flight: { key: string; list: Promise<Listed>; stale: boolean } | null = null;

  constructor(
    private readonly read: () => Promise<MacPeople[]>,
    private readonly now: () => number,
    private readonly ttlMs = 120_000,
  ) {}

  /** `key` is the readMacs setting text: a changed setting reads again. */
  get(key: string): Promise<Listed> {
    // An expired list, or one for another setting, is let go before anything is read.
    if (this.kept && (this.kept.key !== key || this.now() - this.kept.at >= this.ttlMs)) this.release();
    if (this.flight?.key === key && !this.flight.stale) return this.flight.list;
    if (!this.flight && this.kept) return Promise.resolve(this.kept.list);
    // One read at a time: a new key, or a get after a drop, starts after the one running now.
    const before: Promise<unknown> = this.flight?.list.catch(() => {}) ?? Promise.resolve();
    const flight = { key, stale: false, list: before.then(() => this.read()).then((reads) => {
      const list: Listed = {
        people: mergePeople(reads),
        note: readNote(reads),
        counts: reads.map((r) => ({ mac: r.mac, rows: r.read?.people.length ?? 0, error: !r.read })),
      };
      // Not kept after a drop or a newer key, or when no Mac could be read.
      if (this.flight === flight && !flight.stale && reads.some((r) => r.read)) this.keep(key, list);
      return list;
    }).finally(() => {
      if (this.flight === flight) this.flight = null;
    }) };
    this.flight = flight;
    return flight.list;
  }

  /** Keeps the list, and lets it go after ttlMs even if nobody asks again. */
  private keep(key: string, list: Listed): void {
    this.release();
    this.kept = { key, at: this.now(), list };
    this.expiry = setTimeout(() => this.release(), this.ttlMs);
    // The timer never keeps the server running.
    this.expiry.unref?.();
  }

  private release(): void {
    if (this.expiry !== null) clearTimeout(this.expiry);
    this.expiry = null;
    this.kept = null;
  }

  drop(): void {
    this.release();
    // The running read stays known, so the next get waits for it before reading again.
    if (this.flight) this.flight.stale = true;
  }
}

/** A person as the people picker shows them, tagged against the bookings and instructors as they are now. */
export type FoundPerson = {
  name: string | null;
  nameKind: NameKind;
  /** "+" and the digits. */
  phone: string;
  lastAt: string | null;
  /** At most 3, newest lesson first. */
  bookings: { id: string; client: string }[];
  instructor: { id: string; name: string } | null;
  /** On the booking the picker is open on now (a person on it, not a past one). */
  onThis: boolean;
};

/** How many bookings a person shows. */
const BOOKINGS_SHOWN = 3;

const digitsOf = (numbers: (string | null)[]) => new Set(numbers.map(whatsappDigits).filter((d): d is string => d !== null));
const latestLesson = (b: Booking) => b.slots.reduce<string | null>((max, l) => (l.date !== null && (max === null || l.date > max) ? l.date : max), null);

/** Each person with the bookings they are on and the instructor with their number (samples left out), and whether they are on `thisBooking`. */
export function tagPeople(people: Person[], bookings: Booking[], instructors: Instructor[], thisBooking?: string): FoundPerson[] {
  const real = bookings
    .filter((b) => !b.sample)
    .map((b) => ({ b, latest: latestLesson(b), numbers: digitsOf([b.whatsapp, ...b.guests.map((g) => g.whatsapp), ...b.past_guests.map((g) => g.whatsapp)]) }))
    .sort((x, y) => newer(x.latest, y.latest) || x.b.id.localeCompare(y.b.id));
  const here = bookings.find((b) => b.id === thisBooking);
  const onThis = here === undefined ? new Set<string>() : digitsOf([here.whatsapp, ...here.guests.map((g) => g.whatsapp)]);
  return people.map((p) => {
    const teacher = instructors.find((i) => !i.sample && whatsappDigits(i.whatsapp) === p.phone);
    return {
      name: p.name,
      nameKind: p.nameKind,
      phone: `+${p.phone}`,
      lastAt: p.lastAt,
      bookings: real
        .filter((r) => r.numbers.has(p.phone))
        .slice(0, BOOKINGS_SHOWN)
        .map(({ b }) => ({ id: b.id, client: b.client })),
      instructor: teacher === undefined ? null : { id: teacher.id, name: teacher.name },
      onThis: onThis.has(p.phone),
    };
  });
}
