// What sharing remembers, and how Google's list of people is read against it. Only readRecord and
// writeRecord touch a file: sharing.json, in the plugin's own data folder.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeWhole } from "./auto/state";
import type { AclRule } from "./gws-share";
import { same } from "./same-address";

/** `me`: his main address when the calendar was made, null while not known. */
export type SharedCalendar = { id: string; name: string; account: string; me: string | null };
/**
 * `rule` is "" from just before Google is asked to add them until its list shows them. Until then `before`
 * holds the ids that were on the list already, unless Google said no: a new one can only be theirs.
 * `unsure`: more than one was new, so none that is left is ever taken as theirs by being new alone.
 */
export type SharedWith = { instructor: string; name: string; email: string; rule: string; at: string; before?: string[]; unsure?: boolean };
/**
 * A calendar of the app besides the recorded one: the account folder it was seen from, its id (null: there
 * were two), and who was signed in there. The names differ from the calendar's, for `remains`.
 */
export type Elsewhere = { folder: string; calendar: string | null; login: string | null };
/**
 * A calendar shown before another was picked: the app's blocks and words are still to come off. `was`: its
 * id, `called`: its name, `from`: its account folder. The names differ from the calendar's, for `remains`.
 */
export type Leaving = { was: string; called: string; from: string };
/**
 * `looked`: the account folder last looked in for the app's calendar. With no calendar, it says nothing of
 * another account.
 */
export type ShareRecord = { calendar: SharedCalendar | null; looked: string | null; daysOffSeen: boolean; people: SharedWith[]; elsewhere?: Elsewhere[]; leaving?: Leaving[] };

// ---- The file ----

const recordPath = (ownData: string) => join(ownData, "sharing.json");

/** What a damaged file still says of the calendars. */
export type Remains = { id: string | null; account: string | null; me: string | null; elsewhere: Elsewhere[] };
function remains(text: string): Remains {
  // Only the calendar has the names asked for in the whole text.
  const value = (key: string, part = text): string | null => {
    const found = new RegExp(`"${key}"\\s*:\\s*("(?:[^"\\\\\\n]|\\\\.)+")`).exec(part);
    try {
      return found && (JSON.parse(found[1]!) as string);
    } catch {
      return null;
    }
  };
  const elsewhere = text.split(/(?="folder"\s*:)/).flatMap((part): Elsewhere[] => {
    const folder = part.startsWith('"folder"') ? value("folder", part) : null;
    return folder === null ? [] : [{ folder, calendar: value("calendar", part), login: value("login", part) }];
  });
  return { id: value("id"), account: value("account"), me: value("me"), elsewhere };
}

/** There is a sharing.json, but its text is no record. */
export class DamagedRecord extends Error {
  constructor(readonly remains: Remains) {
    super("sharing.json can't be read.");
  }
}

function isRecord(raw: unknown): raw is ShareRecord {
  if (typeof raw !== "object" || raw === null) return false;
  const r = raw as Partial<ShareRecord>;
  const texts = (o: unknown, keys: string[]) => typeof o === "object" && o !== null && keys.every((k) => typeof (o as Record<string, unknown>)[k] === "string");
  const cal = r.calendar;
  const calendarOk = cal === null || (texts(cal, ["id", "name", "account"]) && (cal?.me === null || typeof cal?.me === "string"));
  const ids = (list: unknown) => list === undefined || (Array.isArray(list) && list.every((id) => typeof id === "string"));
  const textOrNull = (v: unknown) => v === null || typeof v === "string";
  const elsewhereOk = r.elsewhere === undefined || (Array.isArray(r.elsewhere) && r.elsewhere.every((e) => texts(e, ["folder"]) && textOrNull(e.calendar) && textOrNull(e.login)));
  const leavingOk = r.leaving === undefined || (Array.isArray(r.leaving) && r.leaving.every((l) => texts(l, ["was", "called", "from"])));
  const lookedOk = r.looked === undefined || r.looked === null || typeof r.looked === "string";
  return calendarOk && lookedOk && elsewhereOk && leavingOk && typeof r.daysOffSeen === "boolean" && Array.isArray(r.people) && r.people.every((p) => texts(p, ["instructor", "name", "email", "rule", "at"]) && ids(p.before) && (p.unsure === undefined || typeof p.unsure === "boolean"));
}

