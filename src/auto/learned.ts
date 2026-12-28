// The two files the learning loop maintains. The learned file (auto_drafts.files.learned) holds
// style rules with their evidence; a rule seen only once waits in its own section and is never
// given to the drafter. The teaching file (auto_drafts.files.teaching) holds questions and answers.
// Only lines with an id comment are the loop's; every other line is the user's and stays as it is.
// Pure: no files.
import { dirname, join } from "node:path";

/** The heading (level 2) of the section of rules not followed yet. */
export const SEEN_ONCE = "Seen once (not followed yet)";

/** The file as the drafter sees it: without the seen once section and without <!-- --> comments. */
export function activeLearned(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?-->/g, "").split("\n");
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.*?)\s*$/.exec(line);
    if (heading !== null && heading[1].length <= 2) {
      skipping = heading[1].length === 2 && heading[2].toLowerCase() === SEEN_ONCE.toLowerCase();
      if (skipping) continue;
    }
    if (!skipping) out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export const LEARNED_SECTIONS = ["Clients: new", "Clients: returning", "Groups", "People I know", "New contacts and strangers", "Rules from my edits"];
export const TEACHING_HEADINGS = ["What a first lesson is like", "Ski or snowboard for a beginner", "What to bring", "Weather", "Kids", "Levels", "What I teach at each level", "Other questions"];
const FALLBACK_SECTION = "Rules from my edits";
const FALLBACK_HEADING = "Other questions";

/** A rule is followed once this many different conversations show it. */
export const EVIDENCE_MIN = 2;
export const MAX_RULE_EDITS = 5;
export const MAX_TEACHING_EDITS = 5;
/** Sizes in characters past which the learning run asks for a compacted file. */
export const LEARNED_CAP = 4000;
export const TEACHING_CAP = 12000;

function template(title: string, about: string, sections: [string, string][]): string {
  return `# ${title}\n\n<!-- ${about} -->\n\n${sections.map(([name, hint]) => `## ${name}\n\n<!-- ${hint} -->\n`).join("\n")}`;
}

const LEARNED_HINTS = [
  "How you write to someone booking for the first time.",
  "How you write to someone who has had a lesson with you before.",
  "How you write in group chats.",
  "How you write to friends and people you know well.",
  "How you write to someone you have not talked with before.",
  "Rules picked up from how you changed drafts before sending them.",
];

export const LEARNED_TEMPLATE = template("Learned", "How to write like you: rules learned from your messages. Add your own lines anywhere; they are never changed.", [
  ...LEARNED_SECTIONS.map((name, i): [string, string] => [name, LEARNED_HINTS[i]]),
  [SEEN_ONCE, "Seen in one conversation so far. The drafter does not get these."],
]);

const TEACHING_HINTS = [
  "How long it is, where you start, what happens.",
  "How you help someone choose between the two.",
  "Clothes, equipment, tickets and anything else.",
  "What you do in snow, wind, fog or warm days.",
  "Youngest age, lesson length, what parents should know.",
  "How you tell what level someone is.",
  "What a lesson covers for a first timer, an intermediate and an expert.",
  "Anything that fits nowhere above.",
];

export const TEACHING_TEMPLATE = template(
  "Teaching",
  "Questions clients ask about lessons, answered in your words. Add your own lines anywhere; they are never changed.",
  TEACHING_HEADINGS.map((name, i): [string, string] => [name, TEACHING_HINTS[i]]),
);

/** `for` is the section a seen once rule goes to when it is followed. */
export type Rule = { id: string; text: string; seen: string[]; for: string | null };
export type Entry = { id: string; q: string; a: string };
/** One line of a file, as written (a CRLF file keeps its \r). `item` is set on lines with an id. */
type Line<T> = { raw: string; item?: T };
type Doc<T> = { lines: Line<T>[] };
export type LearnedDoc = Doc<Rule>;
export type TeachingDoc = Doc<Entry>;

const ID = String.raw`[rs]\d+(?:\+[rs]\d+)*`;
const RULE_LINE = new RegExp(String.raw`^- (.*?) <!-- id: (${ID})(?:; seen: ([^;]*?))?(?:; for: (.*?))? -->\s*$`);
const ENTRY_LINE = /^- \*\*Q:\*\* (.*?) \*\*A:\*\* (.*?) <!-- id: (t\d+(?:\+t\d+)*) -->\s*$/;

const bare = (raw: string) => raw.replace(/\r$/, "");

function parse<T>(md: string, read: (line: string) => T | undefined): Doc<T> {
  return {
    lines: md.split("\n").map((raw) => {
      const item = read(bare(raw));
      return item === undefined ? { raw } : { raw, item };
    }),
  };
}

