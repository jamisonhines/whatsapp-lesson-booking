// Who can see when this instructor is open: turning it on and off per person, and keeping the shared
// calendar's Open and Taken blocks right. Google's own list of people is the truth. sharing.json, in the plugin's
// data folder, only remembers who was switched on and which calendar it is.
//
// Nobody may stay shared with unseen, so a doubt never reads as "off": a list that can't be read is
// "can't check", and whoever is on it without a card is listed with the rest.
//
// Every change runs one at a time, in a queue of its own. Turning off goes first, also in the middle of a fill.
import { CalendarError } from "./gws-calendar";
import { NEEDS_OK, NeedsPermission, TwoCalendars, type AclRule, type OwnCalendar, type ShareConnector } from "./gws-share";
import { CANT_CHECK, DamagedRecord, doubtOf, elsesOf, isLost, isWide, LOST, NO_ACCOUNT, notHim, OFF_FIRST, OTHER_LOGIN, readRecord, rulesOf, shownRule, whoIs, writeRecord, type Elsewhere, type SharedCalendar, type SharedWith, type ShareRecord, type Standing } from "./share-record";
import { same } from "./same-address";
import { CALENDAR_GONE, RELOADING } from "./settings-view";
import { planShare, SHARE_FAR_DAYS } from "./share-times";
import type { Span } from "./share-types";
import { addDays, utcToWall, wallToUtc } from "./tz";

/** What sharing needs of an instructor. */
export type SharePerson = { id: string; name: string; sample: boolean; google: string | null };
/** `open`: the starts that are free, used only when `complete`. That false: something that closes a time couldn't be read, and `why`. `daysOffThere`: days-off.md was there. */
export type Taken = { spans: Span[]; open: Span[]; complete: boolean; why: string | null; daysOffThere: boolean };
export type PersonShare = { state: "off" | "starting" | "on" | "cant-check"; why: string | null };
export type ShareView = { people: Record<string, PersonShare>; others: { rule: string; who: string; wide: boolean }[]; old: string | null; needsOk: boolean; /** Google's list isn't here: nobody on it says nothing. */ unread?: true };
export type { ShareRecord } from "./share-record";
type Who = { account: string | null; name: string | null; timeZone: string; me: string | null };

/** What the shared calendar is called when it is made. */
export const sharedName = (name: string | null) => (name === null ? "Open or taken" : `${name}: open or taken`);

/** The calendars he owns, for the drop-down; `why`: that one can't be picked. `fresh`: the name of a new one, null when he has one with that name. */
export type ShareChoices = { list: { id: string; name: string; why: string | null }[]; fresh: string | null };
/** `left`: the name of the one shown before, null when there was none. `same`: it was shown already. */
export type SharePicked = { id: string; name: string; left: string | null; same?: true };

const NO_RECORD = "sharing.json is gone. Try again.";
/** Its words may be changed on calendars the app made with the OK sharing needs, on his own only with one more. */
const ONE_MORE_OK = "Google needs one more OK before you can pick a calendar you made yourself. Ask Claude to set up sharing.";
const GONE = "The shared calendar is gone from Google. Try again.";
/** So many calendars are asked about at a time. */
const ASK_AT_ONCE = 4;
/** How far back the app's blocks are taken out of a calendar no longer shown. */
const LEFT_BACK_DAYS = 400;
const RULES_KEPT_MS = 60_000;
/** After this many changes in a row with no answer from Google, the rest would only wait too. So many refused
 * Open blocks in a row end it as well: that is Google saying "too many", and there can be 180. */
const MOST_UNANSWERED = 3;

/** The work was cancelled, or the plugin stopped: nothing went wrong and nothing is said. */
class Halted extends Error {}
/** It can't be known who is shared with, and its words say why. */
class NotSure extends Error {}

