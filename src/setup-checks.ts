// What `bb lessons setup` looks at for each part, and the words for what is missing. Everything is asked
// again each time and nothing is kept. Reads only: nothing is sent, synced, made or changed. An answer
// holds no name of a client or an instructor, no number, no address and no message.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { bbEnv } from "./bb-env";
import { agentFolderStands } from "./agent-folder";
import { loadAutoFiles } from "./auto/inputs";
import { frontmatter, frontmatterError } from "./booking";
import { parseMacs } from "./chat";
import type { CalendarConnector, CalendarInfo } from "./connector";
import type { HealthState } from "./health";
import { parseInstructors } from "./instructors";
import type { PhoneLink } from "./phone";
import { pluginPart } from "./plugin-folder";
import { withTestNumber } from "./repair";
import type { MacCheck } from "./pick-mac";
import { parseRules } from "./rules";
import type { MacState } from "./send-contract";
import type { Finding, PartId } from "./setup-parts";
import { parseAutoDrafts, parseHealthCheck, parseOneDayPerWeek, parseRepairBlock, parseSettings, settingsNotes, syncState, testNumberProblem, type CalendarSettings, type HealthCheck } from "./settings";
import { whatsappDigits } from "./whatsapp";

/** Claude Code on this Mac, as `claude auth status` says it. "unknown": it runs, but doesn't say. */
export type ClaudeStands = "ready" | "signed-out" | "missing" | "unknown";
/** What drafts and the Agent still need of Claude Code; null when nothing is known to be missing. */
const claudeMissing = (claude: ClaudeStands): string | null =>
  claude === "missing"
    ? "Claude Code isn't on the Mac the bb server runs on, or bb can't find it: install it, or set its full path (claudePath) in the plugin settings."
    : claude === "signed-out"
      ? "Claude Code isn't signed in on the Mac the bb server runs on: run claude auth login there."
      : null;
export type SetupDeps = {
  /** The plugin settings, read now. */
  settings: () => Promise<{ lessonsPath: string; readMacs: string; dispatchProject: string; dispatchHost: string; clientPush: boolean }>;
  /** The Agent folder, with its default filled in. */
  agentWorkspace: () => Promise<string>;
  macZone: string;
  home: string;
  now: () => Date;
  /** Throws when the bookings can't be read. */
  bookings: () => Promise<unknown>;
  /** One booking's client number as written; throws when there is no such booking. */
  bookingNumber: (id: string) => Promise<string | null>;
  /** False when the folder was set after the plugin started: the page does not follow its files yet. */
  watching: () => Promise<boolean>;
  /** bb's machines. */
  hosts: () => Promise<{ id: string; status: string }[]>;
  primaryHostId: () => Promise<string | null>;
  projects: () => Promise<{ id: string }[]>;
  /** Opens WhatsApp's chat database on that Mac; throws when it can't. */
  openWhatsApp: (hostId: string) => Promise<unknown>;
  macChecks: () => Promise<MacCheck[]>;
  /** A real message has gone out through Lessons Sender. */
  sentOne: () => Promise<boolean>;
  connector: (c: CalendarSettings) => Pick<CalendarConnector, "calendars">;
  /** The last calendar run since the plugin started: why it failed as a whole, and how many lessons did not get in. Null: none has finished. */
  lastSync: () => { error: string | null; failed: number } | null;
  claude: () => Promise<ClaudeStands>;
  /** The one-time study has finished once. */
  studied: () => Promise<boolean>;
  phoneLink: () => Promise<PhoneLink>;
  /** How many phones have bb's app with notifications; null when bb doesn't say. */
  phones: () => Promise<number | null>;
  health: () => Promise<{ cfg: HealthCheck; present: boolean; problems: string[]; state: HealthState }>;
};

const done = (...notes: (string | null)[]): Finding => {
  const note = notes.filter((n) => n !== null).join(" ");
  return { state: "done", ...(note === "" ? {} : { note }) };
};
const started = (missing: string, note?: string): Finding => ({ state: "started", missing, ...(note === undefined ? {} : { note }) });
const off = (missing: string): Finding => ({ state: "off", missing });

