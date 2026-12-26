// The days-off file (days-off.md in the lessons folder): what is in the
// instructor's head that the lessons don't show (a doctor, a family day). The
// Agent writes it when the instructor says so; they never edit it. One line per
// day off, sorted:
//   - 2027-01-15 10:00-14:00: doctor     (part of a day)
//   - 2027-01-15: doctor                 (the whole day)
// Pure: no files.
import { isDate, isTime } from "./booking";

export type DayOff = { date: string; from: string | null; to: string | null; what: string };

export const DAYS_OFF_HEADER = `# Days off

The Agent writes this file when you tell it about a day or a time you are not free; you never edit it. One line each: \`- yyyy-mm-dd: what\` for a whole day, \`- yyyy-mm-dd hh:mm-hh:mm: what\` for part of one. The free-slot check (\`bb lessons free\`) reads it.
`;

const LINE = /^- (\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2})-(\d{2}:\d{2}))?: (.+)$/;

/** One list line as a day off, or null when it can't be read. */
function readLine(line: string): DayOff | null {
  const m = LINE.exec(line.trim());
  if (m === null || !isDate(m[1])) return null;
  const from = m[2] ?? null;
  const to = m[3] ?? null;
  if (from !== null && to !== null && (!isTime(from) || !isTime(to) || from >= to)) return null;
  const what = m[4].trim();
  return what === "" ? null : { date: m[1], from, to, what };
}

export function parseDaysOff(md: string): { items: DayOff[]; problems: string[] } {
  const items: DayOff[] = [];
  const problems: string[] = [];
  for (const line of md.split(/\r?\n/)) {
    if (!line.startsWith("- ")) continue;
    const d = readLine(line);
    if (d === null) problems.push(`Can't read this days-off line: "${line.trim()}"`);
    else items.push(d);
  }
  return { items, problems };
}

export function formatDayOff(d: DayOff): string {
  return `- ${d.date}${d.from === null ? "" : ` ${d.from}-${d.to}`}: ${d.what}`;
}

/** Checks a new day off, in plain words, and tidies its text to one line. */
function valid(d: DayOff): DayOff {
  if (!isDate(d.date)) throw new Error(`"${d.date}" is not a date (yyyy-mm-dd)`);
  if ((d.from === null) !== (d.to === null)) throw new Error("A part day needs both times, from and to (hh:mm-hh:mm)");
  if (d.from !== null && d.to !== null && (!isTime(d.from) || !isTime(d.to) || d.from >= d.to)) throw new Error(`"${d.from}-${d.to}" is not a time range (hh:mm-hh:mm, the end after the start)`);
  const what = d.what.replace(/\s+/g, " ").trim();
  if (what === "") throw new Error("Say what the day off is for");
  if (what.length > 200) throw new Error("Keep what the day off is for under 200 characters");
  return { ...d, what };
}

const order = (d: DayOff) => `${d.date} ${d.from ?? ""}`;

/** The file's header (or the standard one) and its list lines rebuilt sorted; unreadable lines stay, at the end. */
function rebuild(md: string, items: DayOff[]): string {
  const lines = md.split(/\r?\n/);
  const firstItem = lines.findIndex((l) => l.startsWith("- "));
  const head = md.trim() === "" ? DAYS_OFF_HEADER : `${(firstItem === -1 ? lines : lines.slice(0, firstItem)).join("\n").trimEnd()}\n`;
  const bad = lines.filter((l) => l.startsWith("- ") && readLine(l) === null);
  const sorted = [...items].sort((a, b) => order(a).localeCompare(order(b)));
  return `${head}\n${[...sorted.map(formatDayOff), ...bad].join("\n")}\n`;
}

export function addDayOff(md: string, d: DayOff): string {
  const add = valid(d);
  return rebuild(md, [...parseDaysOff(md).items, add]);
}

/** Removes the day off on `date` starting at `from` (null: the whole-day line). */
export function removeDayOff(md: string, date: string, from: string | null): string {
  const items = parseDaysOff(md).items;
  const keep = items.filter((d) => !(d.date === date && d.from === from));
  if (keep.length === items.length) throw new Error(`No day off on ${date}${from === null ? " (whole day)" : ` at ${from}`}. bb lessons off list shows them.`);
  return rebuild(md, keep);
}
