import { describe, expect, test } from "vitest";
import type { AutoStatus } from "../server";
import { calendarDays, farLessons } from "../src/free";
import { autoAlert, placeItems } from "../src/notices";
import { pb, TEST_RULES } from "./helpers/rules";

const booking = (id: string, client: string, slots: unknown[], sample = false) =>
  pb(id, `---\nformat: 2\nclient: "${client}"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":null,"level":null}]\nslots: ${JSON.stringify(slots)}\nsample: ${sample}\n---\n\n## Notes\n`);
const L = (id: string, date: string | null, status = "booked", start: string | null = date === null ? null : "10:00", sport = "ski") => ({ id, date, start, status, sport, guests: ["g1"] });

const TO = "2027-03-31";
/** The list the page hands in: the Calendar's unplaced lessons, then the far-off ones. */
const unplacedOf = (rows: ReturnType<typeof booking>[]) => [...calendarDays(rows, [], "2026-12-23", TO, TEST_RULES).unplaced, ...farLessons(rows, TO)];
const ids = (items: ReturnType<typeof placeItems>) => items.map((i) => (i.kind === "no-date" ? `${i.kind} ${i.booking.id} ${i.lessonId}` : `${i.kind} ${i.item.bookingId} ${i.item.lessonId}`));

describe("placeItems", () => {
  test("an undated lesson is one no-date item; samples and cancelled ones are left out", () => {
    const snowbox = booking("snowbox-co-2026-12", "SNOWBOX.CO", [L("l1", null, "requested", null, "snowboard"), L("l2", null, "cancelled")]);
    const sample = booking("lena-fischer-2027-01", "Lena Fischer", [L("l1", null, "requested")], true);
    const rows = [snowbox, sample];
    expect(placeItems(rows, unplacedOf(rows))).toEqual([{ kind: "no-date", booking: snowbox, lessonId: "l1", sport: "snowboard" }]);
  });

  test("a dated lesson with no time, and a far-off one, are unplaced items", () => {
    const rows = [booking("maya-2027-01", "Maya", [L("l1", "2027-01-02", "booked", null), L("l2", "2028-01-02")])];
    const unplaced = unplacedOf(rows);
    expect(placeItems(rows, unplaced)).toEqual([
      { kind: "unplaced", item: unplaced[0] },
      { kind: "unplaced", item: unplaced[1] },
    ]);
    expect(unplaced[1].far).toBe(true);
  });

  test("a lesson listed twice (no date in Counts and in unplaced) is counted once, and keeps far", () => {
    // tomas l1 is far off and has no time, so the Calendar and farLessons both list it.
    const rows = [booking("tomas-2026-12", "Tomas", [L("l1", "2028-01-22", "booked", null)]), booking("maya-2027-01", "Maya", [L("l1", null)])];
    const unplaced = unplacedOf(rows);
    expect(unplaced).toHaveLength(3);
    const items = placeItems(rows, [...unplaced, { bookingId: "maya-2027-01", client: "Maya", lessonId: "l1", sport: "ski", date: null, far: true }]);
    expect(ids(items)).toEqual(["no-date maya-2027-01 l1", "unplaced tomas-2026-12 l1"]);
    expect(items[1].kind === "unplaced" && items[1].item.far).toBe(true);
  });
});

describe("autoAlert", () => {
  const auto = (over: Partial<AutoStatus> = {}): AutoStatus => ({ present: true, on: true, quietMinutes: 10, files: [], skip: [], problems: [], paused: null, lastLearn: null, study: null, ...over });
  const study = (running: boolean, error: string | null) => ({ running, line: null, error });

  test("null is false", () => expect(autoAlert(null)).toBe(false));
  test("no auto_drafts block is false", () => expect(autoAlert(auto({ present: false, problems: ["x"] }))).toBe(false));
  test("off with no problems is false", () => expect(autoAlert(auto({ on: false }))).toBe(false));
  test("paused is true", () => expect(autoAlert(auto({ paused: "Today's runs are used up" }))).toBe(true));
  test("one problem is true", () => expect(autoAlert(auto({ problems: ["No teaching file"] }))).toBe(true));
  test("a study error is true", () => expect(autoAlert(auto({ study: study(false, "boom") }))).toBe(true));
  test("a study that is only running is false", () => expect(autoAlert(auto({ study: study(true, null) }))).toBe(false));
});
