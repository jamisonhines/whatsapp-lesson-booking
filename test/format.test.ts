import { expect, test } from "vitest";
import { minutesTo } from "../src/format";

test("a lesson may end at midnight", () => {
  expect(minutesTo("22:00", "00:00")).toBe(120);
  expect(() => minutesTo("22:00", "21:00")).toThrow("A lesson must end after it starts");
});