const format = <T>(doc: Doc<T>): string => doc.lines.map((l) => l.raw).join("\n");

export function parseLearned(md: string): LearnedDoc {
  return parse(md, (line) => {
    const m = RULE_LINE.exec(line);
    if (m === null) return undefined;
    const seen = (m[3] ?? "").split(",").map((c) => c.trim()).filter((c) => c !== "");
    return { id: m[2], text: m[1], seen, for: m[4] ?? null };
  });
}

export function parseTeaching(md: string): TeachingDoc {
  return parse(md, (line) => {
    const m = ENTRY_LINE.exec(line);
    return m === null ? undefined : { id: m[3], q: m[1], a: m[2] };
  });
}

export const formatLearned: (doc: LearnedDoc) => string = format;
export const formatTeaching: (doc: TeachingDoc) => string = format;

const ruleLine = (r: Rule) => `- ${r.text} <!-- id: ${r.id}; seen: ${r.seen.join(",")}${r.for === null ? "" : `; for: ${r.for}`} -->`;
const entryLine = (e: Entry) => `- **Q:** ${e.q} **A:** ${e.a} <!-- id: ${e.id} -->`;

/** A heading that ends a section: level 1 or 2, the same as activeLearned sees it. */
const headingOf = (raw: string) => /^(#{1,2})\s+(.*?)\s*$/.exec(bare(raw));
const isSection = (raw: string, name: string) => {
  const h = headingOf(raw);
  return h !== null && h[1] === "##" && h[2].toLowerCase() === name.toLowerCase();
};

/** The name of the section line `at` is in, or null above the first heading. */
function sectionAt<T>(doc: Doc<T>, at: number): string | null {
  for (let i = at; i >= 0; i--) {
    const h = headingOf(doc.lines[i].raw);
    if (h !== null) return h[1] === "##" ? h[2] : null;
  }
  return null;
}

const inSeenOnce = <T>(doc: Doc<T>, at: number) => sectionAt(doc, at)?.toLowerCase() === SEEN_ONCE.toLowerCase();

/** Puts a line at the end of a section, making the section when the file has none. */
function insert<T>(doc: Doc<T>, section: string, text: string, item: T): void {
  const cr = doc.lines.some((l) => l.raw.endsWith("\r")) ? "\r" : "";
  const plain = (s: string): Line<T> => ({ raw: s + cr });
  const blank = (l: Line<T> | undefined) => l !== undefined && bare(l.raw).trim() === "";
  let start = doc.lines.findIndex((l) => isSection(l.raw, section));
  if (start === -1) {
    // Seen once stays the last section.
    const seenOnce = doc.lines.findIndex((l) => isSection(l.raw, SEEN_ONCE));
    let at = seenOnce === -1 ? doc.lines.length : seenOnce;
    while (at > 0 && blank(doc.lines[at - 1])) at--;
    const gap = at > 0 ? [plain("")] : [];
    doc.lines.splice(at, 0, ...gap, plain(`## ${section}`));
    start = at + gap.length;
  }
  let end = start + 1;
  while (end < doc.lines.length && headingOf(doc.lines[end].raw) === null) end++;
  while (blank(doc.lines[end - 1])) end--;
  const added: Line<T>[] = [{ raw: text + cr, item }];
  if (!/^\s*[-*] /.test(doc.lines[end - 1].raw)) added.unshift(plain(""));
  const next = doc.lines[end];
  if (next === undefined || headingOf(next.raw) !== null) added.push(plain(""));
  doc.lines.splice(end, 0, ...added);
}

/** Takes line `at` out, without leaving two blank lines where one was. */
function remove<T>(doc: Doc<T>, at: number): void {
  doc.lines.splice(at, 1);
  const before = doc.lines[at - 1];
  const after = doc.lines[at];
  if (before !== undefined && after !== undefined && bare(before.raw).trim() === "" && bare(after.raw).trim() === "" && at < doc.lines.length - 1) doc.lines.splice(at, 1);
}

/** Model text on one line, unable to open or close a comment or to start a new field. */
const clean = (s: string) => s.replace(/<!--|-->|\*\*/g, " ").replace(/\s+/g, " ").trim();

function nextId<T extends { id: string }>(doc: Doc<T>, letter: string): string {
  const used = doc.lines.flatMap((l) => l.item?.id.split("+") ?? []).filter((id) => id.startsWith(letter));
  return `${letter}${Math.max(0, ...used.map((id) => Number(id.slice(1)))) + 1}`;
}

export type Change = { date: string; file: string; before: string; after: string; evidence: string[] };
/** Where and when a change is made, for the change log. */
export type Stamp = Pick<Change, "date" | "file">;
const today = () => new Date().toISOString().slice(0, 10);

export type RuleEdit =
  | { action: "add"; section: string; text: string; evidence: string[] }
  | { action: "strengthen" | "retire"; id: string; evidence: string[] };
export type TeachingEdit = { action: "add"; heading: string; q: string; a: string } | { action: "refine"; id: string; a: string };

const known = (name: string, names: string[]) => names.find((n) => n.toLowerCase() === name.trim().toLowerCase());

/** `convOf` maps an evidence id to its conversation; evidence it does not know counts for nothing. */
export function applyRuleEdits(doc: LearnedDoc, edits: RuleEdit[], convOf: Map<string, string>, stamp: Stamp = { date: today(), file: "learned.md" }): { doc: LearnedDoc; changes: Change[] } {
  const out: LearnedDoc = { lines: [...doc.lines] };
  const changes: Change[] = [];
  const log = (before: string, after: string, evidence: string[]) => changes.push({ ...stamp, before, after, evidence });
  for (const edit of edits.slice(0, MAX_RULE_EDITS)) {
    const convs = edit.evidence.flatMap((e) => convOf.get(e) ?? []);
    if (edit.action === "add") {
      const text = clean(edit.text);
      if (text === "") continue;
      const seen = [...new Set(convs)];
      // A rule no conversation shows would wait in Seen once with nothing seen.
      if (seen.length === 0) continue;
      const target = known(edit.section, LEARNED_SECTIONS) ?? FALLBACK_SECTION;
      const followed = seen.length >= EVIDENCE_MIN;
      const rule: Rule = { id: nextId(out, "r"), text, seen, for: followed ? null : target };
      insert(out, followed ? target : SEEN_ONCE, ruleLine(rule), rule);
      log("", ruleLine(rule), edit.evidence);
      continue;
    }
    const at = out.lines.findIndex((l) => l.item?.id === edit.id);
    const old = out.lines[at]?.item;
    if (old === undefined) continue;
    const before = bare(out.lines[at].raw);
    const waiting = inSeenOnce(out, at);
    if (edit.action === "retire") {
      if (waiting) continue;
      remove(out, at);
      log(before, "", edit.evidence);
      continue;
    }
    const seen = [...new Set([...old.seen, ...convs])];
    if (seen.length === old.seen.length) continue;
    const followed = waiting && seen.length >= EVIDENCE_MIN;
    const rule: Rule = { ...old, seen, for: followed ? null : old.for };
    if (followed) {
      remove(out, at);
      insert(out, known(old.for ?? "", LEARNED_SECTIONS) ?? FALLBACK_SECTION, ruleLine(rule), rule);
    } else {
      out.lines[at] = { raw: ruleLine(rule) + (out.lines[at].raw.endsWith("\r") ? "\r" : ""), item: rule };
    }
    log(before, ruleLine(rule), edit.evidence);
  }
  return { doc: out, changes };
}

/** Whether every part of a rule's id is the study's (`s3`, `s1+s4`). */
const studyOnly = (id: string) => id.split("+").every((part) => part.startsWith("s"));

/**
 * The one-time study's rules for one section: the rules an earlier study wrote there (every id part
 * an `s` id) are taken out, and `texts` go in as followed rules seen in `seen` (the conversations of
 * the chats the model read), with new `s` ids, never one used before in the file. Nothing changes
 * when no text is left. Every line taken out or put in is a change.
 */
export function replaceStudyRules(doc: LearnedDoc, section: string, texts: string[], seen: string[], stamp: Stamp): { doc: LearnedDoc; changes: Change[] } {
  const target = known(section, LEARNED_SECTIONS) ?? FALLBACK_SECTION;
  const rules = [...new Set(texts.map(clean).filter((t) => t !== ""))];
  if (rules.length === 0) return { doc, changes: [] };
  const out: LearnedDoc = { lines: [...doc.lines] };
  const changes: Change[] = [];
  const evidence = [...new Set(seen)];
  let n = Number(nextId(doc, "s").slice(1));
  for (let i = out.lines.length - 1; i >= 0; i--) {
    const item = out.lines[i].item;
    if (item === undefined || !studyOnly(item.id) || sectionAt(out, i)?.toLowerCase() !== target.toLowerCase()) continue;
    changes.unshift({ ...stamp, before: bare(out.lines[i].raw), after: "", evidence: [] });
    remove(out, i);
  }
  for (const text of rules) {
    const rule: Rule = { id: `s${n++}`, text, seen: evidence, for: null };
    insert(out, target, ruleLine(rule), rule);
    changes.push({ ...stamp, before: "", after: ruleLine(rule), evidence });
  }
  return { doc: out, changes };
}

export function applyTeachingEdits(doc: TeachingDoc, edits: TeachingEdit[], stamp: Stamp = { date: today(), file: "teaching.md" }): { doc: TeachingDoc; changes: Change[] } {
  const out: TeachingDoc = { lines: [...doc.lines] };
  const changes: Change[] = [];
  for (const edit of edits.slice(0, MAX_TEACHING_EDITS)) {
    const a = clean(edit.a);
    if (a === "") continue;
    if (edit.action === "add") {
      const q = clean(edit.q);
      if (q === "") continue;
      const entry: Entry = { id: nextId(out, "t"), q, a };
      insert(out, known(edit.heading, TEACHING_HEADINGS) ?? FALLBACK_HEADING, entryLine(entry), entry);
      changes.push({ ...stamp, before: "", after: entryLine(entry), evidence: [] });
      continue;
    }
    const at = out.lines.findIndex((l) => l.item?.id === edit.id);
    const old = out.lines[at]?.item;
    if (old === undefined || old.a === a) continue;
    const before = bare(out.lines[at].raw);
    const entry: Entry = { ...old, a };
    out.lines[at] = { raw: entryLine(entry) + (out.lines[at].raw.endsWith("\r") ? "\r" : ""), item: entry };
    changes.push({ ...stamp, before, after: entryLine(entry), evidence: [] });
  }
  return { doc: out, changes };
}

/**
 * Whether a compacted file may replace the old one. The followed ids are the same before and after
 * (a merged line writes `id: r3+r7`), so none is lost, promoted from Seen once or made up. The lines
 * without an id (the user's, headings, comments) are the same lines in the same order. No id is new
 * or written twice, no rule has a conversation its ids did not have before, and each rule's `for`
 * is one its ids had (nothing new written there, no move to another section).
 */
export function compactionKeeps<T extends { id: string; seen?: string[]; for?: string | null }>(before: Doc<T>, after: Doc<T>): boolean {
  const active = (doc: Doc<T>) => new Set(doc.lines.flatMap((l, i) => (l.item === undefined || inSeenOnce(doc, i) ? [] : l.item.id.split("+"))));
  const own = (doc: Doc<T>) => doc.lines.filter((l) => l.item === undefined).map((l) => bare(l.raw).trimEnd()).filter((l) => l !== "");
  const [was, is] = [active(before), active(after)];
  const [mine, theirs] = [own(before), own(after)];
  const had = new Map(before.lines.flatMap((l) => l.item?.id.split("+").map((id): [string, { seen: string[]; for: string | null }] => [id, { seen: l.item?.seen ?? [], for: l.item?.for ?? null }]) ?? []));
  // A second line with an id already used would be a rule nobody saw.
  const parts = after.lines.flatMap((l) => l.item?.id.split("+") ?? []);
  if (new Set(parts).size !== parts.length) return false;
  const honest = after.lines.every((l) => {
    if (l.item === undefined) return true;
    const ids = l.item.id.split("+");
    if (!ids.every((id) => had.has(id))) return false;
    const convs = new Set(ids.flatMap((id) => had.get(id)?.seen ?? []));
    const target = l.item.for ?? null;
    return (l.item.seen ?? []).every((c) => convs.has(c)) && ids.some((id) => had.get(id)?.for === target);
  });
  return honest && was.size === is.size && [...was].every((id) => is.has(id)) && mine.length === theirs.length && mine.every((line, i) => line === theirs[i]);
}

const words = (s: string) => s.normalize("NFC").toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];
const digitRuns = (s: string) => s.match(/\d{3,}/g) ?? [];