export function makeShare(deps: {
  ownData: string;
  connector: (account: string) => ShareConnector;
  /** `me`: his main address, from the calendar list. */
  who: () => Promise<Who>;
  taken: () => Promise<Taken>;
  instructors: () => Promise<SharePerson[]>;
  /** What settings.md uses a calendar for, null for nothing. Throws when that can't be read. */
  used: () => Promise<(c: OwnCalendar) => string | null>;
  now: () => Date;
  changed: () => void;
  warn: (line: string) => void;
  stopped: () => boolean;
  /** A newer run of tick() waits outside: what is read now is about to be read again. */
  due?: () => boolean;
}): {
  view(): Promise<ShareView>;
  on(instructorId: string): Promise<void>;
  off(t: { instructor: string } | { rule: string }): Promise<void>;
  tick(): Promise<void>;
  choices(): Promise<ShareChoices>;
  /** Shows another calendar from now on, null: a new one. Never shares: it refuses while anyone is on the one before. The next tick() fills it. */
  pick(id: string | null): Promise<SharePicked>;
  calendarId(): Promise<string | null>;
  /** The shared calendar as last known, null when there is none yet. Throws when sharing.json can't be read. */
  calendar(): Promise<{ id: string; name: string } | null>;
  daysOffSeen(): Promise<boolean>;
  /** True: no calendar of the app is known, here or in another account. Throws when sharing.json can't be read. */
  noneKnown(): Promise<boolean>;
} {
  type Attempt = { cancelled: boolean };
  /** Who is being set up now. */
  const starting = new Map<string, Attempt>();
  /** Why the last try to turn someone on failed. */
  const whys = new Map<string, string>();
  /** Why the shared times may be out of date. */
  let old: string | null = null;
  let needsOk = false;
  /** Google's list, kept a minute for the page. */
  let kept: { id: string; at: number; rules: AclRule[] | "gone" } | null = null;
  /** The last list that could be read: strangers on it stay listed while a new one can't be. */
  let lastSeen: { id: string; rules: AclRule[] } | null = null;
  /** Goes up with every change, so an answer from before it is not used after it. */
  let turn = 0;

  /** Whose insert is under way, and the rule Google gave: the record keeps them until its list has been asked. */
  let adding: { instructor: string; rule: string } | null = null;
  /** What the looks for the app's calendar gave, see Standing. `found` is kept in the record too. */
  let lastNamed: string | null = null;
  let empty: string | null = null;
  let found: Elsewhere[] = [];
  let failedLook: Standing["failed"] = null;
  /** The record's `elsewhere` was taken over into `found`. */
  let recalled = false;

  /** Calendars he picked another for: nothing more is put in one. */
  const left = new Set<string>();

  const recall = (elsewhere: Elsewhere[] | undefined) => {
    if (!recalled) found = [...found, ...(elsewhere ?? [])];
    recalled = true;
  };

  /** Null: no usable record. Someone may be shared with, so known() asks Google first. */
  const read = () =>
    readRecord(deps.ownData).then(
      (r) => {
        if (r !== null) recall(r.elsewhere);
        return r;
      },
      (cause: unknown) => {
        if (!(cause instanceof DamagedRecord)) throw cause;
        recall(cause.remains.elsewhere);
        return null;
      },
    );
  const save = async (r: ShareRecord): Promise<void> => {
    // The one in use is never one to empty, however it came back.
    const leaving = r.leaving?.filter((l) => l.was !== r.calendar?.id);
    await writeRecord(deps.ownData, { ...r, leaving: leaving?.length ? leaving : undefined });
    if (r.calendar) left.delete(r.calendar.id);
    turn++;
  };
  /** Only from the queue. Once stopped the file is the next plugin's: false, nothing is written. */
  async function update(change: (r: ShareRecord) => ShareRecord): Promise<boolean> {
    const before = await read();
    if (before === null) throw new Error(NO_RECORD);
    const after = change(before);
    if (deps.stopped()) return false;
    if (JSON.stringify(after) !== JSON.stringify(before)) await save(after);
    return true;
  }
  /** The log gets fixed words only: an error can hold a name or an address. */
  const failed = (cause: unknown): string => {
    if (cause instanceof NeedsPermission) needsOk = true;
    return (cause as Error).message;
  };
  const unwritten = () => deps.warn("Sharing: sharing.json could not be written, a later run tries again.");
  /** For the record: undefined leaves it out of the file. */
  const listOf = (all: Elsewhere[]) => (all.length > 0 ? all : undefined);
  /**
   * Why someone not found on the recorded list may still see his times, null when that is certain not to be.
   * `w`: null when the settings can't be read. Without a record (null) no look counts.
   */
  const doubt = (record: Pick<ShareRecord, "calendar"> | null, w: Who | null, list: Partial<Pick<Standing, "unread" | "lost" | "removed">> = {}) =>
    doubtOf({ recorded: record?.calendar?.account ?? null, account: w === null ? undefined : w.account, lastNamed, empty: record === null ? null : empty, found: found.filter((e) => e.calendar === null || e.calendar !== record?.calendar?.id).map((e) => e.folder), failed: failedLook, unread: null, lost: false, removed: false, ...list });
  /** Google may have got it: anything but its own no. Too busy (429) or too slow (408) is no such no. */
  const unanswered = (cause: unknown) => {
    if (cause instanceof NeedsPermission) return false;
    const status = cause instanceof CalendarError ? (cause.status ?? 0) : 0;
    return status < 400 || status > 499 || status === 408 || status === 429;
  };
  const askWho = async (): Promise<Who> => {
    const w = await deps.who();
    lastNamed = w.account ?? lastNamed;
    return w;
  };
  const whoOrNull = () => askWho().catch(() => null);
  const hisAddress = (cal: SharedCalendar, w: Who | null) => cal.me ?? (w?.account === cal.account ? w.me : null);

  // ---- The queue ----

  const offs: (() => Promise<void>)[] = [];
  /** Set while meanwhile() sleeps: an off tapped now is served now. */
  let wake: (() => void) | null = null;
  let last: Promise<unknown> = Promise.resolve();
  async function offsFirst(): Promise<void> {
    for (let next = offs.shift(); next !== undefined; next = offs.shift()) await next();
  }
  function queued(work: () => Promise<void>): Promise<void> {
    const next = last.then(offsFirst).then(work);
    last = next.catch(() => undefined);
    return next;
  }
  /** Runs before all that waits, and between two steps of what runs. */
  function ahead<T>(work: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      offs.push(() => work().then(resolve, reject));
      wake?.();
      void queued(async () => undefined);
    });
  }
  function stillWanted(attempt?: Attempt): void {
    if (deps.stopped() || attempt?.cancelled) throw new Halted();
  }
  /** Between two steps: whoever is to be turned off goes first, then on only if still wanted. */
  async function between(attempt?: Attempt): Promise<void> {
    await offsFirst();
    stillWanted(attempt);
  }
  /** Waits for something slow that isn't about the list (bookings, settings), turning off whoever is tapped meanwhile. */
  async function meanwhile<T>(work: Promise<T>): Promise<T> {
    let done = false;
    const end = () => void (done = true);
    const over = work.then(end, end);
    while (!done) {
      await offsFirst();
      if (done || offs.length > 0) continue;
      await Promise.race([over, new Promise<void>((resolve) => (wake = resolve))]);
      wake = null;
    }
    return work;
  }

  // ---- Reading Google's list ----

  /**
   * After a "gone": true when the calendar really is. Google answers the same for an account that may not
   * see it, and forgetting it then would hide people who still see his times.
   */
  async function reallyGone(cal: SharedCalendar): Promise<true> {
    const w = await whoOrNull();
    const me = w?.me ?? null;
    if (me === null || cal.me === null) throw new NotSure(CANT_CHECK);
    if (!same(me, cal.me)) throw new NotSure(OTHER_LOGIN);
    // The address is that of the folder in the settings: it says nothing about who is signed in to another one.
    if (w?.account !== cal.account) throw new NotSure(CANT_CHECK);
    return true;
  }

  /** The list as it is now, and the record put right by it. Only from the queue. Null: the calendar is gone, and forgotten. */
  async function fresh(cal: SharedCalendar): Promise<AclRule[] | null> {
    turn++;
    kept = null;
    const rules = await deps.connector(cal.account).rules(cal.id);
    if (rules === "gone") {
      await reallyGone(cal);
      // Another may have been picked since the run that asks began.
      await update((r) => (r.calendar?.id === cal.id ? { ...r, calendar: null, people: [] } : r));
      // The app may have another one there.
      empty = null;
      old = null;
      return null;
    }
    needsOk = false;
    kept = { id: cal.id, at: deps.now().getTime(), rules };
    lastSeen = { id: cal.id, rules };
    // Only an insert Google never answered is settled by what is new, and that may be another card's.
    const cards = (await read().catch(() => null))?.people.some((p) => p.before) ? await deps.instructors().catch(() => []) : [];
    const settle = (r: ShareRecord): ShareRecord => ({
      ...r,
      people: r.people.flatMap((p) => {
        const mine = adding?.instructor === p.instructor ? { ...p, rule: adding.rule || p.rule } : p;
        const elses = elsesOf(r.people, cards, p.instructor);
        const theirs = rulesOf(rules, mine, null, elses)[0];
        if (theirs !== undefined) return [{ ...mine, rule: theirs.id, before: undefined, unsure: undefined }];
        if (isLost(rules, mine, null, elses)) return [{ ...mine, unsure: true }];
        return mine === p ? [] : [mine];
      }),
    });
    // The list is what counts: a record that can't be written now is put right by a later read.
    await update(settle).catch(unwritten);
    return rules;
  }

  /** The calendar in his Google now, or the one a damaged record still names: that one is never passed over. */
  async function lookIn(account: string, me: string | null, record: ShareRecord | null): Promise<SharedCalendar | null> {
    const there = await deps.connector(account).find();
    const calendar = there && { id: there.id, name: there.name, account, me };
    const left = record === null ? await readRecord(deps.ownData).then(() => null, (cause: unknown) => (cause instanceof DamagedRecord ? cause.remains : null)) : null;
    if (left === null || (left.id === null && left.account === null) || (there !== null && left.id === there.id)) return calendar;
    if (left.account === account) {
      // Taken back as it was: reading its list tells whether it is gone, or only out of sight.
      if (left.id !== null) return { id: left.id, name: "", account, me: left.me };
      if (calendar !== null) return calendar;
    }
    throw new NotSure(OTHER_LOGIN);
  }

  /**
   * The record, with the calendar looked for first when none is recorded: at each start, and after a change
   * of account. Someone may still be on it, so nothing is said or done before. Only from the queue. Throws
   * when Google can't be asked: the next run or view tries again. `looked`: just now. `again`: also where one
   * was found that another login hides now.
   */
  async function known(again = false): Promise<{ record: ShareRecord; looked: boolean }> {
    let had = await read();
    if (had !== null && had.calendar !== null) return { record: had, looked: false };
    let account: string | null = null;
    let w: Who | null = null;
    try {
      w = await meanwhile(askWho());
      // One may have been picked meanwhile.
      had = await read();
      if (had !== null && had.calendar !== null) return { record: had, looked: false };
      account = w.account;
      if (account === null) throw new NotSure(NO_ACCOUNT);
      const before = doubt(had, w);
      if (had !== null && before?.look !== true && !(again && found.some((e) => e.folder === account))) return { record: had, looked: false };
      const calendar = await lookIn(account, w.me, had);
      const others = await othersAfter(account, w, calendar, calendar?.id ?? null);
      const record: ShareRecord = { calendar, looked: account, daysOffSeen: had?.daysOffSeen ?? false, people: [], elsewhere: listOf(others), leaving: had?.leaving };
      stillWanted();
      if (JSON.stringify(record) !== JSON.stringify(had)) await save(record);
      // Only now: one forgotten before the file is written would be gone from both.
      found = others;
      empty = calendar === null ? account : null;
      failedLook = null;
      needsOk = false;
      if (calendar !== null || JSON.stringify(doubt(record, w)) !== JSON.stringify(before)) deps.changed();
      return { record, looked: true };
    } catch (cause) {
      if (cause instanceof Halted) throw cause;
      if (account === null) failed(cause);
      else await noteFailed(account, w?.me ?? null, cause);
      throw cause;
    }
  }

  /** A look that failed, and why. Two calendars there are a calendar found. */
  async function noteFailed(folder: string, login: string | null, cause: unknown): Promise<void> {
    const before = failedLook?.why ?? CANT_CHECK;
    const why = failed(cause);
    failedLook = { account: folder, why: cause instanceof NotSure || cause instanceof NeedsPermission || cause instanceof TwoCalendars ? why : CANT_CHECK };
    if (cause instanceof TwoCalendars && !found.some((e) => e.folder === folder && e.calendar === null)) await keep([...found, { folder, calendar: null, login }]);
    // Only a new reason is worth another read of the page, or a page that reads would look for ever.
    if (before !== failedLook.why) deps.changed();
  }

  /** Whether one found before is gone: only the login that had it can tell. */
  async function goneFrom(e: Elsewhere, w: Who, there: { id: string } | null): Promise<boolean> {
    // Which it was isn't known: a look by the same login that finds one or none at all is all there is to go by.
    if (e.calendar === null) return e.login === null ? there !== null : same(w.me, e.login);
    if ((await deps.connector(e.folder).rules(e.calendar).catch(() => null)) !== "gone") return false;
    // Asked after the answer, as for the recorded one.
    const now = await whoOrNull();
    return now?.account === e.folder && same(now.me, e.login);
  }
  /** The calendars besides the recorded one (`own`), after a look in `account` that found `there`. */
  async function othersAfter(account: string, w: Who, there: { id: string } | null, own: string | null): Promise<Elsewhere[]> {
    const next: Elsewhere[] = [];
    let login = w.me;
    for (const e of found) {
      // The recorded one seen from another folder is no other calendar.
      if (e.calendar !== null && e.calendar === own) continue;
      if (e.folder !== account) next.push(e);
      else if (there !== null && e.calendar === there.id) login ??= e.login;
      else if (!(await goneFrom(e, w, there))) next.push(e);
    }
    if (there !== null && there.id !== own) next.push({ folder: account, calendar: there.id, login });
    return next;
  }
  /** One new is known at once; one gone is forgotten only when the file has it. */
  async function keep(next: Elsewhere[]): Promise<void> {
    const known = (e: Elsewhere) => found.some((f) => f.folder === e.folder && f.calendar === e.calendar);
    found = [...found, ...next.filter((e) => !known(e))];
    try {
      // With no usable record it stays in memory, and goes into the next one.
      if ((await read()) !== null) await update((r) => ({ ...r, elsewhere: listOf(next) }));
      found = next;
    } catch {
      unwritten();
    }
  }

  /**
   * With a calendar recorded: looks for another one in the settings' account, once, and again while one is
   * known there. Never throws.
   */
  async function lookElsewhere(cal: SharedCalendar, w: Who | null): Promise<void> {
    const account = w?.account ?? null;
    if (w === null || account === null) return;
    const settled = account === cal.account || account === empty;
    if (settled && !found.some((e) => e.folder === account || e.calendar === cal.id)) return;
    const signs = () => JSON.stringify(doubt({ calendar: cal }, w));
    const before = signs();
    try {
      const there = await deps.connector(account).find();
      await keep(await othersAfter(account, w, there, cal.id));
      empty = there === null || there.id === cal.id ? account : null;
      failedLook = null;
    } catch (cause) {
      await noteFailed(account, w.me, cause);
    }
    if (signs() === before) return;
    turn++;
    deps.changed();
  }

  /** For the page: the list, at most a minute old. */
  async function listed(cal: SharedCalendar): Promise<AclRule[] | "gone"> {
    if (kept?.id === cal.id && Math.abs(deps.now().getTime() - kept.at) < RULES_KEPT_MS) return kept.rules;
    const from = turn;
    const rules = await deps.connector(cal.account).rules(cal.id);
    if (from !== turn) return rules;
    needsOk = false;
    kept = { id: cal.id, at: deps.now().getTime(), rules };
    if (rules !== "gone") lastSeen = { id: cal.id, rules };
    return rules;
  }

  // ---- The times ----

  /** Makes the calendar right. `whole`, before someone is added: only when everything could be read, else it throws and changes nothing. */
  async function fill(cal: SharedCalendar, whole: boolean, attempt?: Attempt): Promise<void> {
    const c = deps.connector(cal.account);
    const { timeZone } = await meanwhile(askWho());
    const today = utcToWall(deps.now().toISOString(), timeZone).date;
    const midnight = (days: number) => wallToUtc(addDays(today, days), "00:00", timeZone);
    const taken = await meanwhile(deps.taken().catch((cause: unknown): Taken => ({ spans: [], open: [], complete: false, why: failed(cause), daysOffThere: false })));
    const why = taken.complete ? null : (taken.why ?? "Not everything could be read.");
    if (whole && why !== null) throw new Error(why);
    const step = async () => {
      await between(attempt);
      if (left.has(cal.id)) throw new Halted();
    };
    await step();
    const have = await c.events(cal.id, midnight(0), midnight(SHARE_FAR_DAYS + 1));
    if (have === "gone") {
      if ((await fresh(cal)) === null) return;
      throw new Error(CANT_CHECK);
    }
    const plan = planShare({ taken: taken.spans, open: taken.open }, have, taken.complete);
    let problem: unknown = null;
    let silent = 0;
    let over = false;
    let refused = 0;
    /** One Google refuses doesn't keep the others from being done. */
    const each = async <T>(items: T[], act: (item: T) => Promise<void>, enough = () => false): Promise<void> => {
      for (const item of items) {
        if (over || enough()) return;
        await step();
        try {
          await act(item);
          silent = refused = 0;
        } catch (cause) {
          problem ??= cause;
          silent = unanswered(cause) ? silent + 1 : 0;
          refused++;
          over = cause instanceof NeedsPermission || silent === MOST_UNANSWERED;
        }
      }
    };
    // What closes a time goes first, and all of it is tried. Nothing is freed or opened when some of it failed.
    await each(plan.shut, (id) => c.remove(cal.id, id));
    await each(plan.close, (s) => c.create(cal.id, { ...s, kind: "taken" }));
    if (problem !== null) throw problem;
    for (const id of plan.free) {
      await step();
      await c.remove(cal.id, id);
    }
    // The first time these take minutes. A run asked for meanwhile knows more: it adds the rest.
    await each(plan.open, (s) => c.create(cal.id, { ...s, kind: "open" }), () => refused === MOST_UNANSWERED || waiting !== null || deps.due?.() === true);
    old = why;
    if (taken.complete) await update((r) => ({ ...r, daysOffSeen: taken.daysOffThere }));
    if (problem === null) return;
    if (!whole) throw problem;
    // An Open block that is missing says nothing false, so whoever is being added still is. The next run adds it.
    old = failed(problem);
  }

  // ---- On ----

  /** Who is to be turned on, or why they can't be. Asks Google nothing. */
  async function check(id: string): Promise<{ card: SharePerson; email: string; who: Who; account: string }> {
    const cards = await deps.instructors();
    const card = cards.find((i) => i.id === id);
    if (card === undefined) throw new Error(`No instructor ${id}`);
    if (card.sample) throw new Error(`${card.name} is a sample, so nothing can be shared with them.`);
    const email = card.google;
    if (email === null) throw new Error("Add their Google address first.");
    const other = cards.find((i) => i.id !== id && same(i.google, email));
    if (other !== undefined) throw new Error(`${other.name} has the same Google address.`);
    const who = await askWho();
    if (who.account === null) throw new Error(NO_ACCOUNT);
    if (same(who.me, email)) throw new Error("That is your own Google address.");
    return { card, email, who, account: who.account };
  }

  /** Throws when nobody may be added to this list. */
  function checkList(cal: SharedCalendar, rules: AclRule[], w: { email: string; who: Who; account: string }): void {
    const people = notHim(rules, hisAddress(cal, w.who), cal.id);
    if (cal.account !== w.account) {
      if (people.length > 0) throw new Error("Your times are still shared from another Google account. Turn that off first.");
      return;
    }
    const wide = people.find(isWide);
    if (wide !== undefined) throw new Error(`${whoIs(wide)} has more access than Lessons gives. Remove that first.`);
    // Adding him to his own calendar could take his ownership away.
    if (rules.some((r) => r.role === "owner" && same(r.who, w.email))) throw new Error("That is your own Google address.");
  }

  /** The calendar to share: the one in use, else one the app made before, else a new one. */
  async function calendarFor(w: { email: string; who: Who; account: string }): Promise<SharedCalendar> {
    const { record, looked } = await known(true);
    const inUse = record.calendar;
    if (inUse !== null) {
      const rules = await fresh(inUse);
      if (rules !== null) {
        checkList(inUse, rules, w);
        if (inUse.account === w.account) return inUse;
      }
    }
    const c = deps.connector(w.account);
    const name = sharedName(w.who.name);
    const there = looked && inUse === null ? null : await c.find();
    // Someone may still be shared with from another one, and it can't be seen from here.
    if (found.some((e) => e.calendar === null || e.calendar !== there?.id)) throw new NotSure(OTHER_LOGIN);
    const one: { id: string; name?: string } =
      there ??
      (await c.make(name, w.who.timeZone).catch(async (cause: unknown) => {
        // No answer in time doesn't mean it wasn't made.
        const landed = await c.find().catch(() => null);
        if (landed === null) throw cause;
        return landed;
      }));
    const cal = { id: one.id, name: one.name ?? name, account: w.account, me: w.who.me };
    await update((r) => ({ ...r, calendar: cal, looked: w.account, people: [], elsewhere: undefined }));
    found = [];
    return cal;
  }

  async function turnOn(id: string, email: string, attempt: Attempt): Promise<void> {
    await between(attempt);
    const cal = await calendarFor(await meanwhile(check(id)));
    await fill(cal, true, attempt);
    // The fill ends without a word when the calendar turns out to be gone.
    if ((await read())?.calendar?.id !== cal.id) throw new Error(GONE);
    // Whoever sees the calendar can read all of it, and he can put things in it himself.
    if (await meanwhile(deps.connector(cal.account).hasOthers(cal.id))) throw new Error(`"${cal.name}" has other events in it, or an old Open or Taken time changed by hand, and they would see that. Take it out in Google Calendar first, or pick another calendar in Settings.`);
    // The fill can take minutes: all is checked again just before.
    const now = await meanwhile(check(id));
    if (!same(now.email, email)) throw new Error(`${now.card.name}'s Google address changed. Try again.`);
    await between(attempt);
    // From here until Google has answered nobody else is turned off: that would change the list just checked.
    const before = await fresh(cal);
    if (before === null) throw new Error(GONE);
    checkList(cal, before, now);
    stillWanted(attempt);

    const had = (await read())?.people.find((p) => p.instructor === id);
    const there = rulesOf(before, had && same(had.email, email) ? had : undefined, email)[0];
    // An earlier insert whose answer got lost is still open: another try must not make its rule look old.
    const open = had?.before && { before: had.before, unsure: true };
    const person: SharedWith = { instructor: id, name: now.card.name, email, rule: there?.id ?? "", at: deps.now().toISOString(), ...(there ? {} : (open ?? { before: before.map((r) => r.id) })) };
    // Written first: stopped from here on, the next read of Google's list settles it.
    await update((r) => ({ ...r, people: [...r.people.filter((p) => p.instructor !== id), person] }));
    if (there !== undefined) return;
    stillWanted(attempt);
    adding = { instructor: id, rule: "" };
    let answered: SharedWith = person;
    /** What Google said, noted for the reads of its list that follow. */
    const note = async (rule: string) => {
      answered = { ...person, before: undefined, unsure: undefined, rule, ...(rule === "" ? open : {}) };
      adding = { instructor: id, rule };
      await update((r) => ({ ...r, people: r.people.map((p) => (p.instructor === id ? answered : p)) })).catch(unwritten);
    };
    try {
      let problem: string | null = null;
      try {
        // Google may write the address its own way: then only the rule's id says who it is.
        await note(await deps.connector(cal.account).share(cal.id, email));
      } catch (cause) {
        problem = failed(cause);
        if (!unanswered(cause)) await note("");
      }
      await between(attempt);
      // Only the list says whether it landed, also after an error.
      const after = await fresh(cal).catch((cause: unknown) => {
        throw problem === null ? cause : new Error(problem);
      });
      const elses = elsesOf((await read())?.people ?? [], await deps.instructors().catch(() => []), id);
      // It stays in the record: that is how the card knows.
      if (isLost(after ?? [], answered, null, elses)) throw new Error(LOST);
      if (rulesOf(after ?? [], answered, null, elses).length === 0) {
        await update((r) => ({ ...r, people: r.people.filter((p) => p.instructor !== id) })).catch(unwritten);
        throw new Error(problem ?? `Google didn't add ${now.card.name}. Try again.`);
      }
    } finally {
      adding = null;
    }
  }

  async function on(id: string): Promise<void> {
    const under = starting.get(id);
    if (under && !under.cancelled) return;
    const attempt: Attempt = { cancelled: false };
    const done = () => {
      if (starting.get(id) === attempt) starting.delete(id);
      turn++;
      deps.changed();
    };
    starting.set(id, attempt);
    whys.delete(id);
    let email: string;
    try {
      const w = await check(id);
      email = w.email;
      // With no record the list is checked later, once the calendar was looked for.
      const cal = (await read())?.calendar ?? null;
      if (cal !== null) {
        const rules = await deps.connector(cal.account).rules(cal.id).catch((cause: unknown) => {
          failed(cause);
          throw new Error(cause instanceof NeedsPermission ? NEEDS_OK : CANT_CHECK);
        });
        if (rules === "gone") await reallyGone(cal);
        else checkList(cal, rules, w);
      }
    } catch (cause) {
      done();
      throw cause;
    }
    deps.changed();
    void queued(() => turnOn(id, email, attempt))
      .catch((cause: unknown) => {
        if (cause instanceof Halted) return;
        const why = failed(cause);
        // A lost answer is in the record, and over when its rules are: kept here it would outlast them.
        if (starting.get(id) === attempt && !attempt.cancelled && why !== LOST) whys.set(id, why);
      })
      .finally(done);
  }

  // ---- Off ----

  async function takeOff(t: { instructor: string } | { rule: string }): Promise<void> {
    const record = await read();
    const cal = record?.calendar ?? null;
    const unknown = cal === null ? doubt(record, await whoOrNull()) : null;
    if (cal === null && unknown === null) return;
    // His own rule stays out of it. The settings are only asked when the record doesn't know his address.
    const me = cal === null ? null : hisAddress(cal, cal.me === null ? await whoOrNull() : null);
    const others = (rules: AclRule[]) => (cal === null ? [] : notHim(rules, me, cal.id));
    let name: string;
    let theirs: (rules: AclRule[]) => AclRule[];
    let lost: (rules: AclRule[]) => boolean = () => false;
    if ("rule" in t) {
      const at = t.rule.indexOf(":");
      name = at < 0 ? "anyone" : t.rule.slice(at + 1);
      // One shown from the record alone may have another id at Google.
      const person = record?.people.find((p) => shownRule(p) === t.rule);
      const elses = elsesOf(record?.people ?? [], await deps.instructors().catch(() => []), person?.instructor);
      theirs = (rules) => rules.filter((r) => r.id === t.rule || rulesOf(others(rules), person, null, elses).includes(r));
      lost = (rules) => isLost(others(rules), person, null, elses);
    } else {
      const known = record?.people.find((p) => p.instructor === t.instructor);
      const person = known && adding?.instructor === t.instructor ? { ...known, rule: adding.rule || known.rule } : known;
      // The record is enough. Without it only their card says who they are.
      const cards = await deps.instructors().catch((cause: unknown) => {
        if (person === undefined) throw cause;
        return [];
      });
      const card = cards.find((i) => i.id === t.instructor);
      name = card?.name ?? person?.name ?? t.instructor;
      const elses = elsesOf(record?.people ?? [], cards, t.instructor);
      theirs = (rules) => rulesOf(others(rules), person, card?.google ?? null, elses);
      lost = (rules) => isLost(others(rules), person, card?.google ?? null, elses);
      // Whatever was being added is this off's to settle now.
      if (adding?.instructor === t.instructor) adding = null;
    }
    const cantConfirm = () => new Error(`Couldn't reach Google, so ${name} can still see your times. Try again.`);
    /** Something says that they are shared with: the record, Google's list as last read, or no record to say otherwise. */
    const mayStill = () => "rule" in t || record === null || record.people.some((p) => p.instructor === t.instructor) || (lastSeen !== null && lastSeen.id === cal?.id && theirs(lastSeen.rules).length > 0);
    const unsure = (why: string) => (why === CANT_CHECK && mayStill() ? cantConfirm() : new Error(why));
    // Who is shared with isn't known until Google was asked for the calendar.
    if (cal === null) throw unsure(unknown?.why ?? CANT_CHECK);
    const c = deps.connector(cal.account);
    let ownerAsked = false;
    /** Why they may still see his times, though Google did all it was asked. */
    let still: ReturnType<typeof doubt> = null;
    try {
      const before = await fresh(cal);
      // The app may have another one: not known until it was looked for.
      if (before === null) throw new Error("gone");
      const go = theirs(before);
      const removable = others(before);
      ownerAsked = go.some((r) => !removable.includes(r));
      if (!ownerAsked && go.length > 0) {
        // One that fails may have landed, and must not keep the others: the list read back decides.
        for (const r of go) await c.unshare(cal.id, r.id).catch(failed);
        const after = await fresh(cal);
        if (after === null || theirs(after).length > 0) throw new Error("still there");
      }
      const removed = go.length > 0;
      // A line taken off this list is off it: only a person can be on another one too.
      if ("instructor" in t || !removed) still = doubt(record, removed || lost(before) ? null : await whoOrNull(), { lost: lost(before), removed });
    } catch (cause) {
      const why = failed(cause);
      if (mayStill()) throw cantConfirm();
      throw new Error(cause instanceof NeedsPermission || cause instanceof NotSure ? why : CANT_CHECK);
    }
    if (ownerAsked) throw new Error("That is the calendar's owner.");
    if (still !== null) throw unsure(still.why);
  }

  async function off(t: { instructor: string } | { rule: string }): Promise<void> {
    const attempt = "instructor" in t ? starting.get(t.instructor) : undefined;
    // It stays "starting" until this is done: Google may be adding them right now.
    if (attempt) attempt.cancelled = true;
    if ("instructor" in t) whys.delete(t.instructor);
    try {
      await ahead(() => takeOff(t));
    } finally {
      // Its own work may wait behind a long fill, and only finds itself cancelled then.
      if ("instructor" in t && attempt !== undefined && starting.get(t.instructor) === attempt) starting.delete(t.instructor);
      turn++;
      deps.changed();
    }
  }

  // ---- Which calendar ----

  /** Why other instructors can't be shown this one, null when they can. */
  async function whyNot(c: ShareConnector, cal: OwnCalendar, me: string | null, used: (c: OwnCalendar) => string | null): Promise<string | null> {
    const use = used(cal);
    if (use !== null) return use;
    if (cal.words === "own") return "has a description";
    const rules = await c.rules(cal.id);
    if (rules === "gone") throw new Error(CALENDAR_GONE);
    if (notHim(rules, me, cal.id).length > 0) return "already shared";
    return (await c.hasOthers(cal.id)) ? "has other events" : null;
  }
  const hasName = (all: OwnCalendar[], name: string) => all.some((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase());

  async function choices(): Promise<ShareChoices> {
    const w = await askWho();
    if (w.account === null) throw new Error(NO_ACCOUNT);
    const now = (await read())?.calendar ?? null;
    if (now !== null && now.account !== w.account) throw new Error(OTHER_LOGIN);
    const c = deps.connector(w.account);
    const [all, used] = await Promise.all([c.owned(), deps.used()]);
    const list = all.map(({ id, name }) => ({ id, name, why: null as string | null }));
    let next = 0;
    const ask = async () => {
      for (let i = next++; i < all.length; i = next++) {
        if (all[i]!.id !== now?.id) list[i]!.why = await whyNot(c, all[i]!, w.me, used).catch(() => "can't be checked now");
      }
    };
    await Promise.all(Array.from({ length: ASK_AT_ONCE }, ask));
    const fresh = sharedName(w.name);
    return { list, fresh: hasName(all, fresh) ? null : fresh };
  }

  async function takeUp(id: string | null): Promise<SharePicked> {
    const w = await askWho();
    const { account } = w;
    if (account === null) throw new Error(NO_ACCOUNT);
    if (w.me === null) throw new Error(CANT_CHECK);
    const { record } = await known(true);
    const before = record.calendar;
    if (before !== null && before.account !== account) throw new Error(OTHER_LOGIN);
    if (before !== null && before.id === id) return { id: before.id, name: before.name, left: null, same: true };
    // The app has one elsewhere, and who is on that can't be told from here.
    const unsure = doubt(record, w);
    if (unsure !== null) throw new Error(unsure.why);
    if (starting.size > 0) throw new Error(OFF_FIRST);
    if (before !== null) {
      const rules = await fresh(before);
      if (rules === null) throw new Error(GONE);
      if (notHim(rules, hisAddress(before, w), before.id).length > 0) throw new Error(OFF_FIRST);
    }
    if (((await read())?.people.length ?? 0) > 0) throw new Error(OFF_FIRST);

    // All of it afresh: the list he picked from may be old.
    const c = deps.connector(account);
    const all = await c.owned();
    /** As it is called in Google now. */
    const called = before && (all.find((x) => x.id === before.id)?.name ?? before.name);
    let one: { id: string; name: string };
    /** The app's words were put on it just now. */
    let marked = false;
    if (id === null) {
      const name = sharedName(w.name);
      if (hasName(all, name)) throw new Error(`You already have a calendar named "${name}". Pick that one.`);
      stillWanted();
      const made = await c.make(name, w.timeZone).catch(async (cause: unknown) => {
        // No answer in time doesn't mean it wasn't made.
        const landed = (await c.owned().catch(() => [])).find((x) => x.words === "ours" && !all.some((had) => had.id === x.id));
        if (landed === undefined) throw cause;
        return landed;
      });
      one = { id: made.id, name };
    } else {
      const there = all.find((x) => x.id === id);
      if (there === undefined) throw new Error(CALENDAR_GONE);
      const why = await whyNot(c, there, w.me, await deps.used());
      if (why !== null) throw new Error(`"${there.name}" can't be picked: ${why}.`);
      one = { id, name: there.name };
      marked = there.words !== "ours";
    }
    try {
      stillWanted();
      // Before the record: should that get lost, this is how the calendar is found again.
      if (marked) {
        await c.mark(one.id, true).catch((cause: unknown) => {
          if (!(cause instanceof NeedsPermission) && !(cause instanceof CalendarError && cause.refused)) throw cause;
          // Nothing landed, so nothing is taken back. Not a NeedsPermission: sharing itself has its OK.
          marked = false;
          throw new Error(ONE_MORE_OK);
        });
      }
      stillWanted();
      const leaving = before === null ? [] : [{ was: before.id, called: called ?? before.name, from: before.account }];
      if (!(await update((r) => ({ ...r, calendar: { ...one, account, me: w.me }, looked: account, people: [], leaving: [...(r.leaving ?? []), ...leaving] })))) throw new Halted();
    } catch (cause) {
      if (marked) await c.mark(one.id, false).catch(failed);
      throw cause;
    }
    if (before !== null) left.add(before.id);
    // Why someone could not be added was about the one before.
    whys.clear();
    // At once: with both marked and the record lost, neither could be told to be the one. emptyLeft tries again.
    if (all.some((x) => x.id === before?.id && x.words === "ours")) await c.mark(before!.id, false).catch(() => undefined);
    kept = null;
    old = null;
    empty = account;
    return { ...one, left: called };
  }

  let picking = false;
  async function pick(id: string | null): Promise<SharePicked> {
    if (picking) throw new Error("The last change is still being made. Try again in a moment.");
    picking = true;
    try {
      // Else it would wait behind a fill, which can take minutes.
      return await ahead(() => takeUp(id));
    } catch (cause) {
      failed(cause);
      throw cause instanceof Halted ? new Error(RELOADING) : cause;
    } finally {
      picking = false;
      turn++;
      deps.changed();
    }
  }

  /** Takes the app's blocks and words out of the calendars shown before. What isn't done yet is for the next run. */
  async function emptyLeft(account: string): Promise<void> {
    for (const l of (await read())?.leaving ?? []) {
      // One he picked again since the list was read is in use.
      if (l.from !== account || !(await read())?.leaving?.some((x) => x.was === l.was)) continue;
      left.add(l.was);
      /** False: he picked it again, or a newer run waits. */
      const goOn = async () => {
        await between();
        return left.has(l.was) && waiting === null && deps.due?.() !== true;
      };
      try {
        const c = deps.connector(l.from);
        const there = (await c.owned()).find((x) => x.id === l.was);
        if (!(await goOn())) return;
        if (there?.words === "ours") await c.mark(l.was, false);
        const at = (days: number) => new Date(deps.now().getTime() + days * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
        const events = there === undefined ? "gone" : await c.events(l.was, at(-LEFT_BACK_DAYS), at(SHARE_FAR_DAYS + 2));
        for (const e of events === "gone" ? [] : events) {
          if (!(await goOn())) return;
          await c.remove(l.was, e.id);
        }
        await update((r) => ({ ...r, leaving: r.leaving?.filter((x) => x.was !== l.was) }));
      } catch (cause) {
        if (cause instanceof Halted) throw cause;
        failed(cause);
        deps.warn("Sharing: the calendar shown before could not be emptied, the next run tries again.");
      }
    }
  }

  // ---- Keeping the times right ----

  async function keepRight(): Promise<void> {
    const signs = () => JSON.stringify([old, needsOk, kept?.rules]);
    const before = signs();
    try {
      await between();
      const cal = (await known(true)).record.calendar;
      if (cal === null) return;
      const w = await meanwhile(whoOrNull());
      await lookElsewhere(cal, w);
      try {
        if ((await fresh(cal)) === null) return void (await known());
        const me = hisAddress(cal, w);
        if (cal.me === null && me !== null) await update((r) => ({ ...r, calendar: r.calendar && { ...r.calendar, me } })).catch(unwritten);
      } catch (cause) {
        // Not known who is on it: the times are still kept right.
        failed(cause);
        if (cause instanceof NotSure) throw cause;
      }
      // Also with nobody on it: he looks at it himself.
      await fill(cal, false);
      await emptyLeft(cal.account);
    } catch (cause) {
      if (cause instanceof Halted) return;
      old = failed(cause);
      // Never set up is no fault to log every run.
      if (old !== NO_ACCOUNT) deps.warn("Sharing: the shared times could not be brought up to date, the next run tries again.");
    } finally {
      if (signs() !== before) deps.changed();
    }
  }

  let waiting: Promise<void> | null = null;
  /** A run not begun yet is joined. */
  function tick(): Promise<void> {
    waiting ??= queued(() => {
      waiting = null;
      return keepRight();
    });
    return waiting;
  }

  // ---- For the page ----

  let settling = false;
  /** Puts the record right by Google's list, in the queue; with no calendar recorded it is looked for. */
  function settle(): void {
    if (settling) return;
    settling = true;
    void queued(async () => {
      stillWanted();
      const { record, looked } = await known();
      if (record.calendar === null || looked) return;
      await lookElsewhere(record.calendar, await meanwhile(whoOrNull()));
      if ((await fresh(record.calendar)) === null) await known();
    })
      .catch(failed)
      .finally(() => (settling = false));
  }

  async function look(): Promise<{ view: ShareView; unsettled: boolean }> {
    const cards = await deps.instructors();
    const everyone = (state: (i: SharePerson) => PersonShare) => Object.fromEntries(cards.map((i) => [i.id, starting.has(i.id) ? { state: "starting" as const, why: null } : state(i)]));
    const isOff = (i: SharePerson): PersonShare => ({ state: "off", why: whys.get(i.id) ?? null });
    let record: ShareRecord | null;
    try {
      record = await read();
    } catch (cause) {
      const why = (cause as Error).message;
      return { view: { people: everyone(() => ({ state: "cant-check", why })), others: [], old, needsOk, unread: true }, unsettled: false };
    }
    const w = await whoOrNull();
    const unsure = doubt(record, w);
    // The note at the top of the page goes with the reason.
    const needs = () => needsOk || unsure?.why === NEEDS_OK;
    const cal = record?.calendar ?? null;
    if (record === null || cal === null) {
      const state = (i: SharePerson): PersonShare => (unsure === null ? isOff(i) : { state: "cant-check", why: unsure.why });
      return { view: { people: everyone(state), others: [], old: null, needsOk: needs(), ...(unsure === null ? {} : { unread: true }) }, unsettled: unsure?.look === true };
    }

    let rules: AclRule[] | null = null;
    let cant = CANT_CHECK;
    try {
      const list = await listed(cal);
      if (list === "gone") {
        await reallyGone(cal);
        return { view: { people: everyone(() => ({ state: "cant-check", why: CANT_CHECK })), others: [], old: null, needsOk: needs(), unread: true }, unsettled: true };
      }
      rules = list;
    } catch (cause) {
      failed(cause);
      if (cause instanceof NotSure || cause instanceof NeedsPermission) cant = cause.message;
    }
    const me = hisAddress(cal, w);
    const seen = notHim(rules ?? (lastSeen?.id === cal.id ? lastSeen.rules : []), me, cal.id);
    // A sample's card has no switch, so its address would hide a real person.
    const real = cards.filter((i) => !i.sample);
    const claims = new Map(real.map((i) => [i.id, rulesOf(seen, record.people.find((p) => p.instructor === i.id), i.google, elsesOf(record.people, cards, i.id))]));
    const claimed = new Set([...claims.values()].flat());
    const people = everyone((i) => {
      if (rules !== null && claims.get(i.id)?.length) return { state: "on", why: null };
      const lost = isLost(seen, record.people.find((p) => p.instructor === i.id), i.google, elsesOf(record.people, cards, i.id));
      const d = doubt(record, w, { unread: rules === null ? cant : null, lost });
      return d === null ? isOff(i) : { state: "cant-check", why: d.why };
    });
    const others = seen.filter((r) => isWide(r) || !claimed.has(r)).map((r) => ({ rule: r.id, who: whoIs(r), wide: isWide(r) }));
    if (rules === null) {
      // Recorded, on no card, and not on a list seen before: they may still see his times.
      const unseen = record.people.filter((p) => !real.some((i) => i.id === p.instructor || same(i.google, p.email)) && rulesOf(seen, p, null, elsesOf(record.people, cards, p.instructor)).length === 0);
      others.push(...unseen.map((p) => ({ rule: shownRule(p), who: p.email, wide: false })));
    }
    const wrong = (p: SharedWith, list: AclRule[]) => {
      const elses = elsesOf(record.people, cards, p.instructor);
      return rulesOf(list, p, null, elses)[0]?.id !== p.rule && !(p.unsure && isLost(list, p, null, elses));
    };
    const unsettled = rules !== null && (unsure?.look === true || (starting.size === 0 && record.people.some((p) => wrong(p, rules))));
    return { view: { people, others, old, needsOk: needs(), ...(rules === null || unsure !== null ? { unread: true } : {}) }, unsettled };
  }

  async function view(): Promise<ShareView> {
    for (let tries = 1; ; tries++) {
      const from = turn;
      const { view: v, unsettled } = await look();
      // Something changed meanwhile: what was read may be from before it.
      if (from !== turn && tries < 5) continue;
      if (unsettled) settle();
      return v;
    }
  }

  return {
    view,
    on,
    off,
    tick,
    choices,
    pick,
    calendarId: async () => (await readRecord(deps.ownData))?.calendar?.id ?? null,
    calendar: async () => {
      const c = (await readRecord(deps.ownData))?.calendar ?? null;
      return c === null ? null : { id: c.id, name: c.name };
    },
    daysOffSeen: async () => (await readRecord(deps.ownData))?.daysOffSeen ?? false,
    noneKnown: async () => {
      const r = await readRecord(deps.ownData);
      return (r?.calendar ?? null) === null && (r?.elsewhere ?? []).length === 0 && found.length === 0;
    },
  };
}
