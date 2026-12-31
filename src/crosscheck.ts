// The guard for the Agent's open access: a draft that names another booking's
// person (a full name or a WhatsApp number) gets a warning above the box, so a
// skimmed draft never carries another client's details unseen. It warns; it
// never blocks. Pure: no files.
import { tidyName, type Booking } from "./booking";
import { isInstructorChat } from "./instructor-chat";

const WORD = "[\\p{L}\\p{N}]";
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The last 9 digits of a number (7 or more digits), the part every way of writing it shares; else null. */
function numberKey(number: string | null): string | null {
  if (number === null) return null;
  const digits = number.replace(/\D/g, "").replace(/^00/, "");
  return digits.length < 7 ? null : digits.slice(-9);
}

const nameKey = (name: string) => tidyName(name).toLowerCase();
const people = (b: Booking) => [{ name: b.client, whatsapp: b.whatsapp }, ...b.guests];

/** `This draft mentions another client: <name>` for the first other person the draft names, else null. An instructor's chat is where clients are named, so there it is always null. */
export function otherClientMention(b: Booking, all: Booking[]): string | null {
  if (b.draft === null || isInstructorChat(b.id)) return null;
  const draft = b.draft;
  const ownNames = new Set(people(b).map((p) => nameKey(p.name)));
  const ownNumbers = new Set(people(b).map((p) => numberKey(p.whatsapp)).filter((k): k is string => k !== null));
  const runs = (draft.match(/\+?\d[\d\s().-]*\d/g) ?? []).map((r) => r.replace(/\D/g, ""));
  for (const o of all) {
    if (o.id === b.id || o.sample !== b.sample) continue;
    for (const p of people(o)) {
      const name = tidyName(p.name);
      const letters = (name.match(/\p{L}/gu) ?? []).length;
      if (letters >= 3 && !ownNames.has(nameKey(name))) {
        const words = name.split(" ").map(escape).join("\\s+");
        if (new RegExp(`(?<!${WORD})${words}(?!${WORD})`, "iu").test(draft)) return `This draft mentions another client: ${name}`;
      }
      const key = numberKey(p.whatsapp);
      if (key !== null && !ownNumbers.has(key) && runs.some((r) => r.includes(key))) return `This draft mentions another client: ${name}`;
    }
  }
  return null;
}
