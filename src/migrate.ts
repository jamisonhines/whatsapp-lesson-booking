// The one-time change of booking files from format 1 to format 2. Pure text
// work in migrateFile; migrateAll reads and writes the folder. Every other
// line of a file stays byte for byte, and checked() proves the client,
// number, sport, draft, email, sample flag and created date read as before.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { appendNote, frontmatter, frontmatterError, isFormat2, isSafeId, patchBookingText } from "./booking";
import { upgradeV1 } from "./legacy";
import { checked, writeAtomic } from "./store";
import type { Rules } from "./rules";

const REMOVED = ["status", "people", "lessons", "dates_wanted"];

/** Format 2 text of a format 1 file. Throws when the file can't be read or is already format 2. */
export function migrateFile(source: string, today: string, rules: Rules): string {
  const broken = frontmatterError(source);
  if (broken !== null) throw new Error(`The file can't be read (${broken}). Ask Claude to fix it first.`);
  const raw = frontmatter(source);
  if (isFormat2(raw)) throw new Error("This booking is already in format 2");
  const { front, datesNote } = upgradeV1(raw, rules);
  const patch: Record<string, unknown> = { guests: front.guests, slots: front.slots };
  if (front.draft_for !== undefined) patch.draft_for = front.draft_for;
  let text = patchBookingText(source, patch, { removeKeys: [...REMOVED, "format"] });
  // format: 2 goes first, so the file says what it is on its second line.
  const eol = /^---(\r?\n)/.exec(text)?.[1] ?? "\n";
  text = `---${eol}format: 2${eol}${text.slice(3 + eol.length)}`;
  if (datesNote !== null) text = appendNote(text, datesNote, today);
  checked("booking", source, text, ["guests", "slots", "draft_for", "notes"], rules);
  return text;
}

/** Every format 1 booking in the folder, before and after. A dry run writes nothing. Unreadable files are left alone. */
export async function migrateAll(dir: string, opts: { dryRun: boolean; today: string }, rules: Rules): Promise<{ id: string; before: string; after: string }[]> {
  const names = (await readdir(dir)).filter((n) => n.endsWith(".md") && !n.startsWith(".") && n !== "CONTEXT.md").sort();
  const out: { id: string; before: string; after: string }[] = [];
  for (const name of names) {
    const id = name.slice(0, -3);
    if (!isSafeId(id)) continue;
    let before: string;
    try {
      before = await readFile(join(dir, name), "utf8");
    } catch {
      continue;
    }
    if (frontmatterError(before) !== null || isFormat2(frontmatter(before))) continue;
    const after = migrateFile(before, opts.today, rules);
    if (!opts.dryRun) await writeAtomic(join(dir, name), after);
    out.push({ id, before, after });
  }
  return out;
}

/**
 * A plain line diff for the dry run: "--- name" and "+++ name", then every
 * line marked " " (kept), "-" (removed) or "+" (added). Booking files are
 * short, so the whole file is shown.
 */
export function lineDiff(name: string, before: string, after: string): string {
  const a = before.replace(/\r\n/g, "\n").split("\n");
  const b = after.replace(/\r\n/g, "\n").split("\n");
  // Longest common subsequence table, from the end.
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  }
  const out = [`--- ${name}`, `+++ ${name}`];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push(` ${a[i]}`);
      i += 1;
      j += 1;
    } else if (j < b.length && (i === a.length || lcs[i][j + 1] >= lcs[i + 1][j])) {
      out.push(`+${b[j]}`);
      j += 1;
    } else {
      out.push(`-${a[i]}`);
      i += 1;
    }
  }
  return out.join("\n");
}
