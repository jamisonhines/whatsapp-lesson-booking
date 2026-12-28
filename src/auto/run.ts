// One auto run for one due chat: read the booking and its chats, ask the model once, and apply what
// passes planApply through the store (one lessons write against the first read), then the note, then
// the draft last. Nothing half done stays: a draft that can't be saved takes the run's lessons back.
// Over an untouched auto draft, that draft is cleared and the run that wrote it taken back first, so
// offers never stack and the old offer is never sendable while the model thinks.
// Every file read and write goes through `deps`, so the server holds the queues and a test the fakes.
import { CHANGED_MEANWHILE, lessonsFingerprint, type Booking } from "../booking";
import { bookingChats, DRAFT_CHAT_WENT, type ChatTab } from "../chats";
import { draftHash, draftSource, mayAutoReplace } from "../draft-by";
import type { DraftInput } from "../draft";
import { shortDate } from "../format";
import { partHash } from "../lessons";
import type { Rules } from "../rules";
import type { OneDayRule, PlaceSettings } from "../settings";
import { DRAFT_CHANGED, type DraftTarget } from "../store";
import { utcToWall } from "../tz";
import { noteText, parseAutoAnswer, planApply, type ApplyPlan, type Now } from "./answer";
import { autoWindow, freeTimesBlock, personKind, type AutoFile, type SlotView } from "./inputs";
import { buildAutoPrompt } from "./prompt";
import { MAX_AUTO_RUNS_PER_DAY, newRunId, type RunRecord } from "./state";
import { DRAFT_WHY, type WatchedChat } from "./watch";

export type { RunRecord } from "./state";

export type AutoDeps = {
  now(): Date;
  today(): Promise<string>;
  rules(): Promise<Rules>;
  who(): Promise<PlaceSettings>;
  notes(): Promise<string>;
  oneDay(): Promise<OneDayRule | null>;
  files(): Promise<AutoFile[]>;
  readBooking(id: string): Promise<Booking>;
  listBookings(): Promise<Booking[]>;
  /** Every chat of the booking; throws when `target` itself can't be read. */
  readChats(b: Booking, target: ChatTab): Promise<DraftInput["chats"]>;
  /** `checked` false when the calendar or days off could not be read. */
  freeTimes(all: Booking[], b: Booking, from: string, to: string): Promise<{ slots: SlotView[]; checked: boolean }>;
  /**
   * The ids of `b`'s lessons that have a calendar invite, or may have one: while the sync is on and
   * the calendar has not been read in full, every dated Offered lesson. Never moved by a run.
   */
  invited(b: Booking): Promise<ReadonlySet<string>>;
  runModel(prompt: string): Promise<string>;
  /** One lessons write; throws CHANGED_MEANWHILE when the people or lessons no longer match `baseHash`. */
  applyLessons(bookingId: string, plan: ApplyPlan, baseHash: string): Promise<Booking>;
  addNote(bookingId: string, text: string): Promise<void>;
  /** Saves the draft by "auto"; refuses when the draft or its chat changed since `expected`, or (YOU_TYPING) while someone is typing on the booking. */
  writeDraft(bookingId: string, text: string, expected: { draft: string | null; draftFor: string; draftChat: DraftTarget }, run: Pick<RunRecord, "id" | "kind" | "files">): Promise<Booking>;
  /**
   * Takes back what run `record` changed that is still as it left it, and sets `record.undone`.
   * Throws when the lessons could not be taken back (then nothing changed and `undone` stays null).
   */
  takeBack(record: RunRecord, why: NonNullable<RunRecord["undone"]>): Promise<TakenBack>;
  /**
   * True when the instructor's messages in `record`'s chat since the run hold `draft` (sent through the
   * WhatsApp link, or pasted); false when they don't. Throws when the chat's text can't be read, so the
   * run is tried again rather than taking back an offer the client may have. Read only.
   */
  draftSent(b: Booking, record: RunRecord, draft: string): Promise<boolean>;
  /** The booking's newest run whose draft had this draftHash; null when none is on record. */
  runFor(bookingId: string, hash: string): Promise<RunRecord | null>;
  /**
   * Clears the draft only while it is still this very text by auto and no page send or typing is on the
   * booking; false when it is not cleared. `why` "replaced": this run replaces it.
   */
  clearDraft(bookingId: string, text: string, why?: "replaced"): Promise<boolean>;
};

/** A take back that went through: "note-failed" when its lessons went back but the dated note could not be saved. */
export type TakenBack = "done" | "note-failed";

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Why no lesson, note or draft may be written to `b` at all; null when they may. */
function unwritable(b: Booking): string | null {
  if (b.unreadable) return "the booking file can't be read";
  if (b.legacy) return "the booking is in the old format";
  if (b.partProblems.length > 0) return "the booking's people or lessons have a problem in the file";
  return null;
}

