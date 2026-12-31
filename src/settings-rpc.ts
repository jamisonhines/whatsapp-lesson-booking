// The Settings tab's three calls: read settings.md, list the calendars, save one change. The only
// code that writes settings.md; no `bb lessons` command reaches it. A save that would change agreed
// prices or move lessons asks first, and works everything out again when the answer comes.
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { LESSONS_LEFT_OUT, LESSONS_MISSING, type Booking, type Lesson } from "./booking";
import { findCalendar, nameFor, planMove, readMove, writeMove, type MoveRecord } from "./calendar-move";
import type { CalendarConnector, CalendarInfo, LessonEvent } from "./connector";
import { todayIn } from "./format";
import { checkPart, partHash } from "./lessons";
import { WEEKDAYS } from "./one-day";
import { agreedTotals, keptSlots, lengthReach, priceImpact, startInUse, tooManyPeople, unkeptSlots } from "./price-change";
import { parseRules, type Rules } from "./rules";
import { parseAutoDrafts, parseOneDayPerWeek, parseSettings, syncState, type CalendarSettings, type Settings } from "./settings";
import { CHANGED_BY_HAND, editSettings, settingsHash, type SettingsChange } from "./settings-edit";
import { BOOKINGS_GO_THERE, CALENDAR_GONE, CANT_WRITE_THERE, DAYS_OFF_FROM_THERE, MOVE_OPEN, MOVE_UNREADABLE, RELOADING, RULES_MAY_DIFFER, SHARED_THERE, backAgain, cantCheckPrice, invitesOut, invitesThere, invitesUnchecked, lengthNotInYet, notInYet, oldLengthDrafts, type SaveAsk, type SaveOut, type SettingsCalendars, type SettingsView } from "./settings-view";
import { blockedLine } from "./setup-words";
import { LEGACY_WRITE, listBookings, patchBooking, readBooking, writeAtomic } from "./store";

// Shapes and sizes only: a bad value gets settings.md's own problem line, in plain words.
const calendarId = z.string().min(1).max(500);
const changeIn = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("prices"), tiers: z.array(z.object({ fromLessons: z.number(), byPeople: z.array(z.number()).max(50) }).strict()).max(50), currency: z.string().max(20).optional() }).strict(),
  z.object({ kind: z.literal("starts"), starts: z.array(z.string().max(20)).max(100), lessonMinutes: z.number().optional() }).strict(),
  z.object({ kind: z.literal("lessons_calendar"), value: calendarId }).strict(),
  z.object({ kind: z.literal("days_off_calendars"), values: z.array(calendarId).max(250) }).strict(),
  z.object({ kind: z.literal("one_day"), rule: z.object({ days: z.tuple([z.enum(WEEKDAYS), z.enum(WEEKDAYS)]), prefer: z.enum(WEEKDAYS).nullable() }).strict().nullable() }).strict(),
  z.object({ kind: z.literal("drafts"), on: z.boolean(), quietMinutes: z.number(), confirmHours: z.number() }).strict(),
]);
const saveIn = z
  .object({
    hash: z.string().max(100),
    /** The two calendar changes carry calendar ids; the file gets their names. */
    change: changeIn,
    answer: z.object({ token: z.string().max(100), choice: z.enum(["keep", "change", "move"]) }).strict().optional(),
  })
  .strict();
type SaveIn = z.infer<typeof saveIn>;

const isObject = (v: unknown) => typeof v === "object" && v !== null;
export const settingsContract = {
  settings_get: { input: z.null(), output: z.custom<SettingsView>(isObject) },
  settings_calendars: { input: z.null(), output: z.custom<SettingsCalendars>(isObject) },
  settings_save: { input: saveIn, output: z.custom<SaveOut>(isObject) },
};

