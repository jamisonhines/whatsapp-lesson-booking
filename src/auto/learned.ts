// The learned file (auto_drafts.files.learned): rules the learning run wrote from the instructor's
// own edits. A rule seen only once waits in its own section and is never given to the drafter.
// Pure: no files.

/** The heading (level 2) of the section of rules not followed yet. */
export const SEEN_ONCE = "Seen once (not followed yet)";

/** The file as the drafter sees it: without the seen once section and without <!-- --> comments. */
export function activeLearned(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?-->/g, "").split("\n");
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.*?)\s*$/.exec(line);
    if (heading !== null && heading[1].length <= 2) {
      skipping = heading[1].length === 2 && heading[2].toLowerCase() === SEEN_ONCE.toLowerCase();
      if (skipping) continue;
    }
    if (!skipping) out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
