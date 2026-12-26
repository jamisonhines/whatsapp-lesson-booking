// The instructors file: who lessons are handed to or come from, and the
// commission percent. YAML frontmatter plus a short body. Pure: no file access.
import { PERCENT_ERROR, frontmatter, isInstructorId, isPercent, tidyName } from "./booking";
import { stringify } from "yaml";
import { NAME_MAX } from "./lessons";
import { slugify } from "./slug";

export type Instructor = { id: string; name: string; percent: number | null; sample: boolean };
/** `percent` null on an instructor means the default. */
export type InstructorBook = { default_percent: number; instructors: Instructor[] };

const DEFAULT_PERCENT = 20;

const BODY = "# Instructors\n\nChange this with `bb lessons instructor`.\n";

/** Never throws: a bad value is left out or replaced, with a plain line in `problems`. */
export function parseInstructors(md: string): { book: InstructorBook; problems: string[] } {
  const book: InstructorBook = { default_percent: DEFAULT_PERCENT, instructors: [] };
  const problems: string[] = [];
  if (md.trim() === "") return { book, problems };
  let raw: Record<string, unknown>;
  try {
    raw = frontmatter(md);
  } catch (cause) {
    problems.push(`The instructors file can't be read (${(cause as Error).message.split("\n")[0]}). Ask Claude to fix the file.`);
    return { book, problems };
  }
  if (raw.default_percent !== undefined && raw.default_percent !== null) {
    if (isPercent(raw.default_percent)) book.default_percent = raw.default_percent;
    else problems.push(`${PERCENT_ERROR}. The default "${String(raw.default_percent)}" is read as ${DEFAULT_PERCENT}.`);
  }
  const list = raw.instructors ?? [];
  if (!Array.isArray(list)) problems.push("The instructors must be a list. Ask Claude to fix the file.");
  for (const item of Array.isArray(list) ? list : []) {
    const r = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const name = typeof r.name === "string" ? tidyName(r.name) : "";
    if (!isInstructorId(r.id) || name === "") {
      problems.push("An instructor can't be read (it needs an id like giorgi and a name), so they are left out.");
      continue;
    }
    if (book.instructors.some((x) => x.id === r.id)) {
      problems.push(`Two instructors have the same id ${r.id}. Only the first is shown.`);
      continue;
    }
    let percent: number | null = null;
    if (r.percent !== undefined && r.percent !== null) {
      if (isPercent(r.percent)) percent = r.percent;
      else problems.push(`${PERCENT_ERROR}. ${name}'s "${String(r.percent)}" is read as the default.`);
    }
    book.instructors.push({ id: r.id, name, percent, sample: r.sample === true });
  }
  return { book, problems };
}

export function formatInstructors(book: InstructorBook): string {
  const instructors = book.instructors.map((i) => ({
    id: i.id,
    name: i.name,
    ...(i.percent === null ? {} : { percent: i.percent }),
    ...(i.sample ? { sample: true } : {}),
  }));
  return `---\n${stringify({ default_percent: book.default_percent, instructors })}---\n\n${BODY}`;
}

function checkName(name: string): string {
  const t = tidyName(name);
  if (t === "") throw new Error("Give the instructor a name");
  if (t.length > NAME_MAX) throw new Error(`A name must be at most ${NAME_MAX} characters`);
  return t;
}

function checkPercent(n: number): number {
  if (!isPercent(n)) throw new Error(PERCENT_ERROR);
  return n;
}

/** `percent`: their own rate; none, or the usual one, means they follow the usual. */
export function addInstructor(book: InstructorBook, name: string, percent: number | null = null): { book: InstructorBook; id: string } {
  const clean = checkName(name);
  const own = percent === null || checkPercent(percent) === book.default_percent ? null : percent;
  const base = slugify(clean, "instructor");
  let id = base;
  for (let n = 2; book.instructors.some((i) => i.id === id); n += 1) id = `${base}-${n}`;
  return { book: { ...book, instructors: [...book.instructors, { id, name: clean, percent: own, sample: false }] }, id };
}

export function setInstructor(book: InstructorBook, id: string, change: { name?: string; percent?: number | null }): InstructorBook {
  if (!book.instructors.some((i) => i.id === id)) throw new Error(`No instructor ${id}`);
  const next: Partial<Instructor> = {};
  if (change.name !== undefined) next.name = checkName(change.name);
  if (change.percent !== undefined) next.percent = change.percent === null ? null : checkPercent(change.percent);
  return { ...book, instructors: book.instructors.map((i) => (i.id === id ? { ...i, ...next } : i)) };
}

export function setDefaultPercent(book: InstructorBook, n: number): InstructorBook {
  return { ...book, default_percent: checkPercent(n) };
}

/** The instructor's own percent, else the default. */
export function percentFor(book: InstructorBook, id: string): number {
  return book.instructors.find((i) => i.id === id)?.percent ?? book.default_percent;
}

/** The name the book gives an instructor; an id the book doesn't know shows as itself. */
export function instructorName(book: InstructorBook | undefined, id: string): string {
  return book?.instructors.find((i) => i.id === id)?.name ?? id;
}
