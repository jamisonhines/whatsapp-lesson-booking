// The page's three sharing calls, and what sharing needs of the rest of the server: what counts as
// taken, whose account it is, and when the other instructors look open. The only way in: no
// `bb lessons` command shares, and no run turns anyone on.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { writeWhole } from "./auto/state";
import { frontmatter, type Booking } from "./booking";
import { findCalendar } from "./calendar-move";
import type { CalendarConnector } from "./connector";
import { parseDaysOff, type DayOff } from "./daysoff";
import type { OwnCalendar, ShareConnector } from "./gws-share";
import { checkGoogle, type Instructor, type InstructorBook } from "./instructors";
import { parseRules, type Rules } from "./rules";
import { parseOneDayPerWeek, parseSettings, syncState, type CalendarSettings, type Settings } from "./settings";
import { SHARED_IS_LESSONS } from "./settings-view";
import { NO_ACCOUNT, readRecord } from "./share-record";
import { makeShare, sharedName, type ShareChoices, type ShareView, type Taken } from "./share";
import { openSpans, SHARE_DAYS, takenSpans } from "./share-times";
import type { Span } from "./share-types";
import { openStarts, pickCalendar, type FoundBefore, type MadeByLessons, type TheirTimes } from "./their-times";
import { addDays, utcToWall, wallToUtc } from "./tz";

/**
 * All the page needs for sharing. `theirs`: by instructor; one that isn't there has nothing to ask,
 * or wasn't read yet. `me`: his main Google address, null while not known. `starts`: his lesson
 * starts, none while settings.md has a problem. `offers`: by instructor, a calendar in his list that looks
 * like theirs. `calendar`: the one he shares; `id` null: not made yet, and `name` is what it will be called.
 * Null when nothing can be shared from here, or that can't be read.
 */
export type ShareState = ShareView & {
  theirs: Record<string, TheirTimes>;
  offers: Record<string, { id: string; name: string }>;
  me: string | null;
  starts: string[];
  calendar: { id: string | null; name: string } | null;
};

/** The calendars he can show other instructors, or why they can't be listed. */
export type ShareCalendars = { calendars: ShareChoices["list"] | null; fresh: string | null; error: string | null };
/** The one shown from now on. `note`: what happens next, null when nothing changed. */
export type SharePickOut = { id: string; name: string; note: string | null };

/** The card has another address than the pop-up he said yes to. */
export const ADDRESS_CHANGED = "The address changed. Look again.";

const instructorId = z.string().min(1).max(120);
const done = z.object({ ok: z.literal(true) });
export const shareContract = {
  share_state: { input: z.null(), output: z.custom<ShareState>((v) => typeof v === "object" && v !== null) },
  /** `email`: the address the pop-up showed him. Answers once it has begun; share_state then says "starting", and "on" or why not. */
  share_on: { input: z.object({ id: instructorId, email: z.string().min(1).max(1000) }).strict(), output: done },
  /** Google is asked about each calendar: this takes a few seconds. */
  share_calendars: { input: z.null(), output: z.custom<ShareCalendars>((v) => typeof v === "object" && v !== null) },
  /** Shows another calendar, null: a new one. Shares with nobody, and refuses while anyone is on the one before. */
  share_pick: { input: z.object({ id: z.string().min(1).max(1000).nullable() }).strict(), output: z.custom<SharePickOut>((v) => typeof v === "object" && v !== null) },
  /** One instructor, or one line of Google's list (`others` in share_state). */
  share_off: { input: z.union([z.object({ id: instructorId }).strict(), z.object({ rule: z.string().min(1).max(500) }).strict()]), output: done },
};

export type ShareDeps = {
  ownData: string;
  /** His own calendars. */
  calendars: (c: CalendarSettings) => CalendarConnector;
  /** Null: sharing never asks Google anything. */
  google: ((account: string, gwsPath: string | null) => ShareConnector) | null;
  settings: () => Promise<{ settings: Settings; problems: string[] }>;
  rules: () => Promise<{ rules: Rules | null; problems: string[] }>;
  /** settings.md as it is; throws when it can't be read. */
  settingsText: () => Promise<string>;
  book: () => Promise<InstructorBook>;
  bookings: (rules: Rules) => Promise<Booking[]>;
  daysOffPath: () => Promise<string>;
  /** What his other calendars block from one day to another, both in; an error is said, not thrown. */
  busy: (s: Settings, rules: Rules, from: string, to: string) => Promise<{ blocks: DayOff[]; error: string | null }>;
  /** The queue of the runs that keep the times right. */
  queue: <T>(work: () => Promise<T>) => Promise<T>;
  /** Something changed, and a run that knows it is on its way. */
  due: () => boolean;
  changed: () => void;
  stopped: () => boolean;
  warn: (line: string) => void;
};

