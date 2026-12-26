// The shapes the host entry and the plugin server share for sending: what a Mac
// reports about itself, the job handed to Lessons Sender, and its result.
import { z } from "zod";

export const SEND_ID = /^[A-Za-z0-9_-]{1,40}$/;
export const sendId = z.string().regex(SEND_ID, "Not a send id");

/** A group chat id; the same shape as GROUP_JID in sender-app/sender/common.py. */
const GROUP_JID = /^(?:[1-9]\d{14,24}|[1-9]\d{7,14}-[1-9]\d{8,10})@g\.us$/;
export const isGroupJid = (jid: string): boolean => GROUP_JID.test(jid);

const ONE_TO_ONE_JID = /^(?:[1-9]\d{7,14}@s\.whatsapp\.net|[1-9]\d{7,19}@lid)$/;
/** A one-to-one chat (phone or @lid) or a group chat (the sender decides whether it may send to a group). */
export const chatJid = z.string().refine((j) => ONE_TO_ONE_JID.test(j) || GROUP_JID.test(j), "Not a chat");

/** What a Mac says about itself. null = couldn't read it (never counts as fine). */
export const macState = z
  .object({
    idleSeconds: z.number().nullable(),
    locked: z.boolean().nullable(),
    displayAsleep: z.boolean().nullable(),
    onPower: z.boolean().nullable(),
    whatsappRunning: z.boolean(),
    whatsappVersion: z.string().max(40).nullable(),
    versionProven: z.boolean(),
    senderInstalled: z.boolean(),
    senderFresh: z.boolean(),
    senderBusy: z.boolean(),
    axTrusted: z.boolean().nullable(),
    /** null: the sender may send to any chat; a list: only these. */
    allowJids: z.array(z.string().max(80)).max(200).nullable(),
    /** The sender's config switch for groups; false when absent. */
    groups: z.boolean(),
    /** Which groups it may send to: "all", a list, or null (none named). */
    allowGroups: z.union([z.literal("all"), z.array(z.string().max(80)).max(200)]).nullable(),
    /** The sender's config switch for making groups (install.py allow-create); false when absent. */
    create: z.boolean(),
    /** The sender's create guard: this WhatsApp version passed a create dry run (its own list, not the send one). */
    createProven: z.boolean(),
  })
  .strict();
export type MacState = z.infer<typeof macState>;

/** The message a send replies to: who wrote it, when, and its text (as the sender finds it on screen). */
export const replyIn = z.object({ from_me: z.boolean(), at: z.string().max(40), text: z.string().min(1).max(200).refine((t) => !t.includes("\0"), "No NUL") }).strict();
export type JobReply = z.infer<typeof replyIn>;

const jobShape = z
  .object({
    send_id: sendId,
    chat_jid: chatJid,
    text: z.string().min(1).max(4000),
    dry: z.boolean(),
    reply: replyIn.optional(),
    new_chat: z.literal(true).optional(),
    probe: z.literal("reply").optional(),
  })
  .strict();
/** The cross-field rules, shared by the job and the host's send input. */
const jobRules = <S extends typeof jobShape>(schema: S) =>
  schema
    .refine((j) => j.probe === undefined || j.dry, { message: "A probe is a dry run", path: ["probe"] })
    .refine((j) => j.new_chat === undefined || j.chat_jid.endsWith("@s.whatsapp.net"), { message: "A new chat needs a phone jid", path: ["new_chat"] })
    .refine((j) => j.new_chat === undefined || j.reply === undefined, { message: "A new chat has no message to reply to", path: ["reply"] });

export const jobIn = jobRules(jobShape);
export type Job = z.infer<typeof jobIn>;
/** The host's send input: the job plus when the server issued it (a late delivery is refused). */
export const sendIn = jobRules(jobShape.extend({ issued_at: z.string().max(40) }).strict());

export const RESULT_STATES = ["pending", "sent", "failed", "unknown", "dry"] as const;
/**
 * `probe`: a reply probe's block (dry results only, bb lessons send-test --probe reply). The
 * sender writes only codes, counts, booleans and fixed words into it (sender/reply.py).
 */
export const sendResult = z
  .object({ state: z.enum(RESULT_STATES), code: z.string().max(80).nullable(), pressed: z.boolean().nullable(), probe: z.record(z.string(), z.unknown()).optional() })
  .strict();
export type SendResult = z.infer<typeof sendResult>;

// Making a WhatsApp group (make-groups). The same rules as sender-app/sender/create_job.py.

/** Create ids start with g (send ids with s), so results/<id>.json never collides. */
export const CREATE_ID = /^g[A-Za-z0-9_-]{1,39}$/;
export const createId = z.string().regex(CREATE_ID, "Not a create id");
/** One group member's number, +<country code><digits>. */
export const MEMBER = /^\+[1-9]\d{7,14}$/;

const createShape = z
  .object({
    create_id: createId,
    // Trimmed, one line: the sender refuses anything else (bad_name).
    name: z
      .string()
      .min(1)
      .max(100)
      .refine((n) => n === n.trim() && !/[\r\n\0\u2028\u2029]/.test(n), "One trimmed line"),
    members: z
      .array(z.string().regex(MEMBER, "Not a number with a country code"))
      .min(1)
      .max(9)
      .refine((m) => new Set(m).size === m.length, "A member is listed twice"),
    dry: z.boolean().optional(),
  })
  .strict();
/** The create job file, as the sender reads it. */
export const createJobIn = createShape.extend({ created_at: z.string().max(40) }).strict();
export type CreateJob = z.infer<typeof createJobIn>;
/** The host's create input: the job without its file time, plus when the server issued it. */
export const createIn = createShape.extend({ issued_at: z.string().max(40) }).strict();

export const CREATE_STATES = ["made", "failed", "unknown", "dry"] as const;
/** The sender's result for one create: codes, a count, booleans and the group jid, never names or numbers. */
export const createResult = z.object({
  create_id: createId,
  state: z.enum(CREATE_STATES),
  code: z.string().max(80).nullable(),
  /** How many times Create was pressed (0 or 1). */
  pressed: z.number().int(),
  group_jid: z.string().regex(GROUP_JID).nullable(),
  /** A WhatsApp window or alert was left open on the Mac (nothing is pressed after Create). */
  left_open: z.boolean(),
  finished: z.string().max(40),
});
export type CreateResult = z.infer<typeof createResult>;
export const createResultOut = z.union([createResult, z.object({ state: z.literal("pending") }).strict()]);
export type CreateResultOut = z.infer<typeof createResultOut>;
