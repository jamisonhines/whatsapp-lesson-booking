import { expect, test } from "vitest";
import { waLink } from "../src/wa-link";

test("a number with a country code and text gives a wa.me link with the text encoded", () => {
  expect(waLink("+999 555 12 34 56", "Hi & bye")).toBe("https://wa.me/999555123456?text=Hi%20%26%20bye");
});

test("no text, or only spaces, gives the bare chat link", () => {
  expect(waLink("+999 555 12 34 56")).toBe("https://wa.me/999555123456");
  expect(waLink("+999 555 12 34 56", "  ")).toBe("https://wa.me/999555123456");
});

test("a number with no country code, or none, gives null", () => {
  expect(waLink("555 12 34 56", "hi")).toBeNull();
  expect(waLink(null, "hi")).toBeNull();
});
