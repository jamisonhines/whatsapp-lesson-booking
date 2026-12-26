// WhatsApp numbers: the digits for https://wa.me/<digits>, or null when the
// number can't be turned into a safe link. Pure: no files.

/** True when the text is a number with a country code that wa.me can open. */
export function whatsappDigits(number: string | null): string | null {
  if (number === null) return null;
  const text = number.trim();
  // A leading 0 (not 00) or +0 is a local number: the country code is missing.
  const compact = text.replace(/\s/g, "");
  if (/^\+0/.test(compact) || /^0(?!0)/.test(compact)) return null;
  const digits = text.replace(/\D/g, "");
  if (digits === "") return null;
  if (text.startsWith("+")) return digits;
  // 00 is the dialling prefix for "country code follows".
  if (digits.startsWith("00")) return digits.length > 2 && digits[2] !== "0" ? digits.slice(2) : null;
  // No + and no 00: only trust a number long enough to already hold a country code.
  return digits.length >= 11 && digits.length <= 15 ? digits : null;
}

/** True when typed text is a phone number (7 or more digits, with only + ( ) - and spaces around them), not a name. */
export function looksLikeNumber(text: string): boolean {
  const t = text.trim();
  return /^\+?[\d\s()-]+$/.test(t) && t.replace(/\D/g, "").length >= 7;
}
