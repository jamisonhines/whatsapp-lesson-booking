// Name rules for people found in WhatsApp, ported from sender-app/board/reader.py:
// which stored name is a name a person chose, and which one to show. Pure.

export type NameKind = "saved" | "push" | "number";

const NAME_CAP = 120;
/** WhatsApp's own limit for push names. */
const PUSH_CAP = 60;

/** A name made safe to show: format marks (bidi, zero-width) removed, line breaks and other
 *  controls turned into spaces, spaces collapsed, cut to cap. Null when nothing is left. */
export function cleanWaName(raw: unknown, cap = NAME_CAP): string | null {
  if (typeof raw !== "string") return null;
  const kept = raw.replace(/\p{Cf}/gu, "").replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ");
  // Array.from counts whole characters, so the cut never splits an emoji.
  return Array.from(kept.trim().replace(/\s+/g, " ")).slice(0, cap).join("") || null;
}

// Base64 as it shows up in name columns: padded ("IAA="), or a long unbroken token mixing
// upper case, lower case and digits. A short unpadded word ("Nika") is valid base64 too,
// so it is never judged by the alphabet alone.
const B64_PADDED = /^[A-Za-z0-9+/]+={1,2}$/;
const B64_TOKEN = /^[A-Za-z0-9+/_-]{24,}={0,2}$/;

/** True for text that is encoded data, not a name. */
export function looksEncoded(s: string): boolean {
  const t = s.trim();
  if (B64_PADDED.test(t) && t.length % 4 === 0) return true;
  return B64_TOKEN.test(t) && /\d/.test(t) && /[a-z]/.test(t) && /[A-Z]/.test(t);
}

/** True if a client-chosen value (push name, address book name) is a name a person chose. */
export function pushNameOk(raw: unknown): boolean {
  // U+FFFD marks bytes that could not be decoded.
  if (typeof raw !== "string" || raw.includes("\ufffd")) return false;
  const name = cleanWaName(raw, Infinity);
  return name !== null && !looksEncoded(name) && /[\p{L}\p{N}\p{S}]/u.test(name);
}

/** True when there is no name, or it is only a phone number. */
export function numberOnly(name: string | null): boolean {
  return !name || /^[+\d\s().-]+$/.test(name);
}

/** The name to show, in WhatsApp's order: the saved chat name, else the address book's,
 *  else the first usable push name. A name that is only a number is passed over. */
export function pickName(src: { saved: unknown; book: unknown; pushes: unknown[] }): { name: string | null; nameKind: NameKind } {
  const saved = cleanWaName(src.saved);
  if (!numberOnly(saved)) return { name: saved, nameKind: "saved" };
  const book = pushNameOk(src.book) ? cleanWaName(src.book, PUSH_CAP) : null;
  if (!numberOnly(book)) return { name: book, nameKind: "saved" };
  const push = src.pushes.find(pushNameOk);
  if (push !== undefined) return { name: cleanWaName(push, PUSH_CAP), nameKind: "push" };
  return { name: null, nameKind: "number" };
}