const SIGN_IN_NOW = "No Google Calendar yet. The Google sign-in can be done now; the calendar block waits for settings.md, which comes with the page.";
const PAGE_FIRST = "The page comes first: see the page line.";
const SETTINGS_FIRST = "Fix settings.md first: the page line says what is wrong.";
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const names = (macs: { mac: string }[]) => macs.map((m) => m.mac).join(" and the ");

/** A file in the lessons folder; null when it isn't there. */
async function textOf(folder: string, name: string): Promise<string | null> {
  try {
    return await readFile(join(folder, name), "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw cause;
  }
}

/** A calendar as settings.md names it, found the way the sync finds it: an id, or a name that only one calendar has. */
function findCalendar(list: CalendarInfo[], value: string): CalendarInfo | "none" | "two" {
  const name = value.trim();
  if (name === "primary") return list.find((c) => c.primary) ?? "none";
  if (name.includes("@")) return list.find((c) => c.id === name) ?? "none";
  const called = (same: (n: string) => boolean) => list.filter((c) => same(c.name.trim()));
  const exact = called((n) => n === name);
  const found = exact.length > 0 ? exact : called((n) => n.toLowerCase() === name.toLowerCase());
  return found.length === 0 ? "none" : found.length > 1 ? "two" : found[0]!;
}

/** What the connector's own words mean for a person; theirs can hold a folder, these don't. Null: none of the known ones. */
function googleWhy(said: string): string | null {
  if (/needs access/.test(said)) return "The Google sign-in has no calendar permission: sign in again and tick every box.";
  if (/sign-in has run out/.test(said)) return "The Google sign-in has run out: sign in again.";
  if (/gws is not on this machine/.test(said)) return "The gws command isn't on the Mac the bb server runs on: install it there.";
  if (/could not be reached|no answer/.test(said)) return "Google could not be reached: check the internet connection.";
  return null;
}

const linesOf = (md: string) => settingsNotes(md).split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));
/**
 * How settings.md stands against the template it was copied from. `untouched`: the example person, in the
 * example place, with the example test booking still there. A page made from answers has no such booking,
 * so a real Alex is never taken for the example. `rules`: whose the rules under the settings are.
 */
async function againstTemplate(md: string): Promise<{ untouched: boolean; rules: "own" | "examples" | "none" }> {
  const from = pluginPart("template", "settings.md");
  const template = from === null ? "" : await readFile(join(from, "settings.md"), "utf8");
  const who = (text: string) => {
    const { name, place } = parseSettings(text, "UTC").settings;
    return JSON.stringify([name, place, parseHealthCheck(text).health.booking]);
  };
  const [examples, rules] = [linesOf(template), linesOf(md)];
  return { untouched: template !== "" && who(md) === who(template), rules: rules.length === 0 ? "none" : rules.every((l) => examples.includes(l)) ? "examples" : "own" };
}

/** The next thing for Lessons Sender on one Mac, or null when it is set up. Passing things (locked, in use) are not setup. */
function senderMissing(mac: string, s: MacState): string | null {
  if (!s.senderFresh) return `Lessons Sender isn't running on the ${mac}: log in there, or install it again.`;
  if (s.axTrusted !== true) return `Turn on Lessons Sender on the ${mac}, in System Settings, Privacy & Security, Accessibility.`;
  if (!s.versionProven) return `No test run has passed with the WhatsApp now on the ${mac}: turn on Lessons Sender under Full Disk Access too, then bb lessons send-test.`;
  return null;
}

const DAY_MS = 86_400_000;
/** A check that passed longer ago than this no longer says that sending works. */
const PASS_FRESH_MS = 2 * DAY_MS;

