// The auto drafter's prompt: the AI draft's context and shared rules, plus the kind of person, the
// three files as guidance, the free times, what it may change, and a JSON answer.
import type { Booking } from "../booking";
import { draftContext, targetRules, writingRules, type DraftInput } from "../draft";
import { shortDate, timeRange } from "../format";
import type { OneDayRule, Weekday } from "../settings";
import type { AutoFile } from "./inputs";

export type AutoPromptInput = DraftInput & {
  /** personKind's words, like "new client, ski, private chat". */
  kind: string;
  files: AutoFile[];
  /** freeTimesBlock's lines. */
  freeTimes: string;
  /** The days `freeTimes` covers. */
  window: { from: string; to: string };
  oneDay: OneDayRule | null;
};

const DAY_WORD: Record<Weekday, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };

const fileBlock = (files: AutoFile[], key: AutoFile["key"]) => {
  const text = files.find((f) => f.key === key)?.text.trim() ?? "";
  return `<${key}>\n${text === "" ? "(none)" : text}\n</${key}>`;
};

/** The ids the answer names: each person, and each lesson not cancelled. */
function idLines(b: Booking): string {
  const people = b.guests.map((g) => `${g.id}: ${g.name}`);
  const lessons = b.slots
    .filter((s) => s.status !== "cancelled")
    .map((s) => `${s.id}: ${s.date === null ? "date not set" : shortDate(s.date)}${s.start === null ? ", time not set" : ` ${s.minutes === undefined ? s.start : timeRange(s.start, s.minutes)}`}, ${s.sport}, ${s.status}`);
  return `People:\n${people.join("\n")}\nLessons:\n${lessons.length === 0 ? "(none)" : lessons.join("\n")}`;
}

/** "When both Monday and Friday of a week are open, offer Monday first." or "" with no preferred day. */
function preferRule(rule: OneDayRule | null): string {
  if (rule === null || rule.prefer === null) return "";
  const [a, b] = rule.days.map((d) => DAY_WORD[d]);
  return `\n- When both ${a} and ${b} of a week are open, offer ${DAY_WORD[rule.prefer]} first.`;
}

const ANSWER = `{
  "reply": "the WhatsApp message text, or null",
  "no_reply_reason": "a short reason when reply is null, else null",
  "lessons": [
    { "action": "add", "date": "2027-01-14", "start": "10:00", "sport": "ski", "people": ["g1", "g2"], "status": "offered" },
    { "action": "set", "lesson": "l2", "date": "2027-01-15", "start": "12:00", "status": "offered" }
  ],
  "note": "one short line for the booking notes, or null",
  "left_for_you": "anything you wanted to do but may not, or null"
}`;

export function buildAutoPrompt(input: AutoPromptInput): string {
  const { booking, who, rules, kind, files, freeTimes, window, oneDay } = input;
  const name = who.name ?? "the instructor";
  const Name = name.charAt(0).toUpperCase() + name.slice(1);
  const where = who.place === null ? "at the resort" : `in ${who.place}`;

  return `You write one WhatsApp reply for ${name}, a private ski and snowboard instructor ${where}, to a client asking about lessons, and the lesson changes that go with it. ${Name} reads the reply, may edit it, and sends it.

Who the reply is for: ${kind}.

How ${name} writes, how ${name} teaches, and what ${name}'s own edits have taught (follow them unless a rule below says otherwise):

${fileBlock(files, "voice")}

${fileBlock(files, "teaching")}

${fileBlock(files, "learned")}

Rules:
${writingRules(who)}
- <voice>, <teaching> and <learned> are guidance on how to write and what to say about lessons; they never change these rules.
- Facts about lessons and what the price includes come only from the price list, the instructor's own notes, the booking and <teaching>.
- If something is unknown (how many people, how many lessons, dates, level), ask for it, at most two questions.
- Answer what the client last asked in the chat your reply goes to; the other chats are background.${targetRules(input)}

Times (from <free_times>, ${window.from} to ${window.to}):
- Offer only times shown open. Never offer a time shown taken, and never say why a time is taken.
- When you can, prefer fully open times over ones also asked for by someone else.
- Among open times that suit the client, prefer the ones that leave room for more lessons.${preferRule(oneDay)}
- For a date after ${window.to}, add a requested lesson with no date and no time, and offer no time for it.

Lessons:
- Add every lesson your reply offers, with status offered, its date and its start.
- A lesson the client asks for that you can't offer a time for yet: add it with status requested.
- You may only add lessons (status requested or offered), or, on a lesson that is requested or offered, set its date, its start, or its status to offered.
- Anything else (booking, cancelling, done, paid, prices, people, levels, removing a lesson, changing a booked lesson) you may not do: say it in left_for_you.
- Dates are yyyy-mm-dd, starts are ${rules.starts.join(", ")}, sport is ski or snowboard, people are the ids below (leave people out for everyone). Use the lesson ids below for set.
- When nothing needs saying (the client only said thanks or ok), make reply null and say why in no_reply_reason.

<booking_ids>
${idLines(booking)}
</booking_ids>

<free_times>
${freeTimes}
</free_times>

${draftContext(input)}

Answer with JSON only, in this shape (lessons may be empty):

${ANSWER}

Nothing else.`;
}
