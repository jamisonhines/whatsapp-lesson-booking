// Taking back an auto run's lesson changes when its draft is not used. A lesson the run added is
// kept once the instructor changed anything on it (moved, booked, priced, a meeting point, handed
// to someone, its own length, sport, people). A lesson the run moved goes back unless its date, start, length or
// status changed since; other edits stay on it. A lesson with a calendar invite is always kept: taking it
// back would change or remove the invite's event, and Google would email the client. Pure.
import type { Booking, Lesson } from "../booking";
import { shortDate } from "../format";
import type { LessonPoint } from "./answer";
import type { RunRecord } from "./state";

export type UndoPlan = { remove: string[]; revert: { lessonId: string; to: LessonPoint }[]; kept: string[] };

const samePeople = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join(" ") === [...b].sort().join(" ");
const holds = (l: Lesson, p: LessonPoint) => l.date === p.date && l.start === p.start && l.status === p.status && l.minutes === undefined;

/**
 * What of run `r` can be taken back on booking `b` as it is now; `kept` names the lessons left as they
 * are. `invited`: the ids of `b`'s lessons that have (or may have) a calendar invite.
 */
export function undoPlan(b: Booking, r: RunRecord, invited: ReadonlySet<string>): UndoPlan {
  const plan: UndoPlan = { remove: [], revert: [], kept: [] };
  for (const a of r.added) {
    const l = b.slots.find((s) => s.id === a.lessonId);
    if (l === undefined) continue;
    const untouched =
      !invited.has(l.id) &&
      (l.status === "requested" || l.status === "offered") &&
      holds(l, a) &&
      l.sport === a.sport &&
      samePeople(l.guests, a.guests) &&
      l.price === undefined &&
      l.base === undefined &&
      l.extra === undefined &&
      l.handoff === undefined &&
      l.meeting_point === undefined;
    (untouched ? plan.remove : plan.kept).push(l.id);
  }
  for (const s of r.set) {
    const l = b.slots.find((x) => x.id === s.lessonId);
    if (l === undefined) continue;
    if (holds(l, s.after) && !invited.has(l.id)) plan.revert.push({ lessonId: l.id, to: s.before });
    else plan.kept.push(l.id);
  }
  return plan;
}

const when = (p: { date: string | null; start: string | null }) => (p.date === null ? "no date" : p.start === null ? shortDate(p.date) : `${shortDate(p.date)} ${p.start}`);
const word = (status: string) => status.charAt(0).toUpperCase() + status.slice(1);

/**
 * The dated note for a take back, like "Auto: took back Jan 14 10:00, draft not used" or "Auto: took
 * back l2 at Jan 15 12:00 (now no date, Requested), draft not used"; null when nothing was taken back.
 * It ends "you answered in the chat" instead when that is `why`.
 */
export function undoNote(r: RunRecord, plan: UndoPlan, why?: RunRecord["undone"]): string | null {
  const parts = [
    ...r.added.filter((a) => plan.remove.includes(a.lessonId)).map((a) => (a.date === null ? "a lesson with no date" : when(a))),
    ...plan.revert.map((v) => {
      const after = r.set.find((s) => s.lessonId === v.lessonId)?.after;
      return `${v.lessonId}${after === undefined ? "" : ` at ${when(after)}`} (now ${when(v.to)}, ${word(v.to.status)})`;
    }),
  ];
  return parts.length === 0 ? null : `Auto: took back ${parts.join(", ")}, ${why === "answered-elsewhere" ? "you answered in the chat" : "draft not used"}`;
}

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * True when one of your messages after `since` is the draft: the same words (spacing aside), or the
 * draft with something added around it. Sent through the WhatsApp link or pasted, the draft was used.
 */
export function draftWasSent(draft: string, messages: { fromMe: boolean; at: string; text: string | null }[], since: string): boolean {
  const want = squash(draft);
  if (want === "") return false;
  return messages.some((m) => m.fromMe && m.text !== null && Date.parse(m.at) > Date.parse(since) && squash(m.text).includes(want));
}
