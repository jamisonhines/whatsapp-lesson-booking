// When another instructor looks open: their busy times in Google against the lesson starts in
// settings.md. "Looks", since a day off they marked free can't be seen. The page uses this too.
// Pure: no files, no Google.
import type { Rules } from "./rules";
import { same } from "./same-address";
import type { Span } from "./share-types";
import { addDays, wallToUtc } from "./tz";

/** `from` to `to`: the days that were read, both ends in. `open` is by date, then start. */
export type TheirTimes = {
  state: "ok" | "not-shared" | "unchecked";
  open: { date: string; start: string }[];
  from: string;
  to: string;
  /** The calendar their own Lessons made, when that was found and read by itself. */
  found?: { id: string; name: string };
  /** More than one calendar in his list may be theirs: he has to say which, so none is read. */
  several?: true;
};

/** A calendar in his Google list that another instructor's Lessons made. `owner`: whose it is, in small letters; null when Google doesn't say. */
export type MadeByLessons = { id: string; name: string; owner: string | null };
type Card = { id: string; name: string; google: string | null; their_calendar: string | null };
/** `calendar`: the one to read, null when none may be. `found`: it was picked by itself. `offer`: one that looks like theirs, for him to say. */
export type Picked = { calendar: string | null; found: { id: string; name: string } | null; offer: { id: string; name: string } | null; several: boolean; unsure: boolean };
/** The calendar found for a card before, for the address it had then. */
export type FoundBefore = { google: string; id: string; name: string };

const plain = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
/** "Nino" is "Nino Beridze"; two whole names must be the same. */
function sameName(a: string, b: string): boolean {
  const [x, y] = [plain(a), plain(b)];
  if (x === "" || y === "") return false;
  return x === y || (!x.includes(" ") && y.split(" ")[0] === x) || (!y.includes(" ") && x.split(" ")[0] === y);
}

/**
 * Which calendar an instructor's times come from: the one picked on the card; else the one their own Lessons
 * made; else their Google address. While one may be theirs and nobody has said so, none: their main calendar
 * would show days off as open. `made` null: the list couldn't be read, so that can't be told either. One found
 * `before` stays theirs when it leaves the list, or the main calendar would take its place unseen.
 */
export function pickCalendar(card: Card, cards: Card[], made: MadeByLessons[] | null, before?: FoundBefore): Picked {
  const read = (calendar: string | null): Picked => ({ calendar, found: null, offer: null, several: false, unsure: false });
  if (card.their_calendar !== null) return read(card.their_calendar);
  const own = (made ?? []).filter((m) => same(m.owner, card.google));
  if (own.length === 1) return { ...read(own[0]!.id), found: { id: own[0]!.id, name: own[0]!.name } };
  if (own.length === 0 && before !== undefined && same(before.google, card.google)) return { ...read(before.id), found: { id: before.id, name: before.name } };
  if (made === null) return { ...read(null), unsure: card.google !== null };
  const others = cards.filter((c) => c.id !== card.id);
  const free = made.filter((m) => !others.some((c) => c.their_calendar === m.id || same(c.google, m.owner)));
  const maybe = own.length > 1 ? own : free.filter((m) => sameName(m.name.slice(0, m.name.lastIndexOf(":")), card.name));
  if (maybe.length === 0) return read(card.google);
  return { ...read(null), offer: maybe.length === 1 ? { id: maybe[0]!.id, name: maybe[0]!.name } : null, several: maybe.length > 1 };
}

/** Each start from `from` to `to` (both in) whose whole lesson is free of `busy`. Starts already begun at `now` (ISO) are left out. */
export function openStarts(busy: Span[], rules: Rules, timeZone: string, from: string, to: string, now: string): { date: string; start: string }[] {
  const taken = busy.map((s) => ({ begins: Date.parse(s.startUtc), ends: Date.parse(s.endUtc) }));
  const out: { date: string; start: string }[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    for (const start of rules.starts) {
      const begins = Date.parse(wallToUtc(date, start, timeZone));
      const ends = begins + rules.lessonMinutes * 60_000;
      // Asked this way round, a busy time that can't be read (NaN) leaves nothing open.
      if (begins > Date.parse(now) && taken.every((t) => t.ends <= begins || t.begins >= ends)) out.push({ date, start });
    }
  }
  return out;
}

/**
 * "open", "taken", or null when it can't be told: nothing is known, the date is outside the days read, or
 * `start` isn't one of the `starts`. Without `starts`, only one that is open on some day counts as a start.
 */
export function lookAt(t: TheirTimes | undefined, date: string | null, start: string | null, starts?: string[]): "open" | "taken" | null {
  if (t === undefined || t.state !== "ok" || date === null || start === null || date < t.from || date > t.to) return null;
  if (t.open.some((o) => o.date === date && o.start === start)) return "open";
  const known = starts?.includes(start) ?? t.open.some((o) => o.start === start);
  return known ? "taken" : null;
}

/** Each lesson start on a day: open or taken; none on a day that wasn't read. */
export function dayLooks(t: TheirTimes | undefined, date: string, starts: string[]): { start: string; look: "open" | "taken" }[] {
  return starts.flatMap((start) => {
    const look = lookAt(t, date, start, starts);
    return look === null ? [] : [{ start, look }];
  });
}