export function setupChecks(d: SetupDeps): Record<PartId, () => Promise<Finding>> {
  const folderOf = async () => (await d.settings()).lessonsPath.trim();
  /** settings.md, or what to say when there is none that can be read. */
  const settingsText = async (): Promise<{ folder: string; md: string } | { stop: Finding }> => {
    const folder = await folderOf();
    const md = folder === "" ? null : await textOf(folder, "settings.md");
    if (md === null) return { stop: off(PAGE_FIRST) };
    return frontmatterError(md) === null ? { folder, md } : { stop: started(SETTINGS_FIRST) };
  };

  return {
    page: async () => {
      const folder = await folderOf();
      if (folder === "") return off("No Lessons folder yet: bb lessons setup page makes it from the person's answers.");
      if (!existsSync(folder)) return started("The Lessons folder in the plugin settings isn't there: correct it, or make it with bb lessons setup page.");
      if (!existsSync(join(folder, "bookings"))) return started("The Lessons folder has no bookings folder in it: make it, or correct Lessons folder in the plugin settings.");
      const md = await textOf(folder, "settings.md");
      if (md === null) return started("The Lessons folder has no settings.md.");
      const { settings, problems } = parseSettings(md, d.macZone);
      const problem = [...parseRules(md).problems, ...problems, ...parseOneDayPerWeek(md).problems][0];
      if (problem !== undefined) return started(`Fix settings.md: ${problem}`);
      if (settings.name === null || settings.place === null) return started(`settings.md has no ${settings.name === null ? "name" : "place"}.`);
      const { untouched, rules } = await againstTemplate(md);
      if (untouched) return started("settings.md is still the examples: put in the person's own name, place, times, prices and rules.");
      await d.bookings();
      if (!(await d.watching())) return started("Run bb plugin reload lessons, so the page follows its files.");
      return done(rules === "own" ? null : rules === "none" ? "No rules of their own under the settings yet." : "The rules under the settings are still the examples, and drafts follow them: put in the person's own.");
    },

    whatsapp: async () => {
      const written = (await d.settings()).readMacs.trim();
      if (written === "") return off('No Mac is set: fill in "Macs to read WhatsApp from" (readMacs) in the plugin settings, as <machine id>=<name>.');
      const macs = parseMacs(written);
      if (macs.length === 0) return started('"Macs to read WhatsApp from" (readMacs) can\'t be read: write it as <machine id>=<name>, with an id from bb machine list.');
      const hosts = new Map((await d.hosts()).map((h) => [h.id, h.status]));
      const unknown = macs.filter((m) => !hosts.has(m.hostId));
      if (unknown.length > 0) return started(`bb has no machine with the id set for the ${names(unknown)}: take it from bb machine list.`);
      const away = macs.filter((m) => hosts.get(m.hostId) === "disconnected");
      const here = macs.filter((m) => !away.includes(m));
      if (here.length === 0) return started(`The ${names(away)} isn't connected to bb: wake it and open bb there.`);
      const [none, shut]: [typeof macs, typeof macs] = [[], []];
      // No chats there at all is mostly WhatsApp itself: no Mac permission mends that.
      await Promise.all(here.map((m) => d.openWhatsApp(m.hostId).catch((cause: unknown) => void (/isn't on this Mac/.test(String(cause)) ? none : shut).push(m))));
      if (none.length > 0) return started(`No WhatsApp chats are found on the ${names(none)}. First see if the WhatsApp app there shows the person's chats: if not, install it and link it with the phone. If it does, turn on bb in System Settings, Privacy & Security, Full Disk Access.`);
      if (shut.length > 0) return started(`WhatsApp's chats can't be opened on the ${names(shut)}: turn on bb in System Settings, Privacy & Security, Full Disk Access.`);
      return done(away.length === 0 ? null : `Not checked: the ${names(away)} isn't connected to bb.`);
    },

    calendar: async () => {
      if ((await folderOf()) === "") return off(SIGN_IN_NOW);
      const read = await settingsText();
      if ("stop" in read) return read.stop;
      const block = frontmatter(read.md).calendar;
      if (block === undefined || block === null) return off("settings.md has no calendar block yet. If the Google sign-in works already, add the block now; else sign in first.");
      const { settings, problems } = parseSettings(read.md, d.macZone);
      const c = settings.calendar;
      if (problems.length > 0) return started(`Fix settings.md: ${problems[0]}`);
      if (c.connector === "off") return off("The calendar block in settings.md says connector: off. With connector: gws it is on.");
      const { on, why } = syncState(settings, problems);
      if (!on) return started(why ?? "Calendar sync is off.");
      let list: CalendarInfo[];
      try {
        list = await d.connector(c).calendars();
      } catch (cause) {
        return started(googleWhy(cause instanceof Error ? cause.message : "") ?? "Google gave no list of calendars: check that gws is signed in from the account folder in settings.md.");
      }
      const lessons = findCalendar(list, c.calendarId!);
      if (lessons === "none") return started("The lessons_calendar in settings.md isn't in this Google account: make it, or correct its name.");
      if (lessons === "two") return started("Two calendars have the name under lessons_calendar: put that calendar's id in settings.md instead.");
      if (!lessons.canWrite) return started("This Google account may not write in the calendar under lessons_calendar.");
      const byId: string[] = [];
      for (const [key, values] of [["days_off_calendars", c.blockedCalendars], ["busy_calendars", c.busyCalendars]] as const) {
        const gone = values.filter((v) => typeof findCalendar(list, v) === "string");
        // An id is read as it is, in the list or not (idOf in gws-calendar.ts); a name is only found in the list.
        if (gone.some((v) => !v.includes("@"))) return started(`A calendar under ${key} in settings.md isn't in this Google account, or two have its name.`);
        if (gone.length > 0) byId.push(`A calendar given by its id under ${key} isn't in this account's list, so it wasn't checked.`);
      }
      const last = d.lastSync();
      if (last === null) return started("No calendar sync has finished since the plugin started: one runs by itself in a few seconds, or run bb lessons calendar sync.");
      if (last.error !== null) return started(`The last calendar sync failed: ${googleWhy(last.error) ?? last.error} Try again with bb lessons calendar sync.`);
      if (last.failed > 0) return started(`The last sync could not write ${count(last.failed, "lesson")}: bb lessons calendar status says which and why.`);
      return done(c.blockedCalendars.length === 0 ? "No calendar for days off is set (days_off_calendars)." : null, ...byId);
    },

    sending: async () => {
      if (parseMacs((await d.settings()).readMacs).length === 0) return off("WhatsApp comes first: see the whatsapp line.");
      const checks = await d.macChecks();
      const answered = checks.flatMap((c) => (c.state === null ? [] : [{ mac: c.mac, s: c.state }]));
      const silent = checks.filter((c) => c.state === null);
      if (answered.length === 0) return started(`The ${names(silent)} didn't answer: wake it and open bb there.`);
      const there = answered.filter((a) => a.s.senderInstalled);
      if (there.length === 0) return off(`Lessons Sender isn't installed on the ${names(answered)}.`);
      for (const { mac, s } of there) {
        const missing = senderMissing(mac, s);
        if (missing !== null) return started(missing);
      }
      if (!(await d.sentOne())) return started("No message has gone out through it yet: the person taps Send once, in a booking for a number of their own.");
      const limited = there.find((a) => a.s.allowJids !== null);
      if (limited !== undefined) return started(`Lessons Sender on the ${limited.mac} may send to ${count(limited.s.allowJids!.length, "chat")} only: after a yes, install.py allow-all lets it send to any client.`);
      const closed = there.filter((a) => !a.s.whatsappRunning);
      return done(
        `Groups: ${there.some((a) => a.s.groups) ? "on" : "off"}. Making groups: ${there.some((a) => a.s.create && a.s.createProven) ? "on" : there.some((a) => a.s.create) ? "on, but its test run hasn't passed" : "off"}.`,
        closed.length === 0 ? null : `WhatsApp is closed on the ${names(closed)} now.`,
        silent.length === 0 ? null : `Not checked: the ${names(silent)}.`,
      );
    },

    drafts: async () => {
      const read = await settingsText();
      if ("stop" in read) return read.stop;
      const { auto, problems } = parseAutoDrafts(read.md, read.folder);
      if (problems.length > 0) return started(`Fix settings.md: ${problems[0]}`);
      if (!auto.on) return off("Auto drafts are off. They need the whatsapp line done and Claude Code; then on: true under auto_drafts in settings.md turns them on.");
      if (parseMacs((await d.settings()).readMacs).length === 0) return started("Drafts need WhatsApp: see the whatsapp line.");
      const claude = await d.claude();
      const wanting = claudeMissing(claude);
      if (wanting !== null) return started(wanting);
      // The learned and teaching files are made when they are first needed.
      const gone = (await loadAutoFiles(read.folder, auto.files)).files.find((f) => f.state === "unreadable" || (f.state === "missing" && f.key === "voice"));
      if (gone !== undefined) return started(`The ${gone.key} file under auto_drafts in settings.md ${gone.state === "missing" ? "isn't there" : "can't be read"}.`);
      return done((await d.studied()) ? null : "The one-time study of their own messages hasn't run: bb lessons study, only after a yes.", claude === "unknown" ? "Claude Code didn't say whether it is signed in: the first draft will show." : null);
    },

    agent: async () => {
      const s = await d.settings();
      const [project, mac] = [s.dispatchProject.trim(), s.dispatchHost.trim()];
      const folder = s.lessonsPath.trim();
      if (project === "" && mac === "") return off(folder === "" ? PAGE_FIRST : "No Agent project (dispatchProject) and no Agent Mac (dispatchHost) in the plugin settings.");
      if (project === "") return started("No Agent project (dispatchProject) in the plugin settings.");
      if (mac === "") return started("No Agent Mac (dispatchHost) in the plugin settings.");
      const [projects, hosts, primary] = await Promise.all([d.projects(), d.hosts(), d.primaryHostId()]);
      if (!projects.some((p) => p.id === project)) return started("bb has no project with the id under Agent project (dispatchProject).");
      const host = hosts.find((h) => h.id === mac);
      if (host === undefined) return started("bb has no machine with the id under Agent Mac (dispatchHost): take it from bb machine list.");
      if (primary !== null && primary !== mac) return started("The Agent Mac (dispatchHost) must be the Mac the bb server runs on.");
      if (host.status === "disconnected") return started("The Agent Mac isn't connected to bb.");
      if (folder === "") return started(PAGE_FIRST);
      const stands = agentFolderStands(resolve(folder), await d.agentWorkspace());
      if (typeof stands === "object") return started(stands.problem);
      const claude = await d.claude();
      const wanting = claudeMissing(claude);
      if (wanting !== null) return started(wanting);
      return done(stands === "not made" ? "Its locked-down folder is made at the first question." : null, claude === "unknown" ? "Claude Code didn't say whether it is signed in: the first question will show." : null);
    },

    phone: async () => {
      const [link, phones, { clientPush }] = await Promise.all([d.phoneLink(), d.phones(), d.settings()]);
      if (link.url === null && link.why === "off") return off("bb can't be reached from outside: bb connect status says whether it needs a sign-in to a bb account (bb account login) or is only turned off.");
      if (link.url === null) return started("bb didn't say how it is reached from outside: see bb connect status.");
      const seen = phones === null ? "bb didn't say if a phone has its app." : phones === 0 ? "No phone has bb's app with notifications yet, so none arrives while bb is closed." : `bb's app with notifications is on ${count(phones, "phone")}.`;
      return started("Ask the person if the Lessons icon is on their phone and opens Lessons: no program can see that.", `Remote access is on. ${seen}${clientPush ? "" : " Notify me when a client writes (clientPush) is off."}`);
    },

    instructors: async () => {
      const folder = await folderOf();
      if (folder === "") return off(PAGE_FIRST);
      const { book, problems, numberProblems } = parseInstructors((await textOf(folder, "instructors.md")) ?? "");
      // The reader's own words name people.
      if (problems.length > 0) return started("instructors.md can't be read in full: the Commission tab says what is wrong.");
      const real = book.instructors.filter((i) => !i.sample);
      if (real.length === 0) return off("No other instructor is added: bb lessons instructor add.");
      if (numberProblems.length > 0) return started("A number or Google address in instructors.md is wrong: the Commission tab says which.");
      const bare = real.filter((i) => i.whatsapp === null).length;
      return done(`${count(real.length, "instructor")}, usual commission ${book.default_percent}%.`, bare === 0 ? null : `${bare} without a WhatsApp number.`, "Only the person turns on sharing open times, on the instructor's Calendar tab.");
    },

    check: async () => {
      const read = await settingsText();
      if ("stop" in read) return read.stop;
      const { cfg, present, problems, state } = await d.health();
      if (problems.length > 0) return started(`Fix health_check in settings.md: ${problems[0]}`);
      if (!present || !cfg.on) return off("The daily check is off: it needs sending, a booking for a second number of their own, and on: true under health_check in settings.md.");
      let client: string | null;
      try {
        client = await d.bookingNumber(cfg.booking!);
      } catch {
        return started("The test booking under health_check in settings.md can't be read, or isn't there.");
      }
      if (testNumberProblem(cfg.number, whatsappDigits(client), false) !== null) return started("The test booking's client doesn't have the number under health_check in settings.md.");
      for (const m of Object.values(state.macs)) {
        if (m.failed !== null) return started(`The check on the ${m.label} failed: bb lessons health says why.`);
        if (m.passAt === null) return started(`No check has passed on the ${m.label} yet: after a yes, bb lessons health run ${m.label.toLowerCase()}.`);
        const age = d.now().getTime() - Date.parse(m.passAt);
        if (!(age <= PASS_FRESH_MS)) return started(`The last check that passed on the ${m.label} is ${Math.floor(age / DAY_MS)} days old: bb lessons health says why it waits.`);
      }
      const repair = withTestNumber(parseRepairBlock(read.md, d.home), cfg.number);
      if (repair.problems.length > 0) return started(`Fix repair in settings.md: ${repair.problems[0]}`);
      return done(cfg.number === null ? "No number under health_check, so any client in the test booking would be opened." : null, `The repair AI is ${repair.repair.on ? "on" : "off"}.`);
    },
  };
}

/** What a command printed, whatever it came to; null when it isn't there or didn't answer. */
const printed = (cmd: string, args: string[], env = process.env): Promise<{ out: string; missing: boolean }> =>
  new Promise((done) => {
    try {
      execFile(cmd, args, { timeout: 10_000, env }, (error, stdout) => done({ out: String(stdout), missing: (error as NodeJS.ErrnoException | null)?.code === "ENOENT" }));
    } catch {
      done({ out: "", missing: true });
    }
  });

/** From what `claude auth status` printed. Only its yes or no is read: the rest holds an address. */
export function claudeSaid(out: string): ClaudeStands {
  try {
    const { loggedIn } = JSON.parse(out) as { loggedIn?: unknown };
    return loggedIn === true ? "ready" : loggedIn === false ? "signed-out" : "unknown";
  } catch {
    return "unknown";
  }
}
export async function readClaude(claudePath: string, env: Record<string, string>): Promise<ClaudeStands> {
  const { out, missing } = await printed(claudePath, ["auth", "status"], env);
  return missing ? "missing" : claudeSaid(out);
}

/** How many phones `bb push-notifications list --json` printed; null when that isn't what it printed. */
export function phonesIn(out: string): number | null {
  try {
    const { subscriptions } = JSON.parse(out) as { subscriptions?: unknown };
    return Array.isArray(subscriptions) ? subscriptions.length : null;
  } catch {
    return null;
  }
}
export const readPhones = async (): Promise<number | null> => phonesIn((await printed(process.env.BB_CLI || "bb", ["push-notifications", "list", "--json"], bbEnv())).out);