/** Null: no file. A damaged one throws DamagedRecord. Neither means nobody is shared with. */
export async function readRecord(ownData: string): Promise<ShareRecord | null> {
  let text: string;
  try {
    text = await readFile(recordPath(ownData), "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    // The file may be good: this must not read as damaged, or it would be replaced.
    throw new Error("sharing.json can't be opened.");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // JSON.parse quotes the text in its own words, and that holds addresses.
    raw = null;
  }
  if (!isRecord(raw)) throw new DamagedRecord(remains(text));
  return { ...raw, looked: raw.looked ?? null };
}

/** Replaces the record, private (600). */
export const writeRecord = (ownData: string, r: ShareRecord): Promise<void> => writeWhole(recordPath(ownData), JSON.stringify(r, null, 2));

// ---- Google's list ----

/** Everyone but him. With his address not known, a single owner can only be him. */
export function notHim(rules: AclRule[], me: string | null, calendarId: string): AclRule[] {
  const rest = rules.filter((r) => r.role !== "owner" || !same(r.who, calendarId));
  const alone = rest.filter((r) => r.role === "owner").length === 1;
  return rest.filter((r) => r.role !== "owner" || (me === null ? !alone : !same(r.who, me)));
}

/** What belongs to everyone but one instructor: their addresses, and the rules recorded for them. */
export type Elses = { addresses: (string | null)[]; rules: string[] };
export function elsesOf(people: SharedWith[], cards: { id: string; google: string | null }[], instructor: string | undefined): Elses {
  const others = people.filter((p) => p.instructor !== instructor);
  return {
    addresses: [...others.map((p) => p.email), ...cards.filter((i) => i.id !== instructor).map((i) => i.google)],
    rules: others.map((p) => p.rule),
  };
}
const NO_ELSES: Elses = { addresses: [], rules: [] };

/**
 * The rules of one person: by what was recorded for them, and by the address on their card. When neither
 * finds any after an insert Google never answered, the one that is new on the list is theirs, unless it
 * is someone else's (`elses`).
 */
export function rulesOf(rules: AclRule[], person: SharedWith | undefined, card: string | null, elses: Elses = NO_ELSES): AclRule[] {
  const byId = rules.filter((r) => r.id === person?.rule);
  const found = [...byId, ...rules.filter((r) => !byId.includes(r) && (same(r.who, person?.email ?? null) || same(r.who, card)))];
  if (found.length > 0) return found;
  const fresh = newSince(rules, person, elses);
  return fresh.length === 1 && !person?.unsure ? fresh : [];
}

/** What came on the list since an insert Google never answered, and isn't known to be someone else's. */
function newSince(rules: AclRule[], person: SharedWith | undefined, elses: Elses): AclRule[] {
  const before = person?.rule === "" ? person.before : undefined;
  return before === undefined ? [] : rules.filter((r) => !isWide(r) && !before.includes(r.id) && !elses.rules.includes(r.id) && !elses.addresses.some((e) => same(r.who, e)));
}

/** A new rule may be theirs, but which one isn't known. */
export const isLost = (rules: AclRule[], person: SharedWith | undefined, card: string | null, elses: Elses): boolean => rulesOf(rules, person, card, elses).length === 0 && newSince(rules, person, elses).length > 0;

/** More than one person, or someone who can do more than read it. Free/busy only is less than Lessons gives: no Open blocks. */
export const isWide = (r: AclRule) => r.scope !== "user" || (r.role !== "reader" && r.role !== "freeBusyReader");
export const whoIs = (r: AclRule) => r.who ?? "Anyone";

/** The rule to show for someone recorded: Google's own id, or the one it gives an address when none is known yet. */
export const shownRule = (p: SharedWith): string => p.rule || `user:${p.email}`;

// ---- Off, or not known ----

export const CANT_CHECK = "Can't check with Google right now.";
export const OTHER_LOGIN = "Lessons is signed in to another Google account than the one that shares your times.";
export const TWO_ACCOUNTS = "Lessons shares your times from two Google accounts. Ask Claude to look.";
export const LOST = 'Google\'s answer got lost. Check "Also on your shared times".';
export const OFF_FIRST = "Turn sharing off first.";
export const NO_ACCOUNT = "Set up your Google Calendar first.";

/** All that says whether someone who wasn't found on the recorded calendar's list may still see his times. */
export type Standing = {
  /** The recorded calendar's account, null when none is recorded. */
  recorded: string | null;
  /** The account in the settings now: null when none is set, undefined when they can't be read. */
  account: string | null | undefined;
  /** The account the settings named last since the plugin started, for when they name none now. */
  lastNamed: string | null;
  /** The account last looked in since the plugin started where the app has no calendar (other than the recorded one). */
  empty: string | null;
  /** The accounts the app's other calendars were found in, one for each; not the recorded calendar seen from another one. */
  found: readonly string[];
  /** The last look, if it failed. */
  failed: { account: string; why: string } | null;
  /** Why the recorded calendar's list can't be read, null when it was. */
  unread: string | null;
  /** On that list is a new rule that may be theirs. */
  lost: boolean;
  /** They were just taken off that list. That must not wait for the settings, so `account` is not asked. */
  removed: boolean;
};

/**
 * The only place that decides "off". Null: certain that they are on no list the app could have made.
 * Else why it isn't, and in `look` whether looking in the settings' account can settle it.
 */
export function doubtOf(s: Standing): { why: string; look: boolean } | null {
  if (s.recorded !== null && s.unread !== null) return { why: s.unread, look: false };
  if (s.lost) return { why: LOST, look: false };
  const { recorded, account } = s;
  const known = typeof account === "string";
  // One found in the settings' own account is taken back by the next look, when none is recorded. Looked in
  // and not taken back: another login is there now.
  const elsewhere = s.found.some((a) => recorded !== null || a !== account || s.empty === account);
  const look = known && account !== recorded && account !== s.empty && (recorded === null || !s.found.includes(account));
  if (recorded !== null && elsewhere) return { why: TWO_ACCOUNTS, look };
  if (s.removed) return null;
  // Settings that can't be read now, but were since the start: the account they named then is settled or not.
  if (recorded !== null && !known && s.lastNamed !== null && (s.lastNamed === recorded || s.lastNamed === s.empty)) return null;
  if (account === null) return { why: NO_ACCOUNT, look };
  if (known && elsewhere) return { why: OTHER_LOGIN, look };
  if (known && !look) return null;
  return { why: known && s.failed?.account === account ? s.failed.why : CANT_CHECK, look };
}