export type SettingsDeps = {
  /** settings.md; throws while no lessons folder is set. */
  settingsPath: () => Promise<string>;
  bookingsDir: () => Promise<string>;
  /** The plugin's own data folder, which holds the open calendar move. */
  ownData: string;
  oneAtATime: <T>(key: string, work: () => Promise<T>) => Promise<T>;
  /** The queue of sync runs and invites. */
  calendarQueue: <T>(work: () => Promise<T>) => Promise<T>;
  /** One sync run, not queued: only called from inside the calendar queue. */
  calendarRun: () => Promise<{ ran: false; why: string } | { ran: true; error: string | null; failures: { marker: string; why: string }[] }>;
  makeConnector: (c: CalendarSettings) => CalendarConnector;
  /** The calendar shared with other instructors, or null; throws when that can't be told. */
  sharedCalendar: () => Promise<string | null>;
  /** The app's own events in the sync's window. */
  lessonEvents: (connector: CalendarConnector, timeZone: string) => Promise<LessonEvent[]>;
  changed: () => void;
  /** A sync a few seconds from now; the times other instructors see follow every sync, also with the calendar off. */
  syncSoon: () => void;
  stopped: () => boolean;
  warn: (line: string) => void;
};

const macZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const words = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);
const lessonCount = (events: { marker: string }[]) => new Set(events.map((e) => e.marker)).size;

function rulesOf(md: string): Rules {
  const { rules, problems } = parseRules(md);
  if (rules === null) throw new Error(blockedLine(problems[0]));
  return rules;
}

/** What the page sends back with its choice; anything that would now go differently gives another one. */
const tokenOf = (i: SaveIn, ask: SaveAsk) => settingsHash(JSON.stringify([i.hash, i.change, ask]));

/** Whether the file holds a price the reader may have got wrong or not seen at all: a new list would change it unsaid. */
const priceUnsure = (b: Booking) => b.unreadable || (b.partProblems.length > 0 && (b.partProblems.includes(LESSONS_LEFT_OUT) || b.partProblems.includes(LESSONS_MISSING) || b.slots.some((l) => l.status !== "cancelled")));

/** Why this booking's lessons can't be written, or null. The same checks as the write itself, so a bad one is found before the first write. */
function whyNoWrite(b: Booking, slots: Lesson[], rules: Rules): string | null {
  if (b.legacy) return LEGACY_WRITE;
  try {
    checkPart({ guests: b.guests, slots, client: b.client, whatsapp: b.whatsapp, past_guests: b.past_guests }, b.slots, rules);
    return null;
  } catch (cause) {
    return words(cause);
  }
}

