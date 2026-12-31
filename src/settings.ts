// The settings file beside bookings/: whose lessons these are, where, in what
// time zone, and the Google Calendar they go into. YAML frontmatter plus a short
// body for people. Pure: no file access.
import { isAbsolute, join, resolve, sep } from "node:path";
import { changesPath } from "./auto/learned";
import { frontmatter, isSafeId } from "./booking";
import { TEST_NUMBER_MISSING, TEST_NUMBER_OTHER } from "./send-words";
import { whatsappDigits } from "./whatsapp";
import { WEEKDAYS, type OneDayRule, type Weekday } from "./one-day";

export type ConnectorName = "gws" | "claude" | "off";
export type CalendarSettings = { connector: ConnectorName; account: string | null; calendarId: string | null; busyCalendars: string[]; allDayBlocks: string[]; blockedCalendars: string[]; colorId: string | null; gwsPath: string | null };
export type PlaceSettings = { name: string | null; place: string | null; timeZone: string };
export type Settings = PlaceSettings & { calendar: CalendarSettings; confirmHours: number };

const DEFAULT_CONFIRM_HOURS = 24;

function isTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Never throws: a bad value is left at its default, with a plain line in `problems`. `macZone` stands in for a missing time zone. */
export function parseSettings(md: string, macZone: string): { settings: Settings; problems: string[] } {
  const settings: Settings = {
    name: null,
    place: null,
    timeZone: macZone,
    calendar: { connector: "off", account: null, calendarId: null, busyCalendars: ["primary"], allDayBlocks: ["primary"], blockedCalendars: [], colorId: null, gwsPath: null },
    confirmHours: DEFAULT_CONFIRM_HOURS,
  };
  const problems: string[] = [];
  if (md.trim() === "") return { settings, problems };
  let raw: Record<string, unknown>;
  try {
    raw = frontmatter(md);
  } catch (cause) {
    problems.push(`The file can't be read (${(cause as Error).message.split("\n")[0]}). Ask Claude to fix it.`);
    return { settings, problems };
  }

  /** The value `read` makes of a field; a missing one is null, a bad one is null with a problem line. */
  const field = <T>(value: unknown, read: (v: unknown) => T | null, problem: string): T | null => {
    if (value === undefined || value === null) return null;
    const out = read(value);
    if (out === null) problems.push(problem);
    return out;
  };
  const text = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
  const path = (v: unknown) => {
    const t = text(v);
    return t?.startsWith("/") ? t : null;
  };
  const list = (v: unknown) => (Array.isArray(v) && v.every((x) => text(x) !== null) ? v.map((x) => text(x)!) : null);

  settings.name = field(raw.name, text, "name must be words, like Ann.");
  settings.place = field(raw.place, text, "place must be words, like Zermatt.");
  settings.timeZone = field(raw.time_zone, (v) => (typeof v === "string" && isTimeZone(v) ? v : null), `time_zone "${String(raw.time_zone)}" is not a time zone (write one like Europe/Zurich).`) ?? macZone;
  settings.confirmHours = field(raw.confirm_hours, (v) => (typeof v === "number" && v >= 1 && v <= 720 ? v : null), "confirm_hours must be a number from 1 to 720.") ?? DEFAULT_CONFIRM_HOURS;

  const section = field(raw.calendar, (v) => (typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null), "calendar must be a list of settings, one per line.");
  if (section === null) return { settings, problems };
  const c = settings.calendar;
  c.connector = field(section.connector, (v) => (v === "gws" || v === "claude" || v === "off" ? v : null), `calendar connector must be gws, claude or off, not "${String(section.connector)}".`) ?? "off";
  c.account = field(section.account, path, "calendar account must be an absolute path (it starts with /).");
  const missing = (value: unknown) => value === undefined || value === null;
  /** A setting with a newer key and an older one that still works: the one that is written, and a problem line for both. */
  const either = (key: string, old: string): unknown => {
    if (!missing(section[key]) && !missing(section[old])) problems.push(`Use ${key} or ${old}, not both.`);
    return section[key] ?? section[old];
  };
  const lessons = either("lessons_calendar", "calendar_id");
  c.calendarId = field(lessons, text, "lessons_calendar must be the calendar's name or id, as words.");
  c.busyCalendars = field(section.busy_calendars, list, "busy_calendars must be a list, like [primary].") ?? c.busyCalendars;
  c.allDayBlocks = field(section.all_day_blocks, list, "all_day_blocks must be a list, like [primary].") ?? c.allDayBlocks;
  c.blockedCalendars = field(either("days_off_calendars", "blocked_calendars"), list, "days_off_calendars must be a list, like [No lessons].") ?? c.blockedCalendars;
  c.colorId = field(section.color_id, (v) => (/^([1-9]|1[01])$/.test(String(v)) ? String(v) : null), "color_id must be empty or a number from 1 to 11.");
  c.gwsPath = field(section.gws_path, path, "gws_path must be an absolute path (it starts with /).");

  // The Mac's own zone would move every event when another Mac runs the sync.
  if (c.connector !== "off" && missing(raw.time_zone)) problems.push("time_zone is needed when the calendar is on, for example Europe/Zurich");
  if (c.connector !== "off" && missing(lessons)) problems.push("lessons_calendar is missing: say which calendar the lessons go into.");
  // Without it gws would sign in from its own default folder, which may be another account.
  if (c.connector === "gws" && missing(section.account)) problems.push("calendar account is missing: give the folder gws signs in from.");
  return { settings, problems };
}

