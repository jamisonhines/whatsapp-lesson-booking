// One change from the Settings tab, cut into the text of settings.md: only the
// value's own characters are replaced, and the new text is read back to prove
// that nothing else moved. Pure: no file access.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isAlias, isCollection, isMap, isNode, isScalar, isSeq, Lexer, parseDocument, stringify, visit, type Pair, type YAMLMap } from "yaml";
import { frontmatter } from "./booking";
import type { OneDayRule } from "./one-day";
import { parseRules, type PriceTier } from "./rules";
import { parseAutoDrafts, parseOneDayPerWeek, parseSettings } from "./settings";

export type SettingsChange =
  /** `currency`: only when it changes with them. */
  | { kind: "prices"; tiers: PriceTier[]; currency?: string }
  /** `lessonMinutes`: only when it changes with them. Checked together: shorter lessons and closer starts need no order. */
  | { kind: "starts"; starts: string[]; lessonMinutes?: number }
  | { kind: "lessons_calendar"; value: string }
  | { kind: "days_off_calendars"; values: string[] }
  | { kind: "one_day"; rule: OneDayRule | null }
  | { kind: "drafts"; on: boolean; quietMinutes: number; confirmHours: number };

export const CANT_EDIT = "This can't be changed from here. Ask Claude to change it in settings.md.";
export const NOTED_TRIP_SIZE = "A trip size has a note of its own in settings.md, so trip sizes can't be added, moved or taken away here. Prices can. Ask Claude to change the trip sizes.";
export const CHANGED_BY_HAND = "settings.md was changed since this page opened. Look again, then save.";

export const settingsHash = (md: string): string => createHash("sha256").update(md, "utf8").digest("hex");

type Fields = Record<string, unknown>;
type Path = (string | number)[];
/** `text` in place of the front matter's characters from `start` up to `end`. */
type Cut = { start: number; end: number; text: string };

const cant = () => new Error(CANT_EDIT);
const missing = (v: unknown): v is null | undefined => v === undefined || v === null;
const isFields = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);

/** The text in three parts, by the same rule as booking.ts `split`; `front` ends with a line break, `tail` starts at the closing ---. */
function parts(md: string): { head: string; front: string; tail: string; eol: string } {
  const open = /^---(\r?\n)/.exec(md);
  if (open === null) throw cant();
  const close = md.indexOf("\n---", 3);
  if (close === -1 || !/^\n---(\r?\n|$)/.test(md.slice(close, close + 6))) throw cant();
  const start = open[0].length;
  return { head: md.slice(0, start), front: md.slice(start, close + 1), tail: md.slice(close + 1), eol: open[1] };
}

const STRING = { lineWidth: 0, collectionStyle: "flow", flowCollectionPadding: false } as const;
/** A string as YAML text: plain when every YAML version reads it back as that string, else in quotes ("No", "2027"). */
export function str(value: string): string {
  const plain = (["1.2", "1.1"] as const).every((version) => stringify([value], { ...STRING, version }).trimEnd() === `[${value}]`);
  return plain ? value : quoted(value);
}
const quoted = (value: string) => stringify(value, { ...STRING, defaultStringType: "QUOTE_DOUBLE" }).trimEnd();
const flow = (items: string[]) => `[${items.join(", ")}]`;

/** The lexer's own marks (document start, broken flow, plain or block value next); they are not in the text. */
const MARKS = new Set(["\x02", "\x18", "\x1f"]);

/** Every note in the YAML text, full line or trailing, and where it starts. A # inside a value is not one: a value's text follows a \x1f mark or starts with a quote. */
function comments(front: string): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  let before = "";
  let at = 0;
  for (const token of new Lexer().lex(front)) {
    if (token.startsWith("#") && before !== "\x1f") out.push({ text: token.trimEnd(), at });
    if (!MARKS.has(token)) at += token.length;
    before = token;
  }
  return out;
}

const notes = (front: string) => comments(front).map((c) => c.text);

