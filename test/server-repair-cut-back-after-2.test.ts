// The server killed just after every write of a repair that is taken back; a new one takes over. The even writes; server-repair-cut-back-after makes the rest.
import { describe, expect, test } from "vitest";
import { w, only } from "./helpers/repair-world";
import { main, tree, outcome, counts, everyCut } from "./helpers/repair-live-world";

describe("cut off by a crash", { timeout: 120_000 }, () => {
  test.each<[string, boolean]>([["taken back", true]])("cut off just after each saved step (even ones), a fix that ends %s does nothing twice", { timeout: 900_000 }, async (_, back) => {
    await everyCut(back, "after", (n) => {
      const [main, ending] = back ? [5, "taken-back"] : [3, "live"];
      expect({ n, ...outcome(), ...counts() }).toEqual({ n, main, ending, changing: [null, null], proofs: 2, real: 0, builds: back ? 2 : 1, air: back ? 2 : 1, pro: back ? 2 : 1 });
      expect(w.reloads.length).toBeLessThanOrEqual(back ? 2 : 1);
    }, "even");
  });
});