/**
 * The first name word or number in `text` that must not be written to a file, or null. Names match
 * as whole words of 3 letters or more; a run of 3 digits or more matches any part of a number.
 * Words and numbers in `allowed` (the instructor's name, the place) pass.
 */
export function leaks(text: string, names: string[], numbers: string[], allowed: string[]): string | null {
  const pass = new Set(allowed.flatMap(words));
  const passRuns = new Set(allowed.flatMap(digitRuns));
  const banned = new Set(names.flatMap(words).filter((w) => [...w].length >= 3 && !pass.has(w)));
  const name = words(text).find((w) => banned.has(w));
  if (name !== undefined) return name;
  const digits = numbers.map((n) => n.replace(/\D/g, ""));
  return digitRuns(text).find((run) => !passRuns.has(run) && digits.some((n) => n.includes(run))) ?? null;
}

export function changeLogText(changes: Change[]): string {
  const or = (s: string) => (s === "" ? "(nothing)" : s);
  return changes.map((c) => `## ${c.date} ${c.file}\n\n- before: ${or(c.before)}\n- after: ${or(c.after)}\n- evidence: ${c.evidence.join(", ") || "(none)"}\n`).join("\n");
}

export const changesPath = (learnedPath: string): string => join(dirname(learnedPath), "changes.md");
