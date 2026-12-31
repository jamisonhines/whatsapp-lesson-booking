// The server killed at every write of a repair that ends live; a new one takes over.
import { describe, expect, test } from "vitest";
import { w, only } from "./helpers/repair-world";
import { main, tree, outcome, counts, everyCut } from "./helpers/repair-live-world";

describe("cut off by a crash", { timeout: 120_000 }, () => {
  test.each<[string, boolean]>([["live", false]])("cut off just after each saved step, a fix that ends %s does nothing twice", { timeout: 900_000 }, async (_, back) => {
    await everyCut(back, "after", (n) => {
      const [main, ending] = back ? [5, "taken-back"] : [3, "live"];
      expect({ n, ...outcome(), ...counts() }).toEqual({ n, main, ending, changing: [null, null], proofs: 2, real: 0, builds: back ? 2 : 1, air: back ? 2 : 1, pro: back ? 2 : 1 });
      expect(w.reloads.length).toBeLessThanOrEqual(back ? 2 : 1);
    });
  });

  test.each<[string, boolean]>([["live", false]])("cut off just before each step is saved as done, a fix that ends %s never merges, reverts or reloads twice", { timeout: 900_000 }, async (_, back) => {
    await everyCut(back, "before", (n, lost) => {
      // A build whose end was not saved is made once more, from the same commit; an install or a restore is run once
      // more and proved by its hashes. Nothing else is repeated, a reload never.
      const { builds, air, pro } = counts();
      const once = back ? 2 : 1;
      expect({ n, lost, builds, installs: air + pro }).toEqual({ n, lost, builds: once + (lost === "build" ? 1 : 0), installs: 2 * once + (lost === "install" ? 1 : 0) });
      expect(w.reloads.length).toBeLessThanOrEqual(once);
      expect({ n, ...outcome() }).toEqual({ n, main: back ? 5 : 3, ending: back ? "taken-back" : "live", changing: [null, null], proofs: 2, real: 0 });
      if (back) expect(tree()).toBe(tree(only().base));
      expect(w.ran.filter((r) => r.includes("merge --ff-only")).length).toBeLessThanOrEqual(back ? 2 : 1);
    });
  });
});
