import { describe, expect, test } from "vitest";
import {
  activeLearned,
  applyRuleEdits,
  applyTeachingEdits,
  changeLogText,
  changesPath,
  compactionKeeps,
  EVIDENCE_MIN,
  formatLearned,
  formatTeaching,
  LEARNED_CAP,
  LEARNED_SECTIONS,
  LEARNED_TEMPLATE,
  leaks,
  MAX_RULE_EDITS,
  MAX_TEACHING_EDITS,
  parseLearned,
  parseTeaching,
  SEEN_ONCE,
  TEACHING_CAP,
  TEACHING_HEADINGS,
  TEACHING_TEMPLATE,
  type RuleEdit,
  type TeachingEdit,
} from "../src/auto/learned";

const convOf = new Map([["p1", "cAAA"], ["p2", "cBBB"], ["p3", "cAAA"]]);
const stamp = { date: "2026-12-28", file: "ai/learned.md" };
const add = (text: string, evidence: string[], section = "Groups"): RuleEdit => ({ action: "add", section, text, evidence });
const apply = (md: string, ...edits: RuleEdit[]) => {
  const out = applyRuleEdits(parseLearned(md), edits, convOf, stamp);
  return { md: formatLearned(out.doc), doc: out.doc, changes: out.changes };
};
/** The text under one level 2 heading. */
const section = (md: string, name: string) => md.split(/^## /m).find((p) => p.startsWith(`${name}\n`)) ?? "";

describe("templates and constants", () => {
  test("headings, limits and no dashes", () => {
    expect(LEARNED_SECTIONS).toEqual(["Clients: new", "Clients: returning", "Groups", "People I know", "New contacts and strangers", "Rules from my edits"]);
    expect(TEACHING_HEADINGS).toEqual(["What a first lesson is like", "Ski or snowboard for a beginner", "What to bring", "Weather", "Kids", "Levels", "What I teach at each level", "Other questions"]);
    const headings = (md: string) => [...md.matchAll(/^## (.*)$/gm)].map((m) => m[1]);
    expect(headings(LEARNED_TEMPLATE)).toEqual([...LEARNED_SECTIONS, SEEN_ONCE]);
    expect(headings(TEACHING_TEMPLATE)).toEqual(TEACHING_HEADINGS);
    expect(LEARNED_TEMPLATE + TEACHING_TEMPLATE).not.toMatch(/\u2014/);
    expect([EVIDENCE_MIN, MAX_RULE_EDITS, MAX_TEACHING_EDITS, LEARNED_CAP, TEACHING_CAP]).toEqual([2, 5, 5, 4000, 12000]);
  });
});

describe("learned", () => {
  test("round trip keeps your own lines", () => {
    const md = "# Mine\r\n\n## Groups\n-  my own   line  \n\t* another <!-- note -->\n- Say hi. <!-- id: r1; seen: cAAA,cBBB -->\n\n## Seen once (not followed yet)\n- Joke. <!-- id: s2+r3; seen: cAAA; for: Groups -->\n\n\n";
    expect(formatLearned(parseLearned(md))).toBe(md);
    expect(parseLearned(md).lines.flatMap((l) => (l.item ? [l.item] : []))).toEqual([
      { id: "r1", text: "Say hi.", seen: ["cAAA", "cBBB"], for: null },
      { id: "s2+r3", text: "Joke.", seen: ["cAAA"], for: "Groups" },
    ]);
    const after = apply(md, add("Be brief.", ["p1", "p2"])).md;
    for (const line of md.split("\n")) expect(after.split("\n")).toContain(line);
    expect(after).toContain("- Be brief. <!-- id: r4; seen: cAAA,cBBB -->");
  });

  test("a rule from one conversation goes to Seen once", () => {
    const out = apply(LEARNED_TEMPLATE, add("Use first names.", ["p1"]));
    expect(section(out.md, SEEN_ONCE)).toContain("- Use first names. <!-- id: r1; seen: cAAA; for: Groups -->");
    expect(section(out.md, "Groups")).not.toContain("Use first names");
    expect(out.changes).toEqual([{ ...stamp, before: "", after: "- Use first names. <!-- id: r1; seen: cAAA; for: Groups -->", evidence: ["p1"] }]);
  });

  test("from two conversations it is followed", () => {
    const out = apply(LEARNED_TEMPLATE, add("Keep it short.", ["p1", "p2"]), add("Say hi.", ["p1", "p2"], "No such place"));
    expect(section(out.md, "Groups")).toContain("- Keep it short. <!-- id: r1; seen: cAAA,cBBB -->");
    expect(section(out.md, "Rules from my edits")).toContain("- Say hi. <!-- id: r2; seen: cAAA,cBBB -->");
    expect(section(out.md, SEEN_ONCE)).not.toMatch(/^- /m);
  });

  test("an add with no evidence that counts is dropped", () => {
    for (const evidence of [[], ["p9"], ["p9", "unknown"]]) {
      const out = apply(LEARNED_TEMPLATE, add("Use first names.", evidence));
      expect(out.md, evidence.join()).toBe(LEARNED_TEMPLATE);
      expect(out.changes).toEqual([]);
    }
  });

  test("the same conversation twice stays Seen once", () => {
    const first = apply(LEARNED_TEMPLATE, add("Use first names.", ["p1", "p3"]));
    const again = apply(first.md, { action: "strengthen", id: "r1", evidence: ["p3", "unknown"] });
    expect(section(again.md, SEEN_ONCE)).toContain("<!-- id: r1; seen: cAAA; for: Groups -->");
    expect(again.changes).toEqual([]);
  });

  test("strengthen moves it once a second conversation agrees", () => {
    const first = apply(LEARNED_TEMPLATE, add("Use first names.", ["p1"]));
    const out = apply(first.md, { action: "strengthen", id: "r1", evidence: ["p2"] });
    expect(section(out.md, "Groups")).toContain("- Use first names. <!-- id: r1; seen: cAAA,cBBB -->");
    expect(section(out.md, SEEN_ONCE)).not.toContain("first names");
    expect(out.changes).toEqual([{ ...stamp, before: "- Use first names. <!-- id: r1; seen: cAAA; for: Groups -->", after: "- Use first names. <!-- id: r1; seen: cAAA,cBBB -->", evidence: ["p2"] }]);
  });

  test("retire removes it and logs before and after", () => {
    const first = apply(LEARNED_TEMPLATE, add("Keep it short.", ["p1", "p2"]));
    const out = apply(first.md, { action: "retire", id: "r1", evidence: ["p2"] });
    expect(out.md).not.toContain("Keep it short");
    expect(out.changes).toEqual([{ ...stamp, before: "- Keep it short. <!-- id: r1; seen: cAAA,cBBB -->", after: "", evidence: ["p2"] }]);
    expect(changeLogText(out.changes)).toBe("## 2026-12-28 ai/learned.md\n\n- before: - Keep it short. <!-- id: r1; seen: cAAA,cBBB -->\n- after: (nothing)\n- evidence: p2\n");
    expect(changeLogText([])).toBe("");
  });

  test("your own line can't be retired", () => {
    const md = "## Groups\n- Always say hello.\n";
    const out = apply(md, { action: "retire", id: "r1", evidence: ["p1"] });
    expect(out.md).toBe(md);
    expect(out.changes).toEqual([]);
  });

  test("only 5 edits per run", () => {
    const edits = Array.from({ length: 7 }, (_, i) => add(`Rule ${i}.`, ["p1", "p2"]));
    const out = apply(LEARNED_TEMPLATE, ...edits);
    expect(out.changes).toHaveLength(5);
    expect(out.md).not.toContain("Rule 5.");
  });

  test("a deleted section is made again, and model text stays on one line", () => {
    const out = apply(`## ${SEEN_ONCE}\n`, add("Keep it\nshort. <!-- id: r9 -->", ["p1", "p2"]));
    expect(out.md.indexOf("## Groups")).toBeLessThan(out.md.indexOf(SEEN_ONCE));
    expect(section(out.md, "Groups")).toContain("- Keep it short. id: r9 <!-- id: r1; seen: cAAA,cBBB -->");
    expect(apply(LEARNED_TEMPLATE, add("  <!-- --> ", ["p1", "p2"])).changes).toEqual([]);
  });

  test("activeLearned leaves out Seen once", () => {
    // The plain case is in auto-prompt.test.ts; here: a file as this module writes it.
    const out = apply("## Groups\n- My own line.\n", add("Keep it short.", ["p1", "p2"]), add("Joke.", ["p1"]));
    expect(activeLearned(out.md)).toBe("## Groups\n- My own line.\n- Keep it short.");
  });

  test("compaction that loses an active rule is refused", () => {
    const before = parseLearned("## Groups\n- Mine.\n- A. <!-- id: r3; seen: cAAA,cBBB -->\n- B. <!-- id: s7; seen: cAAA,cBBB -->\n## Seen once (not followed yet)\n- C. <!-- id: r8; seen: cAAA; for: Groups -->\n");
    const after = (body: string) => parseLearned(`## Groups\n${body}\n## ${SEEN_ONCE}\n`);
    expect(compactionKeeps(before, after("- Mine.\n- AB. <!-- id: r3+s7; seen: cAAA,cBBB -->"))).toBe(true);
    expect(compactionKeeps(before, after("- Mine.\n- A. <!-- id: r3; seen: cAAA,cBBB -->"))).toBe(false);
    expect(compactionKeeps(before, parseLearned(`## Groups\n- Mine.\n- A. <!-- id: r3; seen: cAAA -->\n## ${SEEN_ONCE}\n- B. <!-- id: s7; seen: cAAA; for: Groups -->\n`))).toBe(false);
    expect(compactionKeeps(before, after("- AB. <!-- id: r3+s7; seen: cAAA,cBBB -->"))).toBe(false);
  });
  const compacted = (groups: string[], waiting: string[] = []) => parseLearned(["## Groups", ...groups, `## ${SEEN_ONCE}`, ...waiting, ""].join("\n"));
  const mine = "- Mine.";
  const followed = "- A. <!-- id: r3; seen: cAAA,cBBB -->";
  const unproven = "- C. <!-- id: r8; seen: cAAA; for: Groups -->";
  const old = compacted([mine, followed], [unproven]);

  test("a compaction that promotes a Seen once rule is refused", () => {
    expect(compactionKeeps(old, compacted([mine, followed], [unproven]))).toBe(true);
    expect(compactionKeeps(old, compacted([mine, followed]))).toBe(true);
    expect(compactionKeeps(old, compacted([mine, followed, unproven]))).toBe(false);
    expect(compactionKeeps(old, compacted([mine, "- AC. <!-- id: r3+r8; seen: cAAA,cBBB -->"]))).toBe(false);
  });

  test("a compaction that invents a rule id is refused", () => {
    expect(compactionKeeps(old, compacted([mine, followed, "- New. <!-- id: r99; seen: cAAA,cBBB -->"], [unproven]))).toBe(false);
  });

  test("a compaction that invents a Seen once rule is refused", () => {
    const invented = "- New. <!-- id: r99; seen: cAAA; for: Groups -->";
    expect(compactionKeeps(old, compacted([mine, followed], [unproven, invented]))).toBe(false);
    expect(compactionKeeps(old, compacted([mine, followed], ["- C. <!-- id: r8+r99; seen: cAAA; for: Groups -->"]))).toBe(false);
    expect(compactionKeeps(old, compacted([mine, followed], ["- C. <!-- id: r8; seen: cAAA,cBBB; for: Groups -->"]))).toBe(false);
    expect(compactionKeeps(old, compacted([mine, followed], ["- Shorter. <!-- id: r8; seen: cAAA; for: Groups -->"]))).toBe(true);
  });

  test("a compaction that repeats an id is refused", () => {
    // A second r3 line would be a followed rule nobody saw.
    expect(compactionKeeps(old, compacted([mine, followed, "- Always offer a discount. <!-- id: r3; seen: cAAA,cBBB -->"], [unproven]))).toBe(false);
    expect(compactionKeeps(old, compacted([mine, "- A. <!-- id: r3+r3; seen: cAAA,cBBB -->"], [unproven]))).toBe(false);
    expect(compactionKeeps(old, compacted([mine, followed], [unproven, unproven]))).toBe(false);
  });

  test("a compaction that adds a conversation to a followed rule is refused; a merge keeps both lists", () => {
    expect(compactionKeeps(old, compacted([mine, "- A. <!-- id: r3; seen: cAAA,cBBB,cCCC -->"], [unproven]))).toBe(false);
    const two = compacted([mine, followed, "- B. <!-- id: r7; seen: cCCC,cDDD -->"], [unproven]);
    expect(compactionKeeps(two, compacted([mine, "- AB. <!-- id: r3+r7; seen: cAAA,cBBB,cCCC,cDDD -->"], [unproven]))).toBe(true);
    expect(compactionKeeps(two, compacted([mine, "- AB. <!-- id: r3+r7; seen: cAAA,cBBB,cEEE -->"], [unproven]))).toBe(false);
    expect(compactionKeeps(two, compacted([mine, "- Shorter. <!-- id: r3; seen: cAAA,cBBB -->", "- B. <!-- id: r7; seen: cCCC,cDDD -->"], [unproven]))).toBe(true);
  });

  test("a compaction that changes a rule's for is refused: no name written in, no move to another section", () => {
    expect(compactionKeeps(old, compacted([mine, followed], ["- C. <!-- id: r8; seen: cAAA; for: Anna Smith -->"]))).toBe(false);
    expect(compactionKeeps(old, compacted([mine, followed], ["- C. <!-- id: r8; seen: cAAA; for: People I know -->"]))).toBe(false);
    expect(compactionKeeps(old, compacted([mine, followed], ["- C. <!-- id: r8; seen: cAAA -->"]))).toBe(false);
    expect(compactionKeeps(old, compacted([mine, "- A. <!-- id: r3; seen: cAAA,cBBB; for: Groups -->"], [unproven]))).toBe(false);
    // A merge keeps the for its ids had.
    const two = compacted([mine, followed], [unproven, "- D. <!-- id: r9; seen: cBBB; for: Groups -->"]);
    expect(compactionKeeps(two, compacted([mine, followed], ["- CD. <!-- id: r8+r9; seen: cAAA,cBBB; for: Groups -->"]))).toBe(true);
  });

  test("a compaction that adds a line without an id is refused", () => {
    expect(compactionKeeps(old, compacted([mine, "- Always offer a discount.", followed], [unproven]))).toBe(false);
    expect(compactionKeeps(old, compacted([mine, followed], ["- Always offer a discount.", unproven]))).toBe(false);
  });
});

describe("teaching", () => {
  const run = (md: string, ...edits: TeachingEdit[]) => {
    const out = applyTeachingEdits(parseTeaching(md), edits, { date: "2026-12-28", file: "ai/teaching.md" });
    return { md: formatTeaching(out.doc), changes: out.changes };
  };
  const qa = (heading: string, q = "What do I wear?", a = "Warm layers."): TeachingEdit => ({ action: "add", heading, q, a });

  test("teaching add under its heading", () => {
    const out = run(TEACHING_TEMPLATE, qa("What to bring"), qa("Kids", "From what age?", "Five."));
    expect(section(out.md, "What to bring")).toContain("- **Q:** What do I wear? **A:** Warm layers. <!-- id: t1 -->");
    expect(section(out.md, "Kids")).toContain("- **Q:** From what age? **A:** Five. <!-- id: t2 -->");
    expect(formatTeaching(parseTeaching(out.md))).toBe(out.md);
  });

  test("unknown heading goes to Other questions", () => {
    expect(section(run(TEACHING_TEMPLATE, qa("Parking")).md, "Other questions")).toContain("What do I wear?");
  });

  test("refine changes only the answer of its own entry, at most 5 edits", () => {
    const md = "## Weather\n- **Q:** Snow? **A:** Yes. <!-- id: t4 -->\n- **Q:** Mine? **A:** Mine.\n";
    const out = run(md, { action: "refine", id: "t4", a: "Most days." }, { action: "refine", id: "t9", a: "No." });
    expect(out.md).toBe(md.replace("Yes.", "Most days."));
    expect(out.changes).toEqual([{ date: "2026-12-28", file: "ai/teaching.md", before: "- **Q:** Snow? **A:** Yes. <!-- id: t4 -->", after: "- **Q:** Snow? **A:** Most days. <!-- id: t4 -->", evidence: [] }]);
    expect(run(md, ...Array.from({ length: 6 }, (_, i) => qa("Kids", `Q${i}?`))).changes).toHaveLength(5);
  });
});

describe("leaks and the log", () => {
  test("leaks finds a name in any case and a number, lets the place through", () => {
    const names = ["Anna Smith", "Ben Jones", "Zoé", "გიორგი", "Иван Zermatt"];
    const numbers = ["+999 555 1234"];
    const allowed = ["Cara", "Zermatt"];
    const hit = (text: string) => leaks(text, names, numbers, allowed);
    expect(hit("Greet ANNA warmly.")).toBe("anna");
    expect(hit("Like smith's messages.")).toBe("smith");
    for (const text of ["zoé likes it", "Say hi to გიორგი!", "для ИВАН", "call 5551234", "call +999-555-1234", "ends 234"]) expect(hit(text)).not.toBeNull();
    for (const text of ["Annabel and Bennett ski.", "Say Zermatt and Cara.", "Zoés", "12 lessons at 10:00", "Costs 700.", "Keep it short."]) expect(hit(text)).toBeNull();
    expect(leaks("Ed is up", ["Ed Li"], [], [])).toBeNull();
  });

  test("changes.md sits beside the learned file", () => {
    expect(changesPath("/lessons/ai/learned.md")).toBe("/lessons/ai/changes.md");
    expect(changesPath("ai/learned.md")).toBe("ai/changes.md");
  });
});