/** A start today that has already begun is never open: `now` is the clock in settings.md's time zone. */
function notPast(slots: SlotView[], now: Now): SlotView[] {
  return slots.map((s) => {
    if (s.date > now.date || (s.date === now.date && s.start > now.time)) return s;
    return s.view === "own" ? { ...s, taken: true as const } : { date: s.date, start: s.start, view: "taken" as const };
  });
}

const STATUS = (status: string) => status.charAt(0).toUpperCase() + status.slice(1);
const when = (p: { date: string | null; start: string | null }) => (p.date === null ? "no date yet" : p.start === null ? shortDate(p.date) : `${shortDate(p.date)}, ${p.start}`);

/**
 * One run for `chat` (`at`: the newest message it answers). Ends in a record: drafted, no-reply, or
 * skipped with a reason. Throws only for what is worth trying again (the model or the chat could not
 * be reached): then nothing was written.
 */
export async function autoRun(deps: AutoDeps, chat: WatchedChat & { at: string }): Promise<RunRecord> {
  const record: RunRecord = {
    id: newRunId(),
    bookingId: chat.bookingId,
    chatKey: chat.key,
    tab: chat.tab,
    messageAt: chat.at,
    at: deps.now().toISOString(),
    outcome: "skipped",
    reason: null,
    added: [],
    set: [],
    draftHash: null,
    leftForYou: null,
    lines: [],
    kind: "",
    files: { voice: null, teaching: null, learned: null },
    undone: null,
  };
  const b = await deps.readBooking(chat.bookingId);
  const refused = unwritable(b);
  if (refused !== null) return ended(record, "skipped", refused);
  if (!mayAutoReplace(b)) return ended(record, "skipped", DRAFT_WHY[draftSource(b) as keyof typeof DRAFT_WHY]);
  if (draftSource(b) === "auto") return replace(deps, record, chat, b);
  return draftFrom(deps, record, chat, b);
}

/**
 * Over an untouched auto draft: the draft is cleared first (only while it is still that very text and
 * no send or typing is on the booking), so Send can never send an offer the booking no longer holds;
 * then the run that wrote it is taken back ("replaced"), the booking is read again, and the run drafts
 * from that read. A draft that can't be cleared ends the run skipped, with nothing taken back. A draft
 * the chat shows was already sent from WhatsApp is not replaced: the client has its offer, so it is
 * only cleared, nothing is taken back, and the run goes on as over no draft.
 */
async function replace(deps: AutoDeps, record: RunRecord, chat: WatchedChat & { at: string }, b: Booking): Promise<RunRecord> {
  const old = b.draft as string;
  const prior = await deps.runFor(b.id, draftHash(old));
  if (prior === null) return ended(record, "skipped", "the auto draft's run is not on record");
  const sent = prior.undone === null && (await deps.draftSent(b, prior, old));
  if (!(await deps.clearDraft(b.id, old, sent ? undefined : "replaced"))) return ended(record, "skipped", "the old auto draft could not be cleared");
  // A run already taken back (its draft could not be cleared then) has nothing left to take.
  if (!sent && prior.undone === null) {
    try {
      await deps.takeBack(prior, "replaced");
    } catch {
      return ended(record, "skipped", "the auto draft's lessons could not be taken back");
    }
  }
  const fresh = await deps.readBooking(b.id);
  const refused = unwritable(fresh);
  if (refused !== null) return ended(record, "skipped", refused);
  // Only a draft written meanwhile is here now: it is never replaced.
  if (fresh.draft !== null) return ended(record, "skipped", draftSource(fresh) === "auto" ? "an auto draft was written meanwhile" : DRAFT_WHY[draftSource(fresh) as keyof typeof DRAFT_WHY]);
  return draftFrom(deps, record, chat, fresh);
}

function ended(record: RunRecord, outcome: RunRecord["outcome"], reason: string | null): RunRecord {
  record.outcome = outcome;
  record.reason = reason;
  return record;
}

