import { describe, expect, test } from "vitest";
import { calendarLink } from "../src/callink";
import { pb, TEST_RULES } from "./helpers/rules";

const maya = pb(
  "maya-torres-2027-01",
  `---\nformat: 2\nclient: "Maya Torres"\nwhatsapp: null\nsport: "snowboard"\nguests: [{"id":"g1","name":"Maya Torres","whatsapp":null,"level":null},{"id":"g2","name":"Daniel Kim","whatsapp":null,"level":null}]\nslots: [{"id":"l1","date":"2027-01-14","start":"10:00","status":"booked","sport":"ski","guests":["g1","g2"]},{"id":"l2","date":"2027-01-15","start":"23:00","status":"booked","sport":"snowboard","guests":["g1"],"meeting_point":"Gondola 1, bottom"},{"id":"l3","date":"2027-01-16","start":"10:00","status":"cancelled","sport":"ski","guests":["g1"]},{"id":"l4","date":null,"start":null,"status":"requested","sport":"ski","guests":["g1"]},{"id":"l5","date":"2027-01-17","start":null,"status":"requested","sport":"ski","guests":["g1"]}]\nsample: true\n---\n`,
);

const WHERE = { name: "Alex", place: "Zermatt", timeZone: "Asia/Dubai" };

describe("calendarLink", () => {
  test("the exact Google Calendar link for a lesson on 2027-01-14 10:00", () => {
    expect(calendarLink(maya, "l1", WHERE, TEST_RULES.lessonMinutes)).toBe(
      "https://calendar.google.com/calendar/render?action=TEMPLATE&text=Ski%20lesson%20with%20Alex&dates=20270114T100000/20270114T120000&ctz=Asia/Dubai&location=Zermatt&details=Maya%20Torres%2C%20Daniel%20Kim",
    );
  });
  test("the link lasts the lesson's minutes from settings.md", () => {
    expect(calendarLink(maya, "l1", WHERE, 60)).toContain("dates=20270114T100000/20270114T110000");
    expect(calendarLink(maya, "l1", WHERE, 90)).toContain("dates=20270114T100000/20270114T113000");
  });
  test("snowboard, the meeting point as the place, and a lesson that runs past midnight", () => {
    const link = calendarLink(maya, "l2", WHERE, TEST_RULES.lessonMinutes);
    expect(link).toContain("text=Snowboard%20lesson%20with%20Alex");
    expect(link).toContain("dates=20270115T230000/20270116T010000");
    expect(link).toContain("location=Gondola%201%2C%20bottom");
  });
  test("with no name or place: a plain title, no location, the given time zone", () => {
    const bare = { name: null, place: null, timeZone: "Europe/Berlin" };
    const link = calendarLink(maya, "l1", bare, TEST_RULES.lessonMinutes);
    expect(link).toContain("text=Ski%20lesson&dates=");
    expect(link).not.toContain("location=");
    expect(link).toContain("ctz=Europe/Berlin");
    expect(calendarLink(maya, "l2", bare, TEST_RULES.lessonMinutes)).toContain("location=Gondola%201%2C%20bottom");
  });
  test("a + in the time zone is escaped, the rest of it is left as it is", () => {
    expect(calendarLink(maya, "l1", { ...WHERE, timeZone: "Etc/GMT+4" }, TEST_RULES.lessonMinutes)).toContain("&ctz=Etc/GMT%2B4&");
  });
  test("a cancelled lesson, one with no date or time, or an unknown id is refused in plain words", () => {
    expect(() => calendarLink(maya, "l3", WHERE, TEST_RULES.lessonMinutes)).toThrow("cancelled");
    expect(() => calendarLink(maya, "l4", WHERE, TEST_RULES.lessonMinutes)).toThrow("no date or time");
    expect(() => calendarLink(maya, "l5", WHERE, TEST_RULES.lessonMinutes)).toThrow("no date or time");
    expect(() => calendarLink(maya, "l9", WHERE, TEST_RULES.lessonMinutes)).toThrow("No lesson l9");
  });
});
