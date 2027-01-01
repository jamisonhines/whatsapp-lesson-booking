// `bb lessons setup page`: a new lessons folder from a person's answers. It is a copy of the plugin's
// template/ without the samples and with settings.md filled in, its notes kept. It is made beside its
// place and moved there whole, so a folder is there complete or not at all.
import { randomUUID } from "node:crypto";
import { cp, lstat, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { checkPath } from "./agent-folder";
import { parseDaysOff } from "./daysoff";
import { formatInstructors, parseInstructors } from "./instructors";
import { parseRules, type PriceTier } from "./rules";
import { editSettings, str } from "./settings-edit";
import { parseAutoDrafts, parseHealthCheck, parseOneDayPerWeek, parseRepairBlock, parseSettings } from "./settings";

export type PageAnswers = { folder: string; name: string; place: string; timeZone: string; currency: string; minutes: number; starts: string[]; tiers: PriceTier[] };

export const PAGE_USAGE = [
  "bb lessons setup page --folder <full path> --name <first name> --place <place> --currency <USD> --minutes <n> --starts 09:00,11:00,14:00 --prices 120,160,200,240 [--from-3 110,150,190,230] [--time-zone <Europe/Zurich>]",
  "  Makes the lessons folder: a new one, in a folder that is there already. Put words with spaces in quotes.",
  "  --prices: one whole lesson for 1 person, 2 people, 3 people and so on. As many prices as people allowed on a lesson.",
  "  --from-3: the prices once a trip has 3 or more lessons, as many as in --prices. Any number of lessons: --from-5, --from-10. Leave it out with no such discount.",
  "  --time-zone: the Mac's own when left out.",
].join("\n");

const FLAGS = ["--folder", "--name", "--place", "--time-zone", "--currency", "--minutes", "--starts", "--prices"];
const NEEDED = FLAGS.filter((f) => f !== "--time-zone");
const FROM = /^--from-([1-9]\d{0,3})$/;

/** The answers as typed, each refused in plain words when it can't be one. */
export function readAnswers(args: string[], macZone: string): PageAnswers {
  const given = new Map<string, string>();
  for (let i = 0; i < args.length; i += 1) {
    const [, flag, glued] = /^(--[a-z0-9-]+)(?:=([\s\S]*))?$/.exec(args[i]!) ?? [];
    if (flag === undefined) throw new Error(`"${args[i]}" belongs to no answer. Put words with spaces in quotes.`);
    if (!FLAGS.includes(flag) && !FROM.test(flag)) throw new Error(`There is no ${flag}.\n${PAGE_USAGE}`);
    const value = glued ?? args[(i += 1)];
    if (value === undefined || value.trim() === "" || value.startsWith("--")) throw new Error(`${flag} needs a value.`);
    if (given.has(flag)) throw new Error(`${flag} is there twice.`);
    given.set(flag, value.trim());
  }
  const missing = NEEDED.filter((f) => !given.has(f));
  if (missing.length > 0) throw new Error(`Missing: ${missing.join(", ")}.\n${PAGE_USAGE}`);
  const get = (flag: string) => given.get(flag)!;
  const list = (flag: string) => get(flag).split(",").map((x) => x.trim());

  const words = (flag: string) => {
    const v = get(flag);
    if (v.length > 80 || /[\u0000-\u001f\u007f]/.test(v)) throw new Error(`${flag} must be one short line.`);
    return v;
  };
  const [name, place] = [words("--name"), words("--place")];
  const timeZone = given.get("--time-zone") ?? macZone;
  // An offset like +02:00 reads too, but is wrong for half the year.
  if (!/^[A-Za-z]/.test(timeZone) || parseSettings(`---\ntime_zone: ${JSON.stringify(timeZone)}\n---\n`, "UTC").problems.length > 0) throw new Error(`"${timeZone}" is not a time zone: write one like Europe/Zurich.`);
  const currency = get("--currency").toUpperCase();
  if (!Intl.supportedValuesOf("currency").includes(currency)) throw new Error(`"${get("--currency")}" is not a currency: write its 3 letters, like USD or EUR.`);
  if (!/^\d+$/.test(get("--minutes"))) throw new Error("--minutes must be a whole number, like 120.");
  const starts = list("--starts").map((t) => (/^\d:\d\d$/.test(t) ? `0${t}` : t));
  if (!starts.every((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) throw new Error("--starts must be times like 09:00,11:00,14:00.");
  const row = (flag: string, fromLessons: number): PriceTier => {
    const prices = list(flag);
    if (!prices.every((p) => /^\d+(\.\d{1,2})?$/.test(p))) throw new Error(`${flag} must be prices like 120,160,200,240, numbers only.`);
    return { fromLessons, byPeople: prices.map(Number) };
  };
  const tiers = [row("--prices", 1)];
  for (const flag of given.keys()) {
    const from = FROM.exec(flag)?.[1];
    if (from === undefined) continue;
    if (from === "1") throw new Error("--from-1 is what --prices is for.");
    const tier = row(flag, Number(from));
    if (tier.byPeople.length !== tiers[0]!.byPeople.length) throw new Error(`${flag} must have as many prices as --prices (${tiers[0]!.byPeople.length}).`);
    tiers.push(tier);
  }
  tiers.sort((a, b) => a.fromLessons - b.fromLessons);
  return { folder: get("--folder"), name, place, timeZone, currency, minutes: Number(get("--minutes")), starts: starts.sort(), tiers };
}

/** The text with the one line `line` finds put as `to`; the template lost it when there is not exactly one. */
function oneLine(md: string, line: RegExp, to: string): string {
  if ((md.match(new RegExp(line, "gm")) ?? []).length !== 1) throw new Error("The plugin's template/settings.md is not as this command knows it, so nothing was made.");
  return md.replace(new RegExp(line, "m"), () => to);
}

/** The template's settings.md with the answers in it. What is only an example in it goes: each becomes a note, and the own rules are empty. */
export function fillSettings(template: string, a: PageAnswers): string {
  let md = oneLine(template, /^name: .*$/, `name: ${str(a.name)}`);
  md = oneLine(md, /^place: .*$/, `place: ${str(a.place)}`);
  md = oneLine(md, /^time_zone: .*$/, `time_zone: ${str(a.timeZone)}`);
  md = oneLine(md, /^ {2}booking: .*$/, "  # booking: <the id of that booking>");
  md = oneLine(md, /^ {2}number: .*$/, '  # number: "+<country code and number>"');
  md = oneLine(md, /^ {2}macs: .*$/, "  # macs: [<a word of the Mac's name>]");
  md = oneLine(md, /^ {2}repo: .*$/, "  # repo: <the full path of that folder>");
  md = editSettings(md, { kind: "starts", starts: a.starts, lessonMinutes: a.minutes });
  md = editSettings(md, { kind: "prices", tiers: a.tiers, currency: a.currency });
  const end = /^---\n[\s\S]*?\n---\n/.exec(md);
  if (end === null) throw new Error("The plugin's template/settings.md has no settings in it, so nothing was made.");
  md = `${end[0]}\n# My own rules\n`;
  checkSettings(md, a);
  return md;
}

/** Reads settings.md the way the plugin does, and throws unless it reads without a problem and as the answers. */
export function checkSettings(md: string, a: PageAnswers): void {
  const { settings, problems } = parseSettings(md, "UTC");
  const { rules, problems: ruleProblems } = parseRules(md);
  const problem = [...problems, ...ruleProblems, ...parseOneDayPerWeek(md).problems, ...parseAutoDrafts(md).problems, ...parseHealthCheck(md).problems, ...parseRepairBlock(md, "/").problems][0];
  if (problem !== undefined) throw new Error(problem);
  const read = [settings.name, settings.place, settings.timeZone, rules?.currency, rules?.lessonMinutes, rules?.starts, rules?.tiers];
  if (!isDeepStrictEqual(read, [a.name, a.place, a.timeZone, a.currency, a.minutes, a.starts, a.tiers])) throw new Error("settings.md did not read back as the answers, so nothing was made.");
}

const codeOf = (cause: unknown) => (cause as NodeJS.ErrnoException | null)?.code;
const inside = (path: string, folder: string) => !relative(folder, path).startsWith("..");

/** Where the folder goes, as a path with no link in it above the folder itself. Throws when it can't be made there. */
async function placeFor(folder: string, keepOut: string[]): Promise<string> {
  if (folder.startsWith("~")) throw new Error("--folder must be a full path, one that starts with /. A path with ~ does not work.");
  checkPath("lessons folder", folder);
  const wanted = resolve(folder);
  const above = await realpath(dirname(wanted)).catch(() => null);
  if (above === null || !(await lstat(above)).isDirectory()) throw new Error(`There is no folder ${dirname(wanted)} to make it in.`);
  const at = join(above, basename(wanted));
  for (const own of keepOut) if (inside(at, await realpath(own).catch(() => resolve(own)))) throw new Error("That is inside a folder of bb or of the plugin, which an update can delete. Pick another place, like Documents.");
  const there = await lstat(wanted).catch((cause: unknown) => {
    if (codeOf(cause) === "ENOENT") return null;
    throw cause;
  });
  if (there !== null && !there.isDirectory()) throw new Error(`${wanted} is there already and is not a folder. Nothing was made.`);
  if (there !== null && (await readdir(wanted)).length > 0) throw new Error(`${wanted} has something in it already (hidden files count too). Nothing was made or changed.`);
  return wanted;
}

/** Makes the folder and gives its path. `keepOut`: folders it may not be in. When anything fails, nothing of it is left. */
export async function makePage(a: PageAnswers, template: string, keepOut: string[]): Promise<string> {
  const settings = fillSettings(await readFile(join(template, "settings.md"), "utf8"), a);
  const folder = await placeFor(a.folder, keepOut);
  const half = join(dirname(folder), `.lessons-setup-${randomUUID()}`);
  try {
    // START-HERE.md is the way by hand: how to copy this folder and look at the samples.
    const left = (path: string) => path === "START-HERE.md" || basename(path) === ".DS_Store" || (dirname(path) === "bookings" && path.endsWith(".md"));
    await cp(template, half, { recursive: true, filter: (from) => !left(relative(template, from)) });
    const people = parseInstructors(await readFile(join(half, "instructors.md"), "utf8")).book;
    await writeFile(join(half, "instructors.md"), formatInstructors({ ...people, instructors: people.instructors.filter((i) => !i.sample) }));
    await writeFile(join(half, "settings.md"), settings);

    // From the disk, as the page will read it.
    checkSettings(await readFile(join(half, "settings.md"), "utf8"), a);
    const book = parseInstructors(await readFile(join(half, "instructors.md"), "utf8"));
    const problems = [...book.problems, ...book.numberProblems, ...parseDaysOff(await readFile(join(half, "days-off.md"), "utf8")).problems];
    if (problems.length > 0 || book.book.instructors.length > 0 || (await readdir(join(half, "bookings"))).length > 0) throw new Error("The new folder did not read as an empty one, so nothing was made.");
    // Takes the place of an empty folder; the system refuses one that got something in it since.
    await rename(half, folder);
  } catch (cause) {
    await rm(half, { recursive: true, force: true });
    const code = codeOf(cause);
    if (code === "ENOTEMPTY" || code === "EEXIST") throw new Error(`${folder} has something in it already. Nothing was made or changed.`);
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") throw new Error(`bb may not write in ${dirname(folder)}. Pick another place, or allow bb in System Settings, Privacy & Security, Files and Folders. Nothing was made.`);
    throw cause;
  }
  return folder;
}

/** The lines to run when the plugin could not set its own setting. checkPath let no quote into the path. */
export const byHand = (folder: string): string[] => [`bb plugin config lessons set lessonsPath '${folder}'`, "bb plugin reload lessons"];