const MINUTE = 60_000;
/** How long the page waits for Google's list before it is told that it isn't here yet. */
const VIEW_WAIT_MS = 2000;
/** A list that came too late for the page is what its next question gets, so a slow Google isn't asked round and round. */
const LATE_KEPT_MS = MINUTE;
/** The last answer stands in for a slow one only this long: a doubt must not read as "off". */
const VIEW_KEPT_MS = 15 * MINUTE;
/** Their busy times are asked for at most this often, also after a failure. */
const THEIRS_FRESH_MS = 15 * MINUTE;
/** While new ones are read the old are shown, unless they are older than this. */
const THEIRS_KEPT_MS = 60 * MINUTE;

const age = (at: number) => Math.abs(Date.now() - at);
const today = (timeZone: string) => utcToWall(new Date().toISOString(), timeZone).date;

/** A list line: a bullet or a number, and something behind it. Not *words* or **words** set apart. */
const LIST_LINE = /^[\s>]*(?:[-+\u2022\u2013](?:\s+\S|[^\s-])|\*(?:\s+\S|[^\s*][^*]*$)|\d+[.)]\s+\S)/;
const LINE_ACROSS = /^\s*([-*_])(?:\s*\1)+\s*$/;
/**
 * The lines of days-off.md that may mean a day off and that parseDaysOff passes over without a word: every
 * list line, and words with a date. Words above the list with only past dates say how the file came to be.
 */
function skippedLines(md: string, today: string): string[] {
  const lines = md.split(/\r?\n/);
  const isList = (line: string) => line.startsWith("- ") || (LIST_LINE.test(line) && !LINE_ACROSS.test(line));
  const first = lines.findIndex(isList);
  const mayMean = (line: string, at: number) => {
    if (line.startsWith("- ")) return false;
    if (isList(line)) return true;
    const dates = line.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
    const above = first === -1 || at < first;
    return above ? dates.some((d) => d >= today) : dates.length > 0;
  };
  return lines.filter(mayMean).map((line) => `Can't read this days-off line: "${line.trim()}"`);
}