/** The run from booking read `b` on: everything it writes is checked against that read. */
async function draftFrom(deps: AutoDeps, record: RunRecord, chat: WatchedChat & { at: string }, b: Booking): Promise<RunRecord> {
  // The chat must still be the one that was due: the same group, or the same person's number.
  const target = bookingChats(b).find((t) => t.key === chat.tab && (chat.kind === "group" ? t.kind === "group" && t.jid === chat.jid : t.kind === "person" && t.phone === chat.phone));
  if (target === undefined) return ended(record, "skipped", "the chat is no longer on this booking");

  const [rules, who, notes, oneDay, files, all, today] = await Promise.all([deps.rules(), deps.who(), deps.notes(), deps.oneDay(), deps.files(), deps.listBookings(), deps.today()]);
  const chats = await deps.readChats(b, target);
  const now = utcToWall(deps.now().toISOString(), who.timeZone);
  const window = autoWindow(today);
  const free = await deps.freeTimes(all, b, window.from, window.to);
  const slots = notPast(free.slots, now);
  record.kind = personKind(b, target, all);
  for (const f of files) record.files[f.key] = f.state === "ok" || f.state === "too-big" ? draftHash(f.text) : null;
  // A tagged message is answered in the chat it was tagged in (the lead's when it names none). The tag is never written.
  const replyTo = b.reply_to !== null && (b.reply_to.chat ?? b.guests[0]?.id) === target.key ? b.reply_to : null;
  const prompt = buildAutoPrompt({ booking: b, today, chats, target, replyTo, rules, who, instructorNotes: notes, kind: record.kind, files, freeTimes: freeTimesBlock(slots, free.checked), window, oneDay });

  const output = await deps.runModel(prompt);
  let answer;
  try {
    answer = parseAutoAnswer(output);
  } catch (cause) {
    return ended(record, "skipped", errorText(cause));
  }
  record.leftForYou = answer.leftForYou;
  if (answer.reply === null) return ended(record, "no-reply", answer.noReplyReason ?? "no reason given");
  // Asked after the model call, so an invite sent while it thought counts.
  const planned = planApply(answer, b, slots, window, free.checked, rules, now, await deps.invited(b));
  if ("refused" in planned) return ended(record, "skipped", planned.refused);
  const { plan } = planned;
  record.leftForYou = [...plan.leftForYou, ...(answer.leftForYou === null ? [] : [answer.leftForYou])].join("; ") || null;

  /** Takes back what this run already wrote, and ends it skipped. A take back that fails leaves the record open for a later one. */
  const giveBack = async (reason: string) => {
    let taken: TakenBack;
    try {
      taken = await deps.takeBack(record, "cleared");
    } catch {
      return ended(record, "skipped", `${reason}; its lessons could not be taken back`);
    }
    return ended(record, "skipped", taken === "note-failed" ? `${reason}; its lessons were taken back, but the note saying so could not be saved` : reason);
  };

  let after = b;
  if (plan.adds.length + plan.sets.length > 0) {
    try {
      after = await deps.applyLessons(b.id, plan, partHash(b));
    } catch (cause) {
      return ended(record, "skipped", errorText(cause) === CHANGED_MEANWHILE ? "the booking changed while drafting" : "the lessons could not be saved");
    }
    // The write started from this very read, so the lessons it made are the ones not in it, in order.
    record.added = after.slots
      .filter((l) => !b.slots.some((x) => x.id === l.id))
      .map((l) => ({ lessonId: l.id, date: l.date, start: l.start, status: l.status, sport: l.sport, guests: [...l.guests] }));
    record.set = plan.sets.map((s) => ({ lessonId: s.lesson, before: s.before, after: s.after }));
    record.lines = [...record.added.map((a) => `Auto added: ${when(a)}, ${STATUS(a.status)}`), ...record.set.map((s) => `Auto changed ${s.lessonId}: ${when(s.after)}, ${STATUS(s.after.status)}`)];
  }

  const note = noteText(plan, answer.note);
  if (note !== null) {
    try {
      await deps.addNote(b.id, note);
    } catch {
      return giveBack("the note could not be saved");
    }
  }

  try {
    // Last, so draft_for matches the lessons as they now are and no stale-draft line shows.
    const saved = await deps.writeDraft(b.id, answer.reply, { draft: b.draft, draftFor: lessonsFingerprint(after, rules.currency), draftChat: { key: target.key, jid: target.jid, phone: target.phone } }, record);
    record.draftHash = saved.draft === null ? null : draftHash(saved.draft);
  } catch (cause) {
    const why = errorText(cause);
    return giveBack(why === DRAFT_CHANGED ? "you saved a draft meanwhile" : why === DRAFT_CHAT_WENT ? "the chat is no longer on this booking" : why === YOU_TYPING ? YOU_TYPING : "the draft could not be saved");
  }
  return ended(record, "drafted", null);
}

/** writeDraft's refusal while someone is typing in the booking's reply box: the run's draft would replace their words. */
export const YOU_TYPING = "you started typing in the reply box";
/** The card's line once today's runs reach MAX_AUTO_RUNS_PER_DAY. */
export const AUTO_PAUSED = `Paused for today: ${MAX_AUTO_RUNS_PER_DAY} auto drafts written.`;
/** `bb lessons auto run` while another run is going. */
export const AUTO_BUSY = "An auto draft is being written. Try again in a minute.";