/** Whether every one of `old` is in `now`, as often as it was. */
function allKept(old: string[], now: string[]): boolean {
  const left = [...now];
  return old.every((comment) => {
    const at = left.indexOf(comment);
    if (at !== -1) left.splice(at, 1);
    return at !== -1;
  });
}

const problemsOf = (md: string): string[] => [
  ...parseSettings(md, "UTC").problems,
  ...parseRules(md).problems,
  ...parseOneDayPerWeek(md).problems,
  ...parseAutoDrafts(md).problems,
];

/** The calendar keys' older names; the readers' problem lines always say the newer one. */
const OLDER_KEYS: Record<string, string> = { calendar_id: "lessons_calendar", blocked_calendars: "days_off_calendars" };

/** The front matter with the changes collected so far: the cuts, and the fields as they must read afterwards. */
class Editor {
  readonly cuts: Cut[] = [];
  readonly want: Fields;
  /** The settings changed so far, as the readers' problem lines name them ("auto_drafts on"). */
  readonly changed: string[] = [];
  private readonly root: YAMLMap | null;

  constructor(private readonly front: string, private readonly eol: string, readonly old: Fields) {
    const doc = parseDocument(front);
    if (doc.errors.length > 0) throw cant();
    this.root = isMap(doc.contents) ? doc.contents : null;
    if (this.root?.flow) throw cant();
    this.want = structuredClone(old);
  }

  /** The map at `path`; it and everything above it is written out plainly (no anchor, alias or tag). */
  private map(path: Path): YAMLMap | null {
    let node: unknown = this.root;
    this.plain(node);
    for (const key of path) {
      node = isMap(node) ? this.pair(node, String(key))?.value : isSeq(node) ? node.items[Number(key)] : null;
      this.plain(node);
    }
    return isMap(node) ? node : null;
  }

  private plain(node: unknown): void {
    if (isAlias(node) || (isNode(node) && (node.tag !== undefined || ("anchor" in node && node.anchor !== undefined)))) throw cant();
  }

  private pair(map: YAMLMap, key: string): Pair | undefined {
    return map.items.find((p) => isScalar(p.key) && p.key.value === key);
  }

  private setWant(path: Path, key: string, value: unknown): void {
    const at = path.reduce<unknown>((v, k) => (v as Fields)[k], this.want) as Fields;
    at[key] = value;
  }

  /** `key` in the map at `path` becomes `value`, written as `text`; a missing key goes at the end of that map. */
  set(path: Path, key: string, value: unknown, text: string): void {
    const map = this.map(path);
    if (map === null && path.length > 0) throw cant();
    this.setWant(path, key, value);
    this.changed.push(path[0] === "auto_drafts" ? `auto_drafts ${key}` : String(path[0] === "calendar" ? (OLDER_KEYS[key] ?? key) : (path[0] ?? key)));
    const pair = map === null ? undefined : this.pair(map, key);
    if (pair === undefined) this.add(map, path, `${key}:${text.startsWith("\n") ? "" : " "}${text}`);
    else this.replace(pair, text);
  }