export function shareServer(deps: ShareDeps) {
  /** For work in the background: the page asks again. */
  const tell = () => {
    if (!deps.stopped()) deps.changed();
  };

  /** Where gws is, as settings.md last said: turning off must work while that file can't be read. */
  let gwsPath: string | null = null;
  type SettingsRead = { settings: Settings; problems: string[] };
  function noted(read: SettingsRead): SettingsRead {
    gwsPath = read.settings.calendar.gwsPath ?? (read.problems.length > 0 ? gwsPath : null);
    return read;
  }
  const settings = async () => noted(await deps.settings());
  const macZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  const lookAtSettings = () => settings().catch(() => null);

  /** Whose Google to ask; null while the calendar is off in settings.md, which means no Google at all. */
  const accountOf = (c: CalendarSettings) => (deps.google !== null && c.connector === "gws" ? c.account : null);

  // ---- His main address ----

  let known: { account: string; me: string | null; at: number } | null = null;
  let asking: { account: string; read: Promise<string | null> } | null = null;
  /** Reads it from his calendar list; null when that can't be read. */
  function askMe(c: CalendarSettings, account: string): Promise<string | null> {
    if (asking?.account === account) return asking.read;
    const read = (async () => (await deps.calendars(c).calendars()).find((x) => x.primary)?.id ?? null)()
      .catch(() => null)
      .then((me) => {
        known = { account, me, at: Date.now() };
        if (asking?.read === read) asking = null;
        return me;
      });
    asking = { account, read };
    return read;
  }
  /** For the checks: a minute old at most, as the same folder can be signed in to another account. */
  async function liveMe(c: CalendarSettings): Promise<string | null> {
    const account = accountOf(c);
    if (account === null) return null;
    if (known?.account === account && known.me !== null && age(known.at) < MINUTE) return known.me;
    return askMe(c, account);
  }
  /** For the page's words: from memory, read again in the background. */
  function shownMe(c: CalendarSettings): string | null {
    const account = accountOf(c);
    if (account === null) return null;
    const had = known?.account === account ? known : null;
    if (had === null || age(had.at) >= (had.me === null ? MINUTE : THEIRS_FRESH_MS)) {
      void askMe(c, account).then((me) => {
        if (me !== (had?.me ?? null)) tell();
      });
    }
    return had?.me ?? null;
  }

  /** The Google calls. After a "gone" his address is read anew: that may only mean another account is signed in. */
  function connector(account: string): ShareConnector {
    if (deps.google === null) throw new Error("There is no Google Calendar to share from.");
    const c = deps.google(account, gwsPath);
    const checked = async <T>(call: Promise<T | "gone">): Promise<T | "gone"> => {
      const out = await call;
      if (out === "gone") known = null;
      return out;
    };
    return { ...c, rules: (id) => checked(c.rules(id)), events: (id, from, to) => checked(c.events(id, from, to)) };
  }

  // ---- What is taken ----

  async function taken(): Promise<Taken> {
    const nothing = (why: string): Taken => ({ spans: [], open: [], complete: false, why, daysOffThere: false });
    // One read for all of it: a later one that failed would look like a file without the one-day rule.
    const md = await deps.settingsText().catch(() => null);
    if (md === null) return nothing("settings.md can't be read.");
    const { rules, problems } = parseRules(md);
    if (rules === null) return nothing(problems[0] ?? "settings.md can't be read.");
    const { settings: s, problems: settingsProblems } = noted(parseSettings(md, macZone()));
    const from = today(s.timeZone);
    const whys: string[] = [];
    /** One part that fails must not lose what the others know. */
    const part = async <T>(read: () => Promise<T>, none: T, why: string): Promise<T> => {
      try {
        return await read();
      } catch {
        whys.push(why);
        return none;
      }
    };

    const bookings = await part(() => deps.bookings(rules), [], "The bookings can't be read.");
    for (const b of bookings) {
      if (b.unreadable) whys.push(`The booking file ${b.id}.md can't be read.`);
      else if (!b.sample && b.partProblems.length > 0) whys.push(`${b.client}'s booking has a problem in its file.`);
      // Read as well as can be, but the old format says less: a lesson with no time is dropped without a word.
      else if (!b.sample && b.legacy) whys.push(`${b.client}'s booking is in the old format. Run bb lessons migrate.`);
    }

    const daysOff = await part(() => readDaysOff(), { text: "", there: false }, "days-off.md can't be read.");
    if (daysOff.missing) whys.push("days-off.md is missing.");
    const off = parseDaysOff(daysOff.text);
    whys.push(...[...off.problems, ...skippedLines(daysOff.text, from)].map((p) => `days-off.md: ${p}`));

    const oneDay = parseOneDayPerWeek(md);
    whys.push(...oneDay.problems.map((p) => `settings.md: ${p}`));

    const { on, why } = syncState(s, settingsProblems);
    const busy = on ? await deps.busy(s, rules, from, addDays(from, SHARE_DAYS)) : { blocks: [], error: why ?? "Calendar sync is off (settings.md)" };
    if (busy.error !== null) whys.push(on ? `Couldn't check your calendar: ${busy.error}` : busy.error);

    const spans = takenSpans({ bookings, off: [...off.items, ...busy.blocks], oneDay: oneDay.rule, rules, today: from, timeZone: s.timeZone });
    const open = openSpans({ taken: spans, rules, today: from, timeZone: s.timeZone, now: new Date().toISOString() });
    return { spans, open, complete: whys.length === 0, why: whys[0] ?? null, daysOffThere: daysOff.there };
  }

  /** `missing`: not there, though a run has seen it before. */
  async function readDaysOff(): Promise<{ text: string; there: boolean; missing?: boolean }> {
    try {
      return { text: await readFile(await deps.daysOffPath(), "utf8"), there: true };
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
      return { text: "", there: false, missing: await share.daysOffSeen() };
    }
  }

  /** What settings.md, as it is now, uses each calendar for. In doubt it is used: two may have the name it gives. */
  async function used(): Promise<(c: OwnCalendar) => string | null> {
    const { settings: s, problems } = noted(parseSettings(await deps.settingsText(), macZone()));
    if (problems.length > 0) throw new Error(`settings.md has a problem: ${problems[0]}`);
    const { calendarId, blockedCalendars, busyCalendars, allDayBlocks } = s.calendar;
    const plain = (text: string) => text.trim().toLowerCase();
    return (c) => {
      const named = (value: string) => plain(value) === plain(c.id) || plain(value) === plain(c.name) || (plain(value) === "primary" && c.primary);
      if (calendarId !== null && named(calendarId)) return "bookings go here";
      if (blockedCalendars.some(named)) return "days off come from here";
      if (c.primary) return "your main calendar";
      return [...busyCalendars, ...allDayBlocks].some(named) ? "read for your busy times" : null;
    };
  }

  // ---- Sharing itself ----

  /** Goes up with every change, so an older view is not shown after it. */
  let turn = 0;
  const share = makeShare({
    ownData: deps.ownData,
    connector,
    who: async () => {
      const { settings: s } = await settings();
      return { account: accountOf(s.calendar), name: s.name, timeZone: s.timeZone, me: await liveMe(s.calendar) };
    },
    taken,
    instructors: async () => (await deps.book()).instructors,
    used,
    now: () => new Date(),
    changed: () => {
      turn++;
      tell();
    },
    warn: deps.warn,
    stopped: deps.stopped,
    due: () => waiting !== null || deps.due(),
  });

  /** The shared calendar as last read, for when sharing.json can't be. */
  let lastShared: string | null = null;
  const sharedCalendar = async () => (lastShared = await share.calendarId());

  let waiting: Promise<void> | null = null;
  /** Brings the shared times up to date, in a queue of its own. A run not begun yet is joined. */
  function tick(): Promise<void> {
    waiting ??= deps.queue(async () => {
      waiting = null;
      await lookAtSettings();
      await share.tick();
      await sharedCalendar().catch(() => undefined);
    });
    return waiting;
  }

  // ---- For the page ----

  const cantCheck = (ids: string[], why: string): ShareView["people"] => Object.fromEntries(ids.map((id) => [id, { state: "cant-check", why }]));

  type Read = { key: string; turn: number; late: boolean; at: number; view: ShareView };
  let seen: Read | null = null;
  let reading: { key: string; turn: number; late: boolean; view: Promise<ShareView> } | null = null;

  /** Who can see his times. Waits for Google a moment only; what comes later is told, and kept for the next question. */
  async function viewNow(cards: Instructor[]): Promise<ShareView> {
    const ids = cards.map((i) => i.id);
    const key = JSON.stringify(cards);
    const kept = (ms: number) => (seen !== null && seen.key === key && seen.turn === turn && age(seen.at) < ms ? seen : null);
    const late = kept(LATE_KEPT_MS);
    if (late?.late) return late.view;

    if (reading === null || reading.key !== key || reading.turn !== turn) {
      const read = share.view().catch((cause: Error): ShareView => ({ people: cantCheck(ids, cause.message), others: seen?.view.others ?? [], old: cause.message, needsOk: false, unread: true }));
      const mine = { key, turn, late: false, view: read };
      reading = mine;
      void read.then((view) => {
        if (reading === mine) reading = null;
        seen = { key, turn: mine.turn, late: mine.late, at: Date.now(), view };
        if (mine.late) tell();
      });
    }
    const mine = reading;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const view = await Promise.race([mine.view, new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), VIEW_WAIT_MS)))]);
    clearTimeout(timer);
    if (view !== null) return view;
    mine.late = true;
    return kept(VIEW_KEPT_MS)?.view ?? { people: cantCheck(ids, "Still checking with Google."), others: seen?.view.others ?? [], old: null, needsOk: false, unread: true };
  }

  type Answers = Record<string, Span[] | "not-shared" | "error">;
  /** One answer for all of them. `asked`: whose account, and the stretch that was read. `made`: null, the list couldn't be read; undefined, no card needed it. */
  let theirBusy: { at: number; asked: string; from: string; to: string; answers: Answers; made: MadeByLessons[] | null | undefined } | null = null;
  let askingTheirs = false;

  /** The calendars found by themselves so far, by instructor, kept over a restart. */
  let foundBefore: Record<string, FoundBefore> | null = null;
  const foundPath = join(deps.ownData, "their-calendars.json");
  async function loadFound(): Promise<void> {
    if (foundBefore !== null) return;
    let kept: Record<string, FoundBefore> = {};
    try {
      const entry = z.object({ google: z.string(), id: z.string(), name: z.string() });
      kept = z.record(z.string(), entry).parse(JSON.parse(await readFile(foundPath, "utf8")));
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") deps.warn("Sharing: their-calendars.json can't be read, so it is made anew."); // The reason would quote the file, addresses and all.
    }
    foundBefore ??= kept;
  }
  /** Notes what was found just now; the file only when that is new. */
  async function keepFound(asked: Instructor[], made: MadeByLessons[]): Promise<void> {
    // Google took a while: one deleted since must not come back into the file.
    const still = await deps.book().catch(() => null);
    const cards = still === null ? asked : asked.filter((i) => still.instructors.some((x) => x.id === i.id));
    const was = foundBefore ?? {};
    const now = { ...was };
    for (const i of cards) {
      const { found } = pickCalendar(i, cards, made, was[i.id]);
      if (found !== null && i.google !== null) now[i.id] = { google: i.google, ...found };
    }
    if (JSON.stringify(now) !== JSON.stringify(was)) saveFound(now);
  }
  function saveFound(now: Record<string, FoundBefore>): void {
    foundBefore = now;
    void writeWhole(foundPath, `${JSON.stringify(now, null, 2)}\n`).catch((cause: Error) => deps.warn(`Sharing: their-calendars.json can't be saved: ${cause.message}`));
  }

  /** When the others look open, from memory; read again in the background when that is old. */
  function theirsNow(all: Instructor[], s: Settings, rules: Rules): Pick<ShareState, "theirs" | "offers"> {
    const none = { theirs: {}, offers: {} };
    const cards = all.filter((i) => !i.sample);
    if (cards.length === 0) return none;
    /** Only a card without a pick of his own needs the list of calendars. */
    const listNeeded = cards.some((i) => i.their_calendar === null);
    const picks = (made: MadeByLessons[] | null) => cards.map((i) => ({ id: i.id, ...pickCalendar(i, cards, made, foundBefore?.[i.id]) }));
    const toRead = (made: MadeByLessons[] | null) => [...new Set(picks(made).flatMap((p) => p.calendar ?? []))];
    const account = accountOf(s.calendar);
    const { timeZone } = s;
    const from = today(timeZone);
    const to = addDays(from, SHARE_DAYS);
    const unchecked = (days: { from: string; to: string }): TheirTimes => ({ state: "unchecked", open: [], ...days });
    if (account === null) return { ...none, theirs: Object.fromEntries(cards.flatMap((i) => (i.their_calendar === null && i.google === null ? [] : [[i.id, unchecked({ from, to })]]))) };

    const lastStart = rules.starts[rules.starts.length - 1]!;
    const asked = JSON.stringify([account, timeZone, lastStart, rules.lessonMinutes]);
    const had = theirBusy?.asked === asked ? theirBusy : null;
    const fresh = had !== null && age(had.at) < THEIRS_FRESH_MS && !(listNeeded && had.made === undefined) && toRead(had.made ?? null).every((c) => had.answers[c] !== undefined);
    if (!fresh && !askingTheirs) {
      askingTheirs = true;
      // To the end of the last day, and of its last lesson when that ends after midnight.
      const lessonEnds = Date.parse(wallToUtc(to, lastStart, timeZone)) + rules.lessonMinutes * MINUTE;
      const end = new Date(Math.max(lessonEnds, Date.parse(wallToUtc(addDays(to, 1), "00:00", timeZone)))).toISOString().replace(".000Z", "Z");
      void (async () => {
        const google = connector(account);
        const made = listNeeded ? await google.theirs().catch(() => null) : undefined;
        if (made) await keepFound(cards, made);
        const calendars = toRead(made ?? null);
        const said: Answers = calendars.length === 0 ? {} : await google.busy(calendars, wallToUtc(from, "00:00", timeZone), end).catch(() => ({}));
        // One Google says nothing about is an error, not a reason to ask again at once.
        return { made, answers: Object.fromEntries(calendars.map((c) => [c, said[c] ?? "error"])) as Answers };
      })()
        // No way to ask at all: the cards say they couldn't check.
        .catch(() => ({ made: null, answers: Object.fromEntries(toRead(null).map((c) => [c, "error"])) as Answers }))
        .then((read) => {
          theirBusy = { at: Date.now(), asked, from, to, ...read };
          askingTheirs = false;
          tell();
        });
    }
    if (had === null || age(had.at) >= THEIRS_KEPT_MS) return none;
    const days = { from: had.from > from ? had.from : from, to: had.to };
    const out: Pick<ShareState, "theirs" | "offers"> = { theirs: {}, offers: {} };
    for (const { id, calendar, found, offer, several, unsure } of picks(had.made ?? null)) {
      // He took his pick out since: the list comes first.
      if (had.made === undefined && cards.find((i) => i.id === id)?.their_calendar === null) continue;
      if (offer !== null) out.offers[id] = offer;
      if (unsure || several) out.theirs[id] = { ...unchecked(days), ...(several ? { several: true } : {}) };
      const answer = calendar === null ? undefined : had.answers[calendar];
      if (answer === undefined) continue;
      out.theirs[id] = {
        ...(typeof answer === "string"
          ? { state: answer === "not-shared" ? "not-shared" : "unchecked", open: [], ...days }
          : // Worked out now, not when read: a start that has begun since is gone.
            { state: "ok", open: openStarts(answer, rules, timeZone, days.from, days.to, new Date().toISOString()), ...days }),
        ...(found === null ? {} : { found }),
      };
    }
    return out;
  }

  /** No Google account in a settings.md that reads well, and no shared calendar known anywhere: nothing can be shared from here. */
  async function neverShared(): Promise<boolean> {
    try {
      const md = await deps.settingsText();
      const calendar = parseSettings(md, macZone()).settings.calendar;
      // What is written but reads as something else is a slip, not "no account".
      const block = frontmatter(md).calendar ?? {};
      if (typeof block !== "object" || Array.isArray(block)) return false;
      const { connector, account } = block as { connector?: unknown; account?: unknown };
      if ((connector ?? calendar.connector) !== calendar.connector || ((account ?? null) !== null && calendar.account === null)) return false;
      return accountOf(calendar) === null && (await share.noneKnown());
    } catch {
      return false;
    }
  }

  /** Who was on the cards last, for when instructors.md can't be read. */
  let lastIds: string[] = [];

  async function shareState(): Promise<ShareState> {
    const read = await lookAtSettings();
    const { rules } = await deps.rules();
    /** The one he shares, or would. */
    const calendar = async (): Promise<ShareState["calendar"]> => {
      try {
        const made = await share.calendar();
        return made ?? (read === null || accountOf(read.settings.calendar) === null ? null : { id: null, name: sharedName(read.settings.name) });
      } catch {
        return null;
      }
    };
    const rest = { me: read === null ? null : shownMe(read.settings.calendar), starts: rules?.starts ?? [], calendar: await calendar() };
    let cards: Instructor[];
    try {
      cards = (await deps.book()).instructors;
    } catch {
      const why = "instructors.md can't be read.";
      return { people: cantCheck(lastIds, why), others: seen?.view.others ?? [], old: why, needsOk: false, unread: true, theirs: {}, offers: {}, ...rest };
    }
    lastIds = cards.map((i) => i.id);
    await loadFound();
    const others = read === null || rules === null ? { theirs: {}, offers: {} } : theirsNow(cards, read.settings, rules);
    if (await neverShared()) {
      // Certain, so off: "can't check" would ask him to turn off what never was on.
      const people: ShareView["people"] = Object.fromEntries(cards.map((i) => [i.id, { state: "off", why: NO_ACCOUNT }]));
      return { people, others: [], old: null, needsOk: false, ...others, ...rest };
    }
    return { ...(await viewNow(cards)), ...others, ...rest };
  }

  /** Why this instructor may still see his times, null when that is certain not to be, or was never known of them. */
  async function stillSees(book: InstructorBook, id: string): Promise<string | null> {
    const card = book.instructors.find((i) => i.id === id);
    // A sample has no switch, so nothing was ever shared with it.
    if (card === undefined || card.sample || (await neverShared())) return null;
    await lookAtSettings();
    const seen = (await share.view()).people[id];
    if (seen === undefined || seen.state === "off") return null;
    // With no address on the card, and none recorded for them, nobody drops out of sight.
    const recorded = async () => (await readRecord(deps.ownData))?.people.some((p) => p.instructor === id) ?? false;
    if (seen.state === "cant-check" && card.google === null && !(await recorded().catch(() => true))) return null;
    return seen.why ?? `${card.name} can still see when you are open.`;
  }
  async function mayGo(book: InstructorBook, id: string): Promise<void> {
    const why = await stillSees(book, id);
    if (why !== null) throw new Error(why);
  }

  return {
    handlers: {
      share_state: shareState,
      share_on: async ({ id, email }: { id: string; email: string }) => {
        const card = (await deps.book()).instructors.find((i) => i.id === id);
        // He said yes to the address he saw, not to one changed since on another page or in the file.
        if (card !== undefined && card.google !== email.trim().toLowerCase()) throw new Error(ADDRESS_CHANGED);
        await lookAtSettings();
        await share.on(id);
        return { ok: true as const };
      },
      share_calendars: async (): Promise<ShareCalendars> => {
        try {
          const { list, fresh } = await share.choices();
          return { calendars: list, fresh, error: null };
        } catch (cause) {
          return { calendars: null, fresh: null, error: (cause as Error).message };
        }
      },
      share_pick: async ({ id }: { id: string | null }): Promise<SharePickOut> => {
        await lookAtSettings();
        const { left, same, ...now } = await share.pick(id);
        await sharedCalendar().catch(() => undefined);
        void tick().catch(() => undefined);
        const emptied = left === null ? "" : ` "${left}" is being emptied and stays in your Google Calendar.`;
        return { ...now, note: same ? null : `Open and Taken are being put in now. That takes a few minutes.${emptied}` };
      },
      share_off: async (t: { id: string } | { rule: string }) => {
        await lookAtSettings();
        await share.off("id" in t ? { instructor: t.id } : t);
        return { ok: true as const };
      },
    },
    tick,
    calendarId: sharedCalendar,

    /** Throws when the lessons would go into the shared calendar. With a sharing.json that can't be read, that is the one last known. */
    async refuseLessonsThere(c: CalendarSettings, connector: CalendarConnector): Promise<void> {
      const shared = await sharedCalendar().catch((cause: Error) => {
        deps.warn(`Calendar sync: can't tell which calendar is the shared one: ${cause.message}`);
        return lastShared;
      });
      const named = c.calendarId?.trim() ?? "";
      // Only a name needs his calendar list.
      if (shared !== null && (named.includes("@") ? named : findCalendar(await connector.calendars(), named)?.id) === shared) throw new Error(SHARED_IS_LESSONS);
    },

    /**
     * Before an instructor is deleted: they stop seeing his times, by the same way as the switch. Throws
     * while they still may. Asked before the instructors' queue, and `mayGo` again in it.
     */
    async letGo(id: string): Promise<void> {
      const book = await deps.book();
      if ((await stillSees(book, id)) === null) return;
      await share.off({ instructor: id });
      await mayGo(book, id);
    },
    mayGo,
    /** Nothing found for them is kept once they are deleted. */
    async forget(id: string): Promise<void> {
      await loadFound();
      if (foundBefore?.[id] === undefined) return;
      const { [id]: _, ...rest } = foundBefore;
      saveFound(rest);
    },

    /**
     * Before an address is changed: throws while they are shared with, or may be. The switch goes by the
     * address, so with another one on the card they would go on seeing his times unnoticed. Asked before
     * the instructors' queue, as Google can take long, and again in it with the `book` about to be changed.
     */
    async addressMayChange(id: string, google: string | null | undefined, now?: InstructorBook): Promise<void> {
      if (google === undefined) return;
      const book = now ?? (await deps.book());
      const card = book.instructors.find((i) => i.id === id);
      if (card === undefined || checkGoogle(book, google, id) === card.google) return;
      if (await neverShared()) return;
      await lookAtSettings();
      const state = (await share.view()).people[id]?.state;
      // With no address before, nobody drops out of sight.
      if (state === "on" || state === "starting" || (state === "cant-check" && card.google !== null)) throw new Error("Turn sharing off first.");
    },
  };
}