// The rule's shape and label live in one-day.ts, which the page can import (this file can't: node:path).
export { pairLabel, type OneDayRule, type Weekday } from "./one-day";

const isWeekday = (v: unknown): v is Weekday => (WEEKDAYS as readonly unknown[]).includes(v);

/**
 * settings.md's one_day_per_week block. Never throws; no block is no rule, and a bad one is no rule
 * with one problem line. Kept apart from parseSettings: these problems must not turn calendar sync off.
 */
export function parseOneDayPerWeek(md: string): { rule: OneDayRule | null; problems: string[] } {
  const none = (...problems: string[]) => ({ rule: null, problems });
  if (md.trim() === "") return none();
  let block: unknown;
  try {
    block = frontmatter(md).one_day_per_week;
  } catch {
    return none(); // parseSettings reports a file that can't be read
  }
  if (block === undefined || block === null) return none();
  const { days, prefer = null } = (typeof block === "object" ? block : {}) as { days?: unknown; prefer?: unknown };
  if (!Array.isArray(days) || days.length !== 2 || !days.every(isWeekday) || days[0] === days[1]) return none("one_day_per_week days must be two different days, like [mon, fri].");
  if (prefer !== null && !(isWeekday(prefer) && days.includes(prefer))) return none("one_day_per_week prefer must be one of its two days.");
  return { rule: { days: [days[0], days[1]], prefer }, problems: [] };
}

/** Auto drafts: on or off, how long a client must be quiet, the three files, and chats the study never reads. */
export type AutoSettings = { on: boolean; quietMinutes: number; files: { voice: string | null; teaching: string; learned: string }; studySkip: string[] };
export const AUTO_DEFAULTS: AutoSettings = { on: false, quietMinutes: 2, files: { voice: null, teaching: "ai/teaching.md", learned: "ai/learned.md" }, studySkip: [] };

/** Where relative paths are compared when the lessons folder is not given. */
const STAND_IN_ROOM = "/lessons-folder";

/**
 * settings.md's auto_drafts block. Never throws; a bad value keeps its default with one problem
 * line. Kept apart from parseSettings, like one_day_per_week: these problems must not turn calendar sync off.
 * `room`: the lessons folder, so a full path into it is checked too (filesWritten).
 */