  /** Lines at the end of a map; `text` has \n breaks and no indent. */
  private add(map: YAMLMap | null, path: Path, text: string): void {
    if (map?.flow) throw cant();
    const first = map?.items[0]?.key;
    const indent = isNode(first) && first.range ? this.indentAt(first.range[0]) : "";
    const lines = text.split("\n").map((line) => indent + line + this.eol).join("");
    if (path.length > 0) {
      let at = this.endOf(map!);
      // Notes right under the last key, no further out than it, are about that key.
      for (let note; (note = /^([ \t]*)#[^\n]*\n/.exec(this.front.slice(at))) !== null && note[1].length >= indent.length; ) at += note[0].length;
      this.cuts.push({ start: at, end: at, text: lines });
      return;
    }
    // A blank line first, so a note that ends the front matter does not read as this key's.
    const gap = this.front === "" || /(^|\n)\r?\n$/.test(this.front) ? "" : this.eol;
    this.cuts.push({ start: this.front.length, end: this.front.length, text: gap + lines });
  }

  private replace(pair: Pair, text: string): void {
    const { key, value } = pair;
    if (!isNode(key) || !key.range || !isNode(value) || !value.range) throw cant();
    visit(value, (_, node) => this.plain(node));
    const colon = this.front.indexOf(":", key.range[1]) + 1;
    let [start, end] = value.range;
    if (isCollection(value) && !value.flow) end = this.endOf(value);
    if (start === end) start = end = colon; // nothing written after the colon
    // A block value ends after its line break: the break stays.
    else end = start + this.front.slice(start, end).replace(/\r?\n$/, "").length;
    // A value on the lines below its key moves up beside it, unless a note stands between them.
    const between = this.front.slice(colon, start);
    const blockList = text.startsWith("\n");
    if (blockList && isSeq(value) && !value.flow) {
      // A list in the place of a list keeps that one's indent.
      const indent = this.indentAt(start);
      text = text.slice(1).split("\n").map((line, i) => (i === 0 ? "" : indent) + line.slice(2)).join(this.eol);
    } else {
      text = text.replaceAll("\n", this.eol);
      if (between.trim() === "" && (blockList || between === "" || between.includes("\n"))) {
        start = colon;
        if (!blockList) text = ` ${text}`;
      }
    }
    this.cuts.push({ start, end, text });
  }

  /** The whole key and its value lines; notes above it stay. */
  remove(key: string): void {
    const map = this.map([]);
    const pair = map === null ? undefined : this.pair(map, key);
    if (pair === undefined || !isNode(pair.key) || !pair.key.range || !isNode(pair.value) || !pair.value.range) throw cant();
    visit(pair.value, (_, node) => this.plain(node));
    delete this.want[key];
    this.cuts.push({ start: this.lineStart(pair.key.range[0]), end: this.valueEnd(pair), text: "" });
  }

  /**
   * Just after the last line of a value. yaml stretches a block that ends in an empty value over
   * the blank lines and notes below it, so the end is looked for in its last item.
   */
  private endOf(node: unknown): number {
    if (!isNode(node) || !node.range) throw cant();
    if (isMap(node) && !node.flow && node.items.length > 0) return this.valueEnd(node.items[node.items.length - 1]);
    if (isSeq(node) && !node.flow && node.items.length > 0) return this.endOf(node.items[node.items.length - 1]);
    // An empty list item starts right after its dash.
    return this.lineEnd(node.range[0] === node.range[1] ? node.range[0] : node.range[1]);
  }
  /** The same for a key's value; an empty one ends with the line its colon is on. */
  private valueEnd({ key, value }: Pair): number {
    if (!isNode(key) || !key.range || !isNode(value) || !value.range) throw cant();
    return value.range[0] === value.range[1] ? this.lineEnd(this.front.indexOf(":", key.range[1]) + 1) : this.endOf(value);
  }

  /**
   * The rows of the prices list that carry a note. A note is a row's own when it stands inside it,
   * beside it, above it, or below it and further in than its dash.
   */
  notedRows(): Set<number> {
    const pair = this.root === null ? undefined : this.pair(this.root, "prices");
    const noted = new Set<number>();
    if (pair === undefined || !isNode(pair.key) || !pair.key.range || !isSeq(pair.value) || !pair.value.range) return noted;
    const rows = pair.value.items.map((row) => {
      if (!isNode(row) || !row.range) throw cant();
      // The last character of the row, so a note after it on that line is beside it.
      const last = this.front.slice(0, row.range[1]).trimEnd().length;
      return { start: row.range[0], last, end: isCollection(row) && !row.flow ? this.endOf(row) : row.range[1] };
    });
    // A note beside the key, or after a closing ], is about the whole list.
    const from = Math.min(this.lineEnd(pair.key.range[1]), rows[0]?.start ?? Infinity);
    const until = pair.value.range[pair.value.flow ? 1 : 2];
    for (const { at } of comments(this.front)) {
      if (at < from || at >= until) continue;
      const next = rows.findIndex((row) => at < row.end);
      if (next !== -1 && at >= rows[next].start) {
        noted.add(next);
        continue;
      }
      const above = (next === -1 ? rows.length : next) - 1;
      const line = this.lineStart(at);
      const alone = this.front.slice(line, at).trim() === "";
      const mine = above >= 0 && (alone ? at - line > this.dashColumn(rows[above].start) : rows[above].last > line);
      if (mine) noted.add(above);
      else if (next !== -1) noted.add(next);
    }
    return noted;
  }
  private dashColumn(at: number): number {
    const line = this.lineStart(at);
    return this.front.slice(line).search(/\S/);
  }

  private lineStart(at: number): number {
    return this.front.lastIndexOf("\n", at - 1) + 1;
  }
  /** Just after the line break at or after `at`; `at` itself when it already starts a line. */
  private lineEnd(at: number): number {
    return this.front[at - 1] === "\n" ? at : this.front.indexOf("\n", at) + 1;
  }
  private indentAt(at: number): string {
    const indent = this.front.slice(this.lineStart(at), at);
    if (indent.trim() !== "") throw cant();
    return indent;
  }

  /** The front matter with every cut made, from the last to the first. */
  result(): string {
    return [...this.cuts].sort((a, b) => a.start - b.start).reduceRight((text, c) => text.slice(0, c.start) + c.text + text.slice(c.end), this.front);
  }
}

/** Whether a price row has a key this plugin does not know. */
const hasOwnKeys = (row: Fields) => Object.keys(row).some((key) => key !== "from_lessons" && key !== "by_people");

function changePrices(edit: Editor, given: PriceTier[]): void {
  const tiers = [...given].sort((a, b) => a.fromLessons - b.fromLessons);
  const old: unknown[] = Array.isArray(edit.old.prices) ? edit.old.prices : [];
  const rows = old.filter((row): row is Fields => isFields(row) && typeof row.from_lessons === "number" && Array.isArray(row.by_people));
  if (rows.length === old.length && rows.length === tiers.length && rows.length > 0) {
    // The file's rows may stand in any order: each keeps its place.
    const order = rows.map((row, i) => ({ row, i })).sort((a, b) => Number(a.row.from_lessons) - Number(b.row.from_lessons));
    // A note or a key of its own ("long trip") would say the wrong thing on a row for another number of lessons.
    const noted = edit.notedRows();
    if (order.some(({ row, i }, n) => row.from_lessons !== tiers[n].fromLessons && (noted.has(i) || hasOwnKeys(row)))) throw new Error(NOTED_TRIP_SIZE);
    tiers.forEach((tier, n) => {
      const { row, i } = order[n];
      if (row.from_lessons !== tier.fromLessons) edit.set(["prices", i], "from_lessons", tier.fromLessons, String(tier.fromLessons));
      if (!isDeepStrictEqual(row.by_people, tier.byPeople)) edit.set(["prices", i], "by_people", [...tier.byPeople], flow(tier.byPeople.map(String)));
    });
    return;
  }
  // The list is written anew: a row's key this plugin does not know would be lost, and its note could end up under another row.
  if (edit.notedRows().size > 0 || old.some((row) => isFields(row) && hasOwnKeys(row))) throw new Error(NOTED_TRIP_SIZE);
  const text = tiers.map((t) => `\n  - from_lessons: ${t.fromLessons}\n    by_people: ${flow(t.byPeople.map(String))}`).join("");
  edit.set([], "prices", tiers.map((t) => ({ from_lessons: t.fromLessons, by_people: [...t.byPeople] })), text === "" ? "[]" : text);
}

/** The key the file uses: the newer name unless only the older one has a value. */
function calendarKey(section: Fields, key: string, old: string): string {
  return missing(section[key]) && (!missing(section[old]) || (!(key in section) && old in section)) ? old : key;
}

function changeOneDay(edit: Editor, rule: OneDayRule | null): void {
  const old = edit.old.one_day_per_week;
  if (rule === null) {
    if (!missing(old)) edit.remove("one_day_per_week");
    return;
  }
  const days = flow(rule.days);
  if (missing(old)) {
    const prefer = rule.prefer === null ? {} : { prefer: rule.prefer };
    edit.set([], "one_day_per_week", { days: [...rule.days], ...prefer }, `\n  days: ${days}${rule.prefer === null ? "" : `\n  prefer: ${rule.prefer}`}`);
    return;
  }
  if (!isFields(old)) throw cant();
  if (!isDeepStrictEqual(old.days, rule.days)) edit.set(["one_day_per_week"], "days", [...rule.days], days);
  if ((old.prefer ?? null) !== rule.prefer) edit.set(["one_day_per_week"], "prefer", rule.prefer, String(rule.prefer));
}

function changeDrafts(edit: Editor, md: string, change: Extract<SettingsChange, { kind: "drafts" }>): void {
  // Compared with what the page showed: a value that can't be read stands at its default there,
  // and stays as written until another one is asked for.
  const { auto } = parseAutoDrafts(md);
  const { confirmHours } = parseSettings(md, "UTC").settings;
  // No auto_drafts block: `set` refuses, there is nowhere to write these.
  if (auto.on !== change.on) edit.set(["auto_drafts"], "on", change.on, String(change.on));
  if (auto.quietMinutes !== change.quietMinutes) edit.set(["auto_drafts"], "quiet_minutes", change.quietMinutes, String(change.quietMinutes));
  if (confirmHours !== change.confirmHours) edit.set([], "confirm_hours", change.confirmHours, String(change.confirmHours));
}

function apply(edit: Editor, md: string, change: SettingsChange): void {
  const calendar = isFields(edit.old.calendar) ? edit.old.calendar : {};
  switch (change.kind) {
    case "prices":
      if (change.currency !== undefined && edit.old.currency !== change.currency) edit.set([], "currency", change.currency, str(change.currency));
      return changePrices(edit, change.tiers);
    case "starts": {
      const { lessonMinutes } = change;
      if (lessonMinutes !== undefined && edit.old.lesson_minutes !== lessonMinutes) edit.set([], "lesson_minutes", lessonMinutes, String(lessonMinutes));
      const starts = [...change.starts].sort();
      const old = edit.old.starts;
      if (!isDeepStrictEqual(Array.isArray(old) ? [...old].sort() : old, starts)) edit.set([], "starts", starts, flow(starts.map(quoted)));
      return;
    }
    case "lessons_calendar": {
      const key = calendarKey(calendar, "lessons_calendar", "calendar_id");
      if (calendar[key] !== change.value) edit.set(["calendar"], key, change.value, str(change.value));
      return;
    }
    case "days_off_calendars": {
      const key = calendarKey(calendar, "days_off_calendars", "blocked_calendars");
      if (!isDeepStrictEqual(calendar[key] ?? [], change.values)) edit.set(["calendar"], key, [...change.values], flow(change.values.map(str)));
      return;
    }
    case "one_day":
      return changeOneDay(edit, change.rule);
    case "drafts":
      return changeDrafts(edit, md, change);
  }
}

/** The frontmatter fields as the readers see them. */
function fields(md: string): Fields {
  try {
    return frontmatter(md);
  } catch {
    throw cant();
  }
}

/**
 * settings.md with one change made and every other byte kept; the same text when nothing differs.
 * Throws plain words: CANT_EDIT when the change can't be cut in safely, or the readers' own
 * problem line when the new value is a bad one.
 */
export function editSettings(md: string, change: SettingsChange): string {
  const { head, front, tail, eol } = parts(md);
  const edit = new Editor(front, eol, fields(md));
  apply(edit, md, change);
  if (edit.cuts.length === 0) return md;
  const out = head + edit.result() + tail;

  const now = parts(out);
  if (now.tail !== tail || !isDeepStrictEqual(fields(out), edit.want) || !allKept(notes(front), notes(now.front))) throw cant();
  const before = new Set(problemsOf(md));
  // A line about the changed setting itself counts even when the old value had the same one.
  const about = (line: string) => edit.changed.some((name) => new RegExp(`^(Use )?${name}\\b`).test(line));
  const problem = problemsOf(out).find((line) => about(line) || !before.has(line));
  if (problem !== undefined) throw new Error(problem);
  return out;
}
