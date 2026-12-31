// The watchdog's own reading of settings.md's repair block: the same answer as the plugin's (src/settings.ts), in plain node.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { readRepairOn, repairOn } from "../src/repair-settings";
import { parseRepairBlock } from "../src/settings";

const HOME = "/home/ann";
const file = (front: string, body = "\n# Settings\n\nMy notes.\nrepair:\n  on: false\n") => `---\nname: Ann\n${front}---\n${body}`;
const block = (...lines: string[]) => file(`repair:\n${lines.map((l) => `  ${l}\n`).join("")}confirm_hours: 24\n`);
const REPO = "repo: ~/Projects/bb-plugin-lessons";

/** [what, the file, on]. */
const FILES: [string, string, boolean][] = [
  ["no file text", "", false],
  ["only notes", "# Settings\n\nrepair:\n  on: true\n", false],
  ["no repair block", file(""), false],
  ["a block with nothing in it", file("repair:\nconfirm_hours: 24\n"), false],
  ["on: true", block("on: true", REPO), true],
  ["on: true, the block last", file(`repair:\n  on: true\n  ${REPO}\n`), true],
  ["on: false", block("on: false", REPO), false],
  ["on left out", block(REPO), false],
  ["on empty", block("on:", REPO), false],
  ["on in quotes", block('on: "true"', REPO), false],
  ["on: yes", block("on: yes", REPO), false],
  ["on: 1", block("on: 1", REPO), false],
  ["on: TRUE", block("on: TRUE", REPO), true],
  ["comments and empty lines", block("# on: false", "on: true # for now", "", `${REPO}   # here`).replace("  # on", "# on"), true],
  ["a comment that turns nothing off", block("on: true # false", REPO), true],
  ["Windows line ends", block("on: true", REPO).replaceAll("\n", "\r\n"), true],
  ["off, with Windows line ends", block("on: false", REPO).replaceAll("\n", "\r\n"), false],
  ["deeper lines", file(`repair:\n      on: true\n      ${REPO}\n`), true],
  ["a space before the colon", block("on : false", REPO), false],
  ["everything", block("on: true", 'repo: "/srv/plugin"', "per_day: 2", "tell: notices", "scan: '/srv/scan.py'", "other: [5]"), true],
  ["empty extras", block("on: true", REPO, "per_day:", "tell: null", "scan: ~"), true],
  ["no repo", block("on: true"), false],
  ["a repo that is no full path", block("on: true", "repo: Projects/x"), false],
  ["a repo with a quote in it", block("on: true", "repo: /srv/it's"), false],
  ["per_day too high", block("on: true", REPO, "per_day: 9"), false],
  ["per_day in quotes", block("on: true", REPO, 'per_day: "2"'), false],
  ["tell something else", block("on: true", REPO, "tell: mail"), false],
  ["a scan that is no full path", block("on: true", REPO, "scan: scan.py"), false],
  ["words", file("repair: yes please\n"), false],
  ["a list", file("repair:\n  - on\n"), false],
  ["on one line, off", file("repair: {on: false, repo: /srv/plugin}\n"), false],
  ["on one line, on", file("repair: { on: true, repo: /srv/plugin }\n"), true],
  ["said twice", block("on: true", REPO, "on: true"), false],
  ["another block's on", file(`health_check:\n  on: false\nrepair:\n  on: true\n  ${REPO}\nauto_drafts:\n  on: false\n`), true],
  ["another block's on, repair off", file(`health_check:\n  on: true\nrepair:\n  on: false\n  ${REPO}\nauto_drafts:\n  on: true\n`), false],
];

describe("the watchdog's reading of repair.on", () => {
  test.each(FILES)("%s: as the plugin reads it", (_what, text, on) => {
    expect(parseRepairBlock(text, HOME).repair.on).toBe(on);
    expect(repairOn(text)).toBe(on);
  });

  test("what it can't tell is null, unless on is not true in it", () => {
    for (const text of ["---\nrepair:\n  on: true\n", block("on: true", "repo: >", "  /srv/plugin"), file("x: &a {on: true}\nrepair: *a\n"), block("on: true", 'repo: "/srv/\\u0061"')]) expect(repairOn(text)).toBeNull();
    expect(repairOn(block("on: false", "repo: >", "  /srv/plugin"))).toBe(false);
  });

  const dir = mkdtempSync(join(tmpdir(), "lessons-repair-settings-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  test("a file that is not there or can't be read is null", async () => {
    expect(await readRepairOn(join(dir, "settings.md"))).toBeNull();
    expect(await readRepairOn(dir)).toBeNull();
    expect(await readRepairOn(null)).toBeNull();
    writeFileSync(join(dir, "settings.md"), block("on: false", REPO));
    expect(await readRepairOn(join(dir, "settings.md"))).toBe(false);
  });
});