export function parseAutoDrafts(md: string, room?: string): { auto: AutoSettings; problems: string[]; present: boolean } {
  const auto: AutoSettings = { ...AUTO_DEFAULTS, files: { ...AUTO_DEFAULTS.files }, studySkip: [] };
  const problems: string[] = [];
  let block: unknown;
  try {
    block = md.trim() === "" ? undefined : frontmatter(md).auto_drafts;
  } catch {
    // parseSettings reports a file that can't be read
  }
  if (block === undefined || block === null) return { auto, problems, present: false };
  const isMap = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  /** A written value `read` accepts, else the default (with a problem line when it is written but bad). */
  const field = <T>(value: unknown, read: (v: unknown) => T | null, fallback: T, problem: string): T => {
    if (value === undefined || value === null) return fallback;
    const out = read(value);
    if (out === null) problems.push(`auto_drafts ${problem}`);
    return out ?? fallback;
  };
  const map = (v: unknown) => (isMap(v) ? v : null);
  const path = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
  const skip = (v: unknown) => {
    if (!Array.isArray(v) || v.length > 200) return null;
    const texts = v.map((x) => (typeof x === "string" ? x.trim() : ""));
    return texts.every((t) => t.length >= 1 && t.length <= 120) ? texts : null;
  };

  const section = field(block, map, {}, "must be a list of settings, one per line.");
  auto.on = field(section.on, (v) => (typeof v === "boolean" ? v : null), auto.on, "on must be true or false.");
  auto.quietMinutes = field(section.quiet_minutes, (v) => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 60 ? v : null), auto.quietMinutes, "quiet_minutes must be a whole number from 1 to 60.");
  const files = field(section.files, map, {}, "files must be a list of settings, one per line.");
  auto.files.voice = field(files.voice, path, auto.files.voice, "files voice must be a file path, as words.");
  auto.files.teaching = field(files.teaching, path, auto.files.teaching, "files teaching must be a file path, as words.");
  auto.files.learned = field(files.learned, path, auto.files.learned, "files learned must be a file path, as words.");
  auto.studySkip = field(section.study_skip, skip, auto.studySkip, "study_skip must be a list of names or numbers in quotes, like [Ben Jones].");
  filesWritten(auto.files, room ?? STAND_IN_ROOM, problems);
  return { auto, problems, present: true };
}

/**
 * The learning run writes the teaching file, the learned file and changes.md beside it: never
 * settings.md, the voice file, anything in bookings/, or one of the others. A path that would be one
 * of those keeps its default, with a problem line; a voice file that is then one of them is left out.
 * Paths are compared resolved, in any case (a Mac's disk ignores case).
 */
function filesWritten(files: AutoSettings["files"], room: string, problems: string[]): void {
  const at = (path: string) => resolve(resolveFile(room, path)).toLowerCase();
  const settingsAt = at("settings.md");
  const bookingsAt = at("bookings");
  const voiceAt = files.voice === null ? null : at(files.voice);
  /** Why the learning run may not write `path`, given the files it writes besides; null when it may. */
  const why = (path: string, besides: [string, string][]): string | null => {
    if (path === settingsAt) return "is settings.md";
    if (path === bookingsAt || path.startsWith(bookingsAt + sep)) return "is in bookings/";
    if (path === voiceAt) return "is the voice file";
    return besides.find(([other]) => other === path)?.[1] ?? null;
  };
  const refuse = (key: "teaching" | "learned", reason: string) => {
    // Already the default: only the voice file can be in its way, and that is left out below.
    if (at(files[key]) === at(AUTO_DEFAULTS.files[key])) return;
    problems.push(`auto_drafts files ${key} ${files[key]} ${reason}; the learning run writes it, so ${AUTO_DEFAULTS.files[key]} is used.`);
    files[key] = AUTO_DEFAULTS.files[key];
  };
  const learnedFiles = (): [string, string][] => [
    [at(files.learned), "is the learned file"],
    [changesPath(at(files.learned)), "is changes.md beside the learned file"],
  ];

  const changesWhy = why(changesPath(at(files.learned)), []);
  const learned = why(at(files.learned), []) ?? (changesWhy === null ? null : `has ${changesWhy.replace(/^is /, "")} as its changes.md`);
  if (learned !== null) refuse("learned", learned);
  const teaching = why(at(files.teaching), learnedFiles());
  if (teaching !== null) refuse("teaching", teaching);
  // The teaching file's default may be the learned file as written: then that goes back to its default too.
  const onTeaching = learnedFiles().find(([path]) => path === at(files.teaching));
  if (onTeaching !== undefined) refuse("learned", "is the teaching file");
  const written = [at(files.teaching), ...learnedFiles().map(([path]) => path)];
  if (voiceAt !== null && written.includes(voiceAt)) {
    problems.push(`auto_drafts files voice ${files.voice} is a file the learning run writes (teaching, learned or changes.md), so it is left out.`);
    files.voice = null;
  }
}

