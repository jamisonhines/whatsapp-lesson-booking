import { describe, expect, test } from "vitest";
import { LESSON_DOT, LESSON_STATUS_LABEL, groupByStatus, initials, peopleLessons, shortDate, timeRange, whatsappDigits } from "../src/view";
import { money, startsText } from "../src/format";
import { pb } from "./helpers/rules";

describe("view helpers", () => {
  test("peopleLessons reads in plain words", () => {
    expect(peopleLessons({ people: 2, lessons: 3 })).toBe("2 people, 3 lessons");
    expect(peopleLessons({ people: 1, lessons: 1 })).toBe("1 person, 1 lesson");
  });

  test("whatsappDigits keeps digits only and gives null for none", () => {
    expect(whatsappDigits("+44 (7700) 900-123")).toBe("447700900123");
    expect(whatsappDigits("call me")).toBeNull();
    expect(whatsappDigits(null)).toBeNull();
  });

  test("whatsappDigits: + keeps the number, 00 becomes the country code", () => {
    expect(whatsappDigits("+999 555 12 34 56")).toBe("999555123456");
    expect(whatsappDigits("00999 555 12 34 56")).toBe("999555123456");
    expect(whatsappDigits("00")).toBeNull();
    expect(whatsappDigits("000999555123456")).toBeNull();
  });

  test("whatsappDigits: no + and no 00 needs 11 to 15 digits, else no link", () => {
    expect(whatsappDigits("999555123456")).toBe("999555123456");
    expect(whatsappDigits("4915550100")).toBeNull();
    expect(whatsappDigits("1234567890123456")).toBeNull();
  });

  test("whatsappDigits: a number starting with 0 (not 00) or +0 has no country code (N3)", () => {
    expect(whatsappDigits("0555 12 34 56 78")).toBeNull();
    expect(whatsappDigits("+0555123456")).toBeNull();
    expect(whatsappDigits("+999 0555 12 34 56")).toBe("9990555123456");
  });

  test("groupByStatus keeps STATUSES order (derived from lessons) and drops empty groups", () => {
    const mk = (id: string, status: string) =>
      pb(id, `---\nformat: 2\nclient: "${id}"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"${id}","whatsapp":null,"level":null}]\nslots: [{"id":"l1","date":"2027-01-05","start":"10:00","status":"${status}","sport":"ski","guests":["g1"]}]\n---\n`);
    const groups = groupByStatus([mk("a", "paid"), mk("b", "requested"), mk("c", "paid")]);
    expect(groups.map((g) => [g.status, g.rows.map((r) => r.id)])).toEqual([
      ["new", ["b"]],
      ["paid", ["a", "c"]],
    ]);
  });

  test("shortDate reads like Jan 5 with no weekday; timeRange is the start plus the lesson's minutes", () => {
    expect(shortDate("2027-01-05")).toBe("Jan 5");
    expect(shortDate("2026-01-23")).toBe("Jan 23");
    expect(shortDate("soon")).toBe("soon");
    expect(timeRange("10:00", 120)).toBe("10:00 to 12:00");
    expect(timeRange("21:30", 120)).toBe("21:30 to 23:30");
    expect(timeRange("12:30", 120)).toBe("12:30 to 14:30");
    expect(timeRange("10:00", 15)).toBe("10:00 to 10:15");
    expect(timeRange("10:45", 90)).toBe("10:45 to 12:15");
    expect(timeRange("23:00", 120)).toBe("23:00 to 01:00");
    expect(timeRange("late", 120)).toBe("late");
    // The lesson card shows it with a dash.
    expect(timeRange("10:00", 120, " \u2013 ")).toBe("10:00 \u2013 12:00");
  });

  test("startsText lists the start times in plain words", () => {
    expect(startsText(["10:00", "12:30", "14:30"])).toBe("10:00, 12:30 or 14:30");
    expect(startsText(["09:00", "13:00"])).toBe("09:00 or 13:00");
    expect(startsText(["10:00"])).toBe("10:00");
  });

  test("initials: two letters from a name, # for a number", () => {
    expect(initials("Anna Smith")).toBe("AS");
    expect(initials("Sam")).toBe("S");
    expect(initials("Maria José Lopez")).toBe("MJ");
    expect(initials("+999 555")).toBe("#");
    expect(initials("თაკო")).toBe("თ");
  });

  test("every lesson status has a label and a dot color", () => {
    expect(Object.values(LESSON_STATUS_LABEL)).toEqual(["Requested", "Offered", "Booked", "Done", "Paid", "Cancelled"]);
    expect(Object.keys(LESSON_DOT)).toEqual(["requested", "offered", "booked", "done", "paid", "cancelled"]);
  });
});

describe("money: an amount in the settings.md currency", () => {
  test("USD, EUR and GBP take their symbol in front", () => {
    expect(money(110, "USD")).toBe("$110");
    expect(money(110, "EUR")).toBe("\u20ac110");
    expect(money(110, "GBP")).toBe("\u00a3110");
  });
  test("any other code goes after the amount", () => {
    expect(money(330, "GEL")).toBe("330 GEL");
  });
  test("whole amounts have no decimals, others two, in every currency", () => {
    expect(money(110.5, "USD")).toBe("$110.50");
    expect(money(7.25, "EUR")).toBe("\u20ac7.25");
    expect(money(330.5, "GEL")).toBe("330.50 GEL");
    expect(money(0, "USD")).toBe("$0");
  });
});
