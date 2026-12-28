// Pairing a draft with what was really sent: how alike the two are, what changed, and which
// message in the chat answers a draft not sent from the page. Pure.
import type { ChatMessage } from "../chat";

/** At or above this share of words in common, what went is the draft edited; below, another text. */
export const EDITED_MIN = 0.4;
/** Your messages this soon after the first are part of the same answer. */
const JOIN_MS = 5 * 60_000;

const normalize = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
const words = (text: string) => text.split(/\s+/).filter((w) => w !== "");

/** lcs[i][j]: the longest run of words, in order, that a from i and b from j share. */
function lcsTable(a: string[], b: string[]): Uint16Array[] {
  const t = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  }
  return t;
}

/** 0 to 1: twice the words in common (in order) over all the words of both; spacing and case aside. */
export function similarity(a: string, b: string): number {
  const x = words(normalize(a));
  const y = words(normalize(b));
  return x.length + y.length === 0 ? 1 : (2 * lcsTable(x, y)[0][0]) / (x.length + y.length);
}

export function classifyPair(draft: string, sent: string | null): "unchanged" | "edited" | "replaced" | "not-used" {
  if (sent === null) return "not-used";
  if (normalize(draft) === normalize(sent)) return "unchanged";
  return similarity(draft, sent) >= EDITED_MIN ? "edited" : "replaced";
}

/** What changed, as lines of "-old words" and "+new words", cut at `max` characters. Empty when nothing did. */
export function wordDiff(a: string, b: string, max = 600): string {
  const x = words(a);
  const y = words(b);
  const t = lcsTable(x, y);
  const lines: string[] = [];
  let gone: string[] = [];
  let came: string[] = [];
  const flush = () => {
    if (gone.length > 0) lines.push(`-${gone.join(" ")}`);
    if (came.length > 0) lines.push(`+${came.join(" ")}`);
    gone = [];
    came = [];
  };
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      flush();
      i += 1;
      j += 1;
    } else if (j >= y.length || (i < x.length && t[i + 1][j] >= t[i][j + 1])) gone.push(x[i++]);
    else came.push(y[j++]);
  }
  flush();
  return lines.join("\n").slice(0, max);
}

/**
 * What you wrote next in a chat: your first message after `after` and within `withinHours`, with your
 * next ones of the following 5 minutes while nobody else wrote, one per line. Null when there is none.
 * `messages` are oldest first.
 */
export function nextFromMe(messages: ChatMessage[], after: string, withinHours = 24): string | null {
  const from = Date.parse(after);
  const first = messages.findIndex((m) => m.fromMe && m.text !== null && Date.parse(m.at) > from);
  if (first === -1) return null;
  const start = Date.parse(messages[first].at);
  if (start - from > withinHours * 3_600_000) return null;
  const out: string[] = [];
  for (const m of messages.slice(first)) {
    if (!m.fromMe || Date.parse(m.at) - start > JOIN_MS) break;
    if (m.text !== null) out.push(m.text);
  }
  return out.join("\n");
}
