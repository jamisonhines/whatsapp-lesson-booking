// Sample bookings (test/fixtures/samples), as a lessons folder holds them: each must
// read cleanly, and a sample draft must still match what it was written for.
// The price table lives in settings.md now; these use the USD test table.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { lessonsFingerprint } from "../src/booking";
import { todayIn } from "../src/store";
import { pb } from "./helpers/rules";

const ROOM = join(__dirname, "fixtures", "samples");

describe("the sample bookings", () => {
  test("every sample booking reads cleanly, and a sample draft knows what it was written for", () => {
    const names = readdirSync(ROOM)
      .filter((n) => n.endsWith(".md"))
      .filter((n) => pb(n.slice(0, -3), readFileSync(join(ROOM, n), "utf8")).sample);
    expect(names).toHaveLength(4);
    for (const name of names) {
      const b = pb(name.slice(0, -3), readFileSync(join(ROOM, name), "utf8"));
      expect(b.problems, name).toEqual([]);
      expect(b.legacy, name).toBe(false);
      expect(b.sample, name).toBe(true);
      if (b.draft !== null) {
        expect(b.draft_for, name).toBe(lessonsFingerprint(b, "USD"));
        expect(b.draftWarning, name).toBeNull();
        // The price written into the draft is the current price.
        expect(b.draft, name).toContain(`$${b.money.total}`);
      }
    }
  });

  test("no sample lesson dated after today is marked done", () => {
    const today = todayIn("UTC");
    const samples = readdirSync(ROOM)
      .filter((n) => n.endsWith(".md"))
      .map((n) => pb(n.slice(0, -3), readFileSync(join(ROOM, n), "utf8")))
      .filter((b) => b.sample);
    expect(samples.length).toBeGreaterThan(0);
    for (const b of samples) {
      for (const s of b.slots) {
        if (s.date !== null && s.date > today) expect(s.status, `${b.id} ${s.date}`).not.toBe("done");
      }
    }
  });
});
