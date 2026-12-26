// The note path must refuse a change that touches any field but the notes and `updated`.
// appendNote is swapped for one that also flips the status, to prove the store notices.
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { TEST_RULES } from "./helpers/rules";

vi.mock("../src/booking", async (original) => {
  const real = await original<typeof import("../src/booking")>();
  return { ...real, appendNote: (source: string, note: string, date: string) => real.appendNote(source, note, date).replace('sport: "ski"', 'sport: "snowboard"') };
});

const { addBookingNote } = await import("../src/store");

test("a note that would also change another field is refused and the file is left alone", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "lessons-")), "bookings");
  cpSync(join(__dirname, "fixtures", "bookings"), dir, { recursive: true });
  const path = join(dir, "anna-smith-2027-01.md");
  const before = readFileSync(path, "utf8");
  expect(before).toContain('sport: "ski"');
  await expect(addBookingNote(dir, "anna-smith-2027-01", "hello", "2026-12-19", new Date(), TEST_RULES)).rejects.toThrow("this change would also alter sport");
  expect(readFileSync(path, "utf8")).toBe(before);
});
