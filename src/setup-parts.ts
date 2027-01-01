// `bb lessons setup`: the nine parts of Lessons, each as its own check found it just now, and how they
// are printed. What each check looks at is in setup-checks.ts. Pure: no files, no calls.

/** In the order a person sets them up. The ids are in the --json output: keep them. */
export const PART_IDS = ["whatsapp", "page", "calendar", "sending", "drafts", "agent", "phone", "instructors", "check"] as const;
export type PartId = (typeof PART_IDS)[number];
/** `missing`: the one next thing. `note`: what is worth knowing besides, also when the part is done. */
export type Finding = { state: "done"; note?: string } | { state: "started" | "off"; missing: string; note?: string };
export type Part = { id: PartId } & Finding;

/** Longer than one Mac's or Google's usual answer; the checks run side by side, so this is the whole wait. */
export const CHECK_MS = 15_000;
const LOGS = "if it stays, look in bb plugin logs lessons";

/** An email address or a phone number, which a line taken from a file or an error could hold. A date has 8 digits. */
export function plain(words: string): string {
  return words
    .replace(/[^\s"'<>(),;:]+@[^\s"'<>(),;]+/g, "[address]")
    .replace(/\+?\d(?:[\s().-]*\d)+/g, (found) => (found.replace(/\D/g, "").length >= (found.startsWith("+") ? 7 : 9) ? "[number]" : found))
    .replace(/\s*\n\s*/g, " ");
}

/** Every check at once, each on its own clock: one that fails or never answers is told as that, and the rest still stand. */
export async function checkParts(checks: Record<PartId, () => Promise<Finding>>, o: { ms?: number; failed?: (id: PartId, cause: unknown) => void } = {}): Promise<Part[]> {
  const ms = o.ms ?? CHECK_MS;
  const one = async (id: PartId): Promise<Part> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Finding>((done) => {
      timer = setTimeout(() => done({ state: "started", missing: `This check gave no answer in ${Math.ceil(ms / 1000)} seconds. Run bb lessons setup again; ${LOGS}.` }), ms);
    });
    const look = (async () => checks[id]())().catch((cause: unknown): Finding => {
      o.failed?.(id, cause);
      return { state: "started", missing: `This check failed, so nothing is known. Run bb lessons setup again; ${LOGS}.` };
    });
    const f = await Promise.race([look, late]);
    clearTimeout(timer);
    return { id, state: f.state, ...(f.state === "done" ? {} : { missing: plain(f.missing) }), ...(f.note === undefined ? {} : { note: plain(f.note) }) } as Part;
  };
  return Promise.all(PART_IDS.map(one));
}

/** One line per part. */
export function partsText(parts: Part[]): string {
  return parts.map((p) => [`${p.id.padEnd(13)}${p.state.padEnd(9)}`, ...(p.state === "done" ? [] : [p.missing]), ...(p.note === undefined ? [] : [`(${p.note})`])].join(" ").trimEnd()).join("\n");
}
