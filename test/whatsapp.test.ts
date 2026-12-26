import { describe, expect, test } from "vitest";
import { looksLikeNumber } from "../src/whatsapp";

describe("looksLikeNumber: a box that takes a name or a number", () => {
  test.each(["+999 555 12 34 56", "999555123456", "+1 (555) 010-0101", "00999555123456"])("%j is a number", (t) => {
    expect(looksLikeNumber(t)).toBe(true);
  });
  test.each(["Nino", "Nino 2", "555 12", "", "  ", "+", "Room 101"])("%j is a name", (t) => {
    expect(looksLikeNumber(t)).toBe(false);
  });
});
