// Who made the saved draft. A booking records the source and a hash of the text,
// so an edit made anywhere (the file by hand too) reads as the instructor's own.
// Pure, with no node imports: booking.ts is bundled into the page.

export const DRAFT_SOURCES = ["auto", "ai", "agent", "you"] as const;
export type DraftSource = (typeof DRAFT_SOURCES)[number];
export type DraftBy = { by: DraftSource; hash: string };

/** The length, then FNV-1a 32-bit over the UTF-16 code units. Tells a changed text apart; not for security. */
export function draftHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return `${text.length}:${h.toString(16).padStart(8, "0")}`;
}

/** The file's draft_by field; null when it is missing or can't be read. */
export function readDraftBy(value: unknown): DraftBy | null {
  if (typeof value !== "object" || value === null) return null;
  const { by, hash } = value as Record<string, unknown>;
  return (DRAFT_SOURCES as readonly unknown[]).includes(by) && typeof hash === "string" ? { by: by as DraftSource, hash } : null;
}

type Drafted = { draft: string | null; draft_by: DraftBy | null };

/** Who made the draft there is now; "you" when nothing vouches for its text. Null with no draft. */
export function draftSource(b: Drafted): DraftSource | null {
  if (b.draft === null) return null;
  return b.draft_by !== null && b.draft_by.hash === draftHash(b.draft) ? b.draft_by.by : "you";
}

/** The never-overwrite rule: an unattended draft goes only where there is none, or an untouched auto one. */
export function mayAutoReplace(b: Drafted): boolean {
  return b.draft === null || draftSource(b) === "auto";
}
