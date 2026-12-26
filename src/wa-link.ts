// The one way the page reaches WhatsApp: a wa.me link that opens the chat on
// the device, with text ready in the box. The instructor presses send there. Pure.
import { whatsappDigits } from "./whatsapp";

/** https://wa.me/<digits>, plus ?text= when there is text; null when the number has no country code. */
export function waLink(whatsapp: string | null, text?: string): string | null {
  const digits = whatsappDigits(whatsapp);
  if (digits === null || !/^[1-9]\d{6,14}$/.test(digits)) return null;
  const t = text?.trim() ?? "";
  return t === "" ? `https://wa.me/${digits}` : `https://wa.me/${digits}?text=${encodeURIComponent(t)}`;
}