export function settingsHandlers(deps: SettingsDeps) {
  async function readText(): Promise<string> {
    try {
      return await readFile(await deps.settingsPath(), "utf8");
    } catch (cause) {
      // Read as empty, whose problem line says the file is missing.
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw cause;
    }
  }

  async function left(): Promise<SettingsView["left"]> {
    try {
      const record = await readMove(deps.ownData);
      return record && { count: lessonCount(record.events), from: record.fromName };
    } catch (cause) {
      deps.warn(`Settings: the open calendar change can't be shown: ${words(cause)}`);
      return null;
    }
  }

  async function viewOf(md: string): Promise<SettingsView> {
    const { currency, lessonMinutes, tiers, starts } = rulesOf(md);
    const { settings: s, problems } = parseSettings(md, macZone());
    const { on, why } = syncState(s, problems);
    const { auto, present } = parseAutoDrafts(md);
    return {
      hash: settingsHash(md),
      currency, lessonMinutes, tiers, starts,
      name: s.name, place: s.place, timeZone: s.timeZone,
      confirmHours: s.confirmHours,
      oneDay: parseOneDayPerWeek(md).rule,
      auto: { present, on: auto.on, quietMinutes: auto.quietMinutes },
      calendar: { on, why, bookings: s.calendar.calendarId, daysOff: s.calendar.blockedCalendars },
      left: await left(),
    };
  }

  /** The one write of settings.md: only over the very text the change was cut into. */
  async function put(md: string, out: string): Promise<void> {
    if (deps.stopped()) throw new Error(RELOADING);
    if ((await readText()) !== md) throw new Error(CHANGED_BY_HAND);
    await writeAtomic(await deps.settingsPath(), out);
  }

  const saved = async (md: string, more: Partial<{ drafts: { id: string; client: string }[]; note: string }> = {}): Promise<SaveOut> => {
    deps.changed();
    return { status: "saved", view: await viewOf(md), drafts: more.drafts ?? [], note: more.note ?? null };
  };

  /** The settings of a sync that is on, or its reason as the error. */
  function syncedSettings(md: string): Settings {
    const { settings: s, problems } = parseSettings(md, macZone());
    const { on, why } = syncState(s, problems);
    if (!on) throw new Error(why ?? "Calendar sync is off (settings.md)");
    return s;
  }

  async function savePrices(i: SaveIn, md: string): Promise<SaveOut> {
    const out = editSettings(md, i.change);
    if (out === md) return saved(md);
    const before = rulesOf(md);
    const after = rulesOf(out);
    const dir = await deps.bookingsDir();
    const rows = await listBookings(dir, before);
    const unsure = rows.find(priceUnsure);
    // A file that can't be read gives no client: its name is all there is to find it by.
    if (unsure !== undefined) throw new Error(cantCheckPrice(unsure.unreadable ? `${unsure.id}.md` : unsure.client));
    // Only when people are taken away. A lesson over today's most got here only if every lesson of its booking is
    // cancelled (priceUnsure refuses the others), and that one must not stop every other price change.
    const over = after.maxPeople < before.maxPeople ? tooManyPeople(rows, after) : null;
    if (over !== null) throw new Error(`${over.client} has a lesson with more people than the new prices cover. Change that lesson first.`);
    const impact = priceImpact(rows, before, after);
    // Another currency is written beside every agreed price, so it asks about them all; one question for both changes.
    const agreed = after.currency === before.currency ? [] : agreedTotals(rows, before, after);
    let keep = false;
    if (agreed.length > 0 || impact.lessons > 0) {
      const ask: SaveAsk = agreed.length > 0 ? { about: "currency", from: before.currency, to: after.currency, rows: agreed, lessons: impact.lessons, requests: impact.requests } : { about: "prices", impact };
      const token = tokenOf(i, ask);
      const choice = i.answer?.token === token ? i.answer.choice : null;
      // Keep holds a number the new list would change: with none, it is no answer to this question.
      if (choice !== "change" && !(choice === "keep" && impact.lessons > 0)) return { status: "ask", token, ask };
      keep = choice === "keep";
    }
    if (keep) await keepThenPut(dir, rows, before, after, md, out);
    else await put(md, out);
    const drafts = rows.filter((b) => b.draft !== null).map(({ id, client }) => ({ id, client }));
    const sizes = (r: Rules) => r.tiers.map((t) => t.fromLessons);
    const renamed = after.currency !== before.currency || !isDeepStrictEqual(sizes(after), sizes(before));
    return saved(out, { drafts, ...(renamed ? { note: RULES_MAY_DIFFER } : {}) });
  }

  /**
   * The booking files first, settings.md last: a price equal to the present one changes no amount,
   * so a stop anywhere leaves every total as it was. A failure takes the added prices back.
   */
  async function keepThenPut(dir: string, rows: Booking[], before: Rules, after: Rules, md: string, out: string): Promise<void> {
    const holds = rows.flatMap((was) => {
      const kept = keptSlots(was, before, after);
      return kept === null ? [] : [{ was, kept }];
    });
    for (const { was, kept } of holds) {
      const why = whyNoWrite(was, kept, before);
      if (why !== null) throw new Error(`${was.client}'s booking can't be changed: ${sentence(why)} Nothing was saved.`);
    }
    const written: typeof holds = [];
    try {
      for (const hold of holds) {
        if (deps.stopped()) throw new Error(RELOADING);
        await deps.oneAtATime(hold.was.id, () => patchBooking(dir, hold.was.id, { slots: hold.kept }, { baseHash: partHash(hold.was), keepUpdated: true }, before));
        written.push(hold);
      }
      await put(md, out);
    } catch (cause) {
      const still: string[] = [];
      for (const { was, kept } of written) {
        await deps.oneAtATime(was.id, async () => {
          const now = await readBooking(dir, was.id, before);
          const slots = unkeptSlots(now, was, kept);
          if (!isDeepStrictEqual(slots, now.slots)) await patchBooking(dir, was.id, { slots }, { baseHash: partHash(now), keepUpdated: true }, before);
        }).catch(() => still.push(was.client));
      }
      if (written.length > 0) deps.changed();
      throw new Error(still.length === 0 ? words(cause) : `${sentence(words(cause))} These bookings kept a fixed price: ${still.join(", ")}.`);
    }
  }

  /** With another length this runs in the calendar queue, as saveLessonsCalendar does and for the same reasons. */
  async function saveStarts(i: SaveIn, md: string): Promise<SaveOut> {
    const out = editSettings(md, i.change);
    if (out === md) return saved(md);
    const before = rulesOf(md);
    const after = rulesOf(out);
    const rows = await listBookings(await deps.bookingsDir(), before);
    const used = startInUse(rows, after.starts, todayIn(parseSettings(md, macZone()).settings.timeZone), before.starts);
    if (used !== null) throw new Error(`${used.booking.client} has a lesson at ${used.start}. Move it first, then take that time away.`);
    if (after.lessonMinutes !== before.lessonMinutes) return saveLength(i, md, out, rows, before.lessonMinutes, after.lessonMinutes);
    await put(md, out);
    return saved(out);
  }

  /** Every event the sync holds gets a new end, so none of them may have a guest to email. Checked before the question and again on its answer. */
  async function saveLength(i: SaveIn, md: string, out: string, rows: Booking[], from: number, to: number): Promise<SaveOut> {
    const { settings: s, problems } = parseSettings(md, macZone());
    const { on } = syncState(s, problems);
    // A problem in the file reads as off too, but the calendar comes back once it is fixed, and would email then.
    // A connector or calendar section that can't be read is no "off" either.
    const meantOff = s.calendar.connector === "off" && !problems.some((line) => /^calendar (connector )?must be /.test(line));
    if (problems.length > 0 && !meantOff) throw new Error(invitesUnchecked(problems[0]));
    const now = new Date();
    const guests = on ? await guestEvents(s) : [];
    const open = guests.filter((e) => Date.parse(e.endUtc) > now.getTime());
    if (open.length > 0) {
      const names = open.map((e) => rows.find((b) => b.id === e.marker.split("/")[0])?.client ?? "A deleted booking");
      throw new Error(invitesOut([...new Set(names)], lessonCount(open)));
    }
    const reach = lengthReach(rows, from, s.timeZone, now, new Set(guests.map((e) => e.marker)));
    if (reach.coming > 0 || (on && reach.past > 0)) {
      const ask: SaveAsk = { about: "length", from, to, coming: reach.coming, calendar: on ? { name: s.calendar.calendarId ?? "", coming: reach.inCalendar, past: reach.past } : null };
      const token = tokenOf(i, ask);
      if (i.answer?.token !== token || i.answer.choice !== "change") return { status: "ask", token, ask };
    }
    await put(md, out);
    // Written: from here on nothing may read as "not saved".
    const why = on ? await syncNote(lengthNotInYet) : null;
    deps.syncSoon();
    const drafts = rows.filter((b) => b.draft !== null).map((b) => b.client);
    return saved(out, { note: [...(why === null ? [] : [sentence(why)]), ...(drafts.length === 0 ? [] : [oldLengthDrafts([...new Set(drafts)])]), RULES_MAY_DIFFER].join(" ") });
  }

  /** The app's own events with a guest, over or not. A calendar that can't be read refuses the save. */
  async function guestEvents(s: Settings): Promise<LessonEvent[]> {
    try {
      return (await deps.lessonEvents(deps.makeConnector(s.calendar), s.timeZone)).filter((e) => e.guests.length > 0);
    } catch (cause) {
      throw new Error(`Your lessons calendar can't be read, so nothing was saved: ${words(cause)}`);
    }
  }

  async function saveDaysOff(ids: string[], md: string): Promise<SaveOut> {
    const { calendar } = syncedSettings(md);
    const shared = await deps.sharedCalendar();
    if (shared !== null && ids.includes(shared)) throw new Error(SHARED_THERE);
    const list = await deps.makeConnector(calendar).calendars();
    const bookings = findCalendar(list, calendar.calendarId ?? "");
    const values = [...new Set(ids)].map((id) => {
      if (id === bookings?.id) throw new Error(BOOKINGS_GO_THERE);
      const picked = list.find((c) => c.id === id);
      if (picked === undefined) throw new Error(CALENDAR_GONE);
      // One the file names already keeps the way it is written there ("primary").
      return calendar.blockedCalendars.find((v) => findCalendar(list, v)?.id === id) ?? nameFor(list, picked);
    });
    const out = editSettings(md, { kind: "days_off_calendars", values });
    if (out === md) return saved(md);
    await put(md, out);
    return saved(out, { note: RULES_MAY_DIFFER });
  }

  /** Runs in the calendar queue: no sync or invite lands halfway, and the runs here are called directly. */
  async function saveLessonsCalendar(i: SaveIn, id: string, md: string): Promise<SaveOut> {
    const s = syncedSettings(md);
    const rules = rulesOf(md);
    const shared = await deps.sharedCalendar();
    if (id === shared) throw new Error(SHARED_THERE);
    const connector = deps.makeConnector(s.calendar);
    const list = await connector.calendars();
    const to = list.find((c) => c.id === id);
    if (to === undefined) throw new Error(CALENDAR_GONE);
    if (!to.canWrite) throw new Error(CANT_WRITE_THERE);
    if (s.calendar.blockedCalendars.some((v) => findCalendar(list, v)?.id === id)) throw new Error(DAYS_OFF_FROM_THERE);
    const named = s.calendar.calendarId ?? "";
    const from = findCalendar(list, named);
    if (from?.id === id) return saved(md);
    const out = editSettings(md, { kind: "lessons_calendar", value: nameFor(list, to) });
    const toName = to.name.trim() || to.id;

    // Back to the calendar an open move left: the way out when the new one can't be read, so nothing is
    // asked of that one. The sync there finds the recorded copies, drops the record and makes what was taken out.
    const unfinished = await openMove();
    if (unfinished !== null && unfinished.fromId === id && unfinished.account === s.calendar.account) {
      await refuseInvitesIn(to, toName, s);
      await put(md, out);
      const why = await syncAfterSwitch();
      return saved(out, { note: [backAgain(toName, from?.name.trim() || named), ...(why === null ? [] : [why])].join(" ") });
    }
    if (from === null) refuseTwoNamed(list, named);

    // The old calendar as it should be before anything leaves it. This run may also finish an earlier move.
    // Named there by hand, the shared calendar has no lessons, and a sync into it only refuses.
    if (from !== null && from.id !== shared) {
      const run = await deps.calendarRun();
      const why = run.ran ? (run.error ?? run.failures[0]?.why ?? null) : run.why;
      if (why !== null) throw new Error(why);
    }
    if ((await openMove()) !== null) throw new Error(MOVE_OPEN);
    // Before the question, which says nobody is emailed, and again on its answer.
    await refuseInvitesIn(to, toName, s);

    let record: MoveRecord | null = null;
    let ask: SaveAsk = { about: "calendar", from: named, to: toName, move: 0, stay: 0, missing: true };
    if (from !== null) {
      const fromName = from.name.trim() || from.id;
      const events = await deps.lessonEvents(connector, s.timeZone);
      const at = new Date().toISOString();
      const plan = planMove(events, await listBookings(await deps.bookingsDir(), rules), at, fromName);
      if (plan.refuse !== null) throw new Error(plan.refuse);
      ask = { ...ask, from: fromName, move: lessonCount(plan.move), stay: plan.stay, missing: false };
      // syncState is on only with an account.
      if (plan.move.length > 0) record = { account: s.calendar.account!, fromId: from.id, fromName, at, events: plan.move };
    }
    const token = tokenOf(i, ask);
    if (i.answer?.token !== token || i.answer.choice !== "move") return { status: "ask", token, ask };

    if (deps.stopped()) throw new Error(RELOADING);
    // Remembered before the switch, so a restart at any point after it still finishes the move.
    if (record !== null) await writeMove(deps.ownData, record);
    try {
      await put(md, out);
    } catch (cause) {
      // Left behind, it does no harm: the next sync finds its events in the calendar in use and drops it.
      if (record !== null) await writeMove(deps.ownData, null).catch(() => undefined);
      throw cause;
    }
    // Makes the lessons in the new calendar, then takes the old copies out. What fails is tried again by every later sync.
    const why = await syncAfterSwitch();
    return saved(out, why === null ? {} : { note: why });
  }

  /** Refuses a calendar that holds the app's own events with a guest, not over yet, or that can't be read: the first sync there could email them. */
  async function refuseInvitesIn(to: CalendarInfo, name: string, s: Settings): Promise<void> {
    const events = await deps.lessonEvents(deps.makeConnector({ ...s.calendar, calendarId: to.id }), s.timeZone);
    const invited = lessonCount(events.filter((e) => e.guests.length > 0 && Date.parse(e.endUtc) > Date.now()));
    if (invited > 0) throw new Error(invitesThere(name, invited));
  }

  /** The move not finished yet, or null; notes that can't be read refuse the change. */
  async function openMove(): Promise<MoveRecord | null> {
    try {
      return await readMove(deps.ownData);
    } catch (cause) {
      deps.warn(`Settings: a calendar change was refused: ${words(cause)}`);
      throw new Error(MOVE_UNREADABLE);
    }
  }

  /** The first sync of the calendar just switched to; what went wrong as a note, as the switch itself is saved. */
  const syncAfterSwitch = () => syncNote(notInYet);

  /** One sync now, inside the calendar queue: what went wrong in `say`'s words, or null. */
  async function syncNote(say: (lessons: number | null, why: string) => string): Promise<string | null> {
    const run = await deps.calendarRun();
    if (!run.ran) return say(null, run.why);
    if (run.error !== null) return say(null, run.error);
    return run.failures.length === 0 ? null : say(lessonCount(run.failures), run.failures[0].why);
  }

  /** Two calendars with the name: which one holds the lessons is a guess, and "not found" would leave its copies behind. */
  function refuseTwoNamed(list: CalendarInfo[], named: string): void {
    const same = (c: CalendarInfo) => c.name.trim().toLowerCase() === named.trim().toLowerCase();
    if (named.includes("@") || !list.some(same)) return;
    throw new Error(`Two calendars in your Google account are named "${named}". Give the one without your lessons another name in Google Calendar, then try again.`);
  }

  async function saveNow(i: SaveIn): Promise<SaveOut> {
    const { change } = i;
    const md = await readText();
    if (settingsHash(md) !== i.hash) throw new Error(CHANGED_BY_HAND);
    rulesOf(md);
    switch (change.kind) {
      case "prices":
        return savePrices(i, md);
      case "starts":
        return saveStarts(i, md);
      case "days_off_calendars":
        return saveDaysOff(change.values, md);
      case "lessons_calendar":
        return saveLessonsCalendar(i, change.value, md);
      default: {
        const out = editSettings(md, change);
        if (out === md) return saved(md);
        await put(md, out);
        return saved(out, change.kind === "one_day" ? { note: RULES_MAY_DIFFER } : {});
      }
    }
  }

  return {
    settings_get: async (): Promise<SettingsView> => viewOf(await readText()),

    settings_calendars: async (): Promise<SettingsCalendars> => {
      try {
        const { calendar } = syncedSettings(await readText());
        // Shown all the same: a save of it is refused.
        const shared = await deps.sharedCalendar().catch((cause: unknown) => {
          deps.warn(`Settings: the shared calendar can't be left out of the list: ${words(cause)}`);
          return null;
        });
        const calendars = (await deps.makeConnector(calendar).calendars()).filter((c) => c.id !== shared);
        const idOf = (value: string) => findCalendar(calendars, value)?.id ?? null;
        return { calendars, error: null, chosen: { bookings: idOf(calendar.calendarId ?? ""), daysOff: [...new Set(calendar.blockedCalendars.flatMap((v) => idOf(v) ?? []))] } };
      } catch (cause) {
        return { calendars: null, error: words(cause), chosen: { bookings: null, daysOff: [] } };
      }
    },

    settings_save: (i: SaveIn): Promise<SaveOut> => {
      // Always this way round: work in the settings queue never waits on the calendar queue.
      const work = () => deps.oneAtATime("settings.md", () => saveNow(i));
      // The two that touch events wait for a running sync or invite, and hold the next one back until they are done.
      const events = i.change.kind === "lessons_calendar" || (i.change.kind === "starts" && i.change.lessonMinutes !== undefined);
      return events ? deps.calendarQueue(work) : work();
    },
  };
}