/** Reads one settings.md block's values; each problem line starts with `prefix`, the block's name. */
function blockReader(prefix: string, problems: string[]) {
  const missing = (value: unknown) => value === undefined || value === null;
  /** A written value `read` accepts, else the default (with a problem line when it is written but bad). */
  const field = <T>(value: unknown, read: (v: unknown) => T | null, fallback: T, problem: string): T => {
    if (missing(value)) return fallback;
    const out = read(value);
    if (out === null) problems.push(`${prefix} ${problem}`);
    return out ?? fallback;
  };
  const map = (v: unknown) => (typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  return { missing, field, map };
}

/**
 * The daily test run of sending: on or off, the test chat's booking and its number, the Macs, and the hours it may run.
 * `number`: digits only; null when it is not there, "" when it is there but bad, which no client's number equals.
 */
export type HealthCheck = { on: boolean; booking: string | null; number: string | null; macs: string[]; from: string; until: string };
export const HEALTH_DEFAULTS: HealthCheck = { on: false, booking: null, number: null, macs: [], from: "06:00", until: "22:00" };

/**
 * settings.md's health_check block. Never throws; any problem keeps the check off, so `on` always
 * comes with a booking and Macs. Kept apart from parseSettings, like auto_drafts.
 */
export function parseHealthCheck(md: string): { health: HealthCheck; problems: string[]; present: boolean } {
  const health: HealthCheck = { ...HEALTH_DEFAULTS, macs: [] };
  const problems: string[] = [];
  let block: unknown;
  try {
    block = md.trim() === "" ? undefined : frontmatter(md).health_check;
  } catch {
    // parseSettings reports a file that can't be read
  }
  if (block === undefined || block === null) return { health, problems, present: false };
  const { missing, field, map } = blockReader("health_check", problems);
  const booking = (v: unknown) => (typeof v === "string" && isSafeId(v) ? v : null);
  const macs = (v: unknown) => {
    if (!Array.isArray(v) || v.length < 1 || v.length > 4) return null;
    const names = v.map((x) => (typeof x === "string" ? x.trim() : ""));
    return names.every((n) => n.length >= 1 && n.length <= 60) ? names : null;
  };
  const time = (v: unknown) => (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);

  const section = field(block, map, {}, "must be a list of settings, one per line.");
  health.on = field(section.on, (v) => (typeof v === "boolean" ? v : null), health.on, "on must be true or false.");
  health.booking = field(section.booking, booking, health.booking, "booking must be a booking id, like your-test-booking.");
  const digits = typeof section.number === "string" ? whatsappDigits(section.number) : null;
  if (!missing(section.number)) health.number = digits !== null && /^[1-9]\d{6,14}$/.test(digits) ? digits : "";
  if (health.number === "") problems.push('health_check number must be a WhatsApp number in quotes, with + and the country code, like "+44 7700 900123".');
  health.macs = field(section.macs, macs, health.macs, "macs must be a list of Mac names, like [air, pro].");
  const beforeTimes = problems.length;
  health.from = field(section.from, time, health.from, 'from must be a time in quotes, like "06:00".');
  health.until = field(section.until, time, health.until, 'until must be a time in quotes, like "22:00".');
  // A bad time stands at its default, so the order is only judged when both read.
  if (problems.length === beforeTimes && health.from >= health.until) problems.push("health_check from must be before until.");
  // A booking or macs that is written but bad already has its own line.
  if (health.on && (missing(section.booking) || missing(section.macs))) problems.push("health_check on: true needs a booking and macs.");
  if (problems.length > 0) health.on = false;
  return { health, problems, present: true };
}

/** Why a run that starts by itself may not open this client's chat (digits), or null: it is the test number's only. A repair's runs need the number. */
export function testNumberProblem(own: string | null, client: string | null, needed: boolean): string | null {
  if (own === null) return needed ? TEST_NUMBER_MISSING : null;
  return own !== "" && own === client ? null : TEST_NUMBER_OTHER;
}

/** The repair AI: on or off, the plugin's folder, how many repairs a day, how it tells the owner, and the scan script. */
export type RepairSettings = { on: boolean; repo: string | null; perDay: number; tell: "push" | "notices"; scan: string | null };
export const REPAIR_DEFAULTS: RepairSettings = { on: false, repo: null, perDay: 3, tell: "push", scan: null };

/**
 * settings.md's repair block. Never throws; any problem keeps repair off, so `on` always comes with
 * a repo. A path that starts with ~/ is under `home`. Kept apart from parseSettings, like health_check.
 */
export function parseRepairBlock(md: string, home: string): { repair: RepairSettings; problems: string[]; present: boolean } {
  const repair: RepairSettings = { ...REPAIR_DEFAULTS };
  const problems: string[] = [];
  let block: unknown;
  try {
    block = md.trim() === "" ? undefined : frontmatter(md).repair;
  } catch {
    // parseSettings reports a file that can't be read
  }
  if (block === undefined || block === null) return { repair, problems, present: false };
  const { missing, field, map } = blockReader("repair", problems);
  /** A full path once ~/ is `home`, with no quote, backtick, $, backslash or line break. */
  const path = (v: unknown) => {
    if (typeof v !== "string") return null;
    const written = v.trim();
    const full = written.startsWith("~/") ? join(home, written.slice(2)) : written;
    return isAbsolute(full) && !/["'`$\\\r\n]/.test(full) ? full : null;
  };

  const section = field(block, map, {}, "must be a list of settings, one per line.");
  repair.on = field(section.on, (v) => (typeof v === "boolean" ? v : null), repair.on, "on must be true or false.");
  // bb names a folder without a slash at its end.
  repair.repo = field(section.repo, (v) => path(v)?.replace(/(?<=.)\/+$/, "") ?? null, repair.repo, "repo must be the full path of the plugin's folder, like ~/Projects/bb-plugin-lessons.");
  repair.perDay = field(section.per_day, (v) => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 3 ? v : null), repair.perDay, "per_day must be a whole number from 1 to 3.");
  repair.tell = field(section.tell, (v) => (v === "push" || v === "notices" ? v : null), repair.tell, "tell must be push or notices.");
  repair.scan = field(section.scan, path, repair.scan, "scan must be the full path of a scan script, or left out.");
  // A repo that is written but bad already has its own line.
  if (repair.on && missing(section.repo)) problems.push("repair on: true needs a repo.");
  if (problems.length > 0) repair.on = false;
  return { repair, problems, present: true };
}

/** A file named in settings.md: an absolute path as written, else under the lessons folder. */
export const resolveFile = (room: string, path: string): string => (isAbsolute(path) ? path : join(room, path));

/** The instructor's own notes: the markdown under settings.md's frontmatter, trimmed. "" when there is none (or no frontmatter). */
export function settingsNotes(md: string): string {
  const text = md.replace(/\r\n/g, "\n");
  const m = /^---\n[\s\S]*?\n---[ \t]*(?:\n|$)/.exec(text);
  return m === null ? "" : text.slice(m[0].length).trim();
}

/** on: the sync may write. dryRunOk: account and the lesson calendar are good enough to read (dry run works while off). */
export function syncState(s: Settings, problems: string[]): { on: boolean; dryRunOk: boolean; why: string | null } {
  const dryRunOk = problems.length === 0 && s.calendar.account !== null && s.calendar.calendarId !== null;
  const why =
    problems.length > 0
      ? `Calendar sync is off: settings.md has a problem: ${problems[0]}`
      : s.calendar.connector === "off"
        ? "Calendar sync is off (settings.md)"
        : s.calendar.connector === "claude"
          ? "The claude connector isn't built yet"
          : null;
  return { on: why === null, dryRunOk, why };
}
