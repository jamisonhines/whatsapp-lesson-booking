import { expect, test } from "vitest";
import { addDays, utcToWall, wallToUtc } from "../src/tz";

test("a wall time in a zone becomes a UTC instant with no milliseconds", () => {
  expect(wallToUtc("2027-01-22", "10:00", "Asia/Dubai")).toBe("2027-01-22T06:00:00Z");
});

test("the zone's offset on that day counts, also on the day the clocks change", () => {
  expect(wallToUtc("2027-03-14", "10:00", "America/New_York")).toBe("2027-03-14T14:00:00Z");
  expect(wallToUtc("2027-01-14", "10:00", "America/New_York")).toBe("2027-01-14T15:00:00Z");
});

test("an instant reads back as the zone's date and time, however it is written", () => {
  expect(utcToWall("2027-01-22T06:00:00Z", "Asia/Dubai")).toEqual({ date: "2027-01-22", time: "10:00" });
  expect(utcToWall("2027-01-22T10:00:00+04:00", "Asia/Dubai")).toEqual({ date: "2027-01-22", time: "10:00" });
  expect(utcToWall("2027-01-21T20:00:00Z", "Asia/Dubai")).toEqual({ date: "2027-01-22", time: "00:00" });
});

test("adding days crosses months and years", () => {
  expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
});
