// The options an Agent may end a reply with: a fenced block of 1 to 3 choices, each a
// title, 1 to 3 bullets and the word on its button. A tap sends the title and bullets
// as the user's own message, so a button never sends words that are not on the card.
// A button line with a sentence ending in "..." is for the user to finish: it goes in the
// message box instead. A block that can't be read stays plain text. Pure.

/** `fill`: the start of a sentence only the user can finish. */
export type AgentOption = { title: string; bullets: string[]; button: string; fill: string | null };

const MAX_OPTIONS = 3;
const MAX_BULLETS = 3;
const MAX_LINE = 200;
const MAX_BUTTON = 40;
const BLOCK = /^```options[ \t]*\n([\s\S]*?)\n```[ \t]*$/gm;
/** Only the last thing in a reply is the Agent's own question: a block higher up may be a quote. */
const LAST = /\n```\s*$/;
const BULLET = /^[-*•]\s+(.+)$/;
const BUTTON = /^\[([^[\]]+)\]\s*(.*)$/;

/** No characters that can't be seen (they can carry words): what is shown is what is sent. */
const seen = (text: string) => text.replace(/\t/g, " ").replace(/(?![\n\uFE0F])[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, "");

function readOption(lines: string[]): AgentOption | null {
  const title = lines[0];
  const button = BUTTON.exec(lines[lines.length - 1]);
  const bullets = lines.slice(1, -1).map((l) => BULLET.exec(l)?.[1] ?? null);
  if (BULLET.test(title) || BUTTON.test(title) || button === null) return null;
  if (bullets.length < 1 || bullets.length > MAX_BULLETS || bullets.includes(null)) return null;
  if (lines.some((l) => l.length > MAX_LINE) || button[1].trim() === "" || button[1].length > MAX_BUTTON) return null;
  const fill = button[2] === "" ? null : /^(.*[^.…\s]\s*)(?:\.\.\.|…)$/.exec(button[2])?.[1];
  if (fill === undefined) return null;
  return { title, bullets: bullets as string[], button: button[1].trim(), fill };
}

/** An Agent's reply as its words and its options; no options when there are none or they can't be read. */
export function readOptions(text: string): { words: string; options: AgentOption[] } {
  const blocks = [...text.replace(/\r\n/g, "\n").matchAll(BLOCK)];
  if (blocks.length === 0) return { words: text, options: [] };
  const plain = { words: text.replace(/\r\n/g, "\n").replace(BLOCK, "$1").trim(), options: [] };
  if (blocks.length > 1 || !LAST.test(text.replace(/\r\n/g, "\n"))) return plain;
  const options: AgentOption[] = [];
  let lines: string[] = [];
  for (const line of seen(blocks[0][1]).split("\n").map((l) => l.trim())) {
    if (line === "") continue;
    lines.push(line);
    if (!BUTTON.test(line)) continue;
    const option = readOption(lines);
    if (option === null) return plain;
    options.push(option);
    lines = [];
  }
  if (lines.length > 0 || options.length < 1 || options.length > MAX_OPTIONS) return plain;
  return { words: text.replace(/\r\n/g, "\n").replace(BLOCK, "").trim(), options };
}

/** What a tap sends: the words on the card. */
export const optionWords = (o: AgentOption): string => [o.title, ...o.bullets.map((b) => `- ${b}`)].join("\n");

/** Which option the user's answer took, by a tap or by finishing its sentence; -1: none. */
export function pickedOption(options: AgentOption[], answer: string): number {
  const tapped = options.findIndex((o) => o.fill === null && answer === optionWords(o));
  return tapped !== -1 ? tapped : options.findIndex((o) => o.fill !== null && answer.startsWith(o.fill));
}
