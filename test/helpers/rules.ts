// Two complete sets of rules for tests: the table today's tests expect, and a second one in another currency.
// Also the same TEST_RULES as settings.md text, and a booking reader that uses them.
import { parseBooking, type Booking } from "../../src/booking";
import type { Rules } from "../../src/rules";

export const TEST_RULES: Rules = {
  currency: "USD",
  lessonMinutes: 120,
  starts: ["10:00", "12:00", "15:00"],
  tiers: [
    { fromLessons: 1, byPeople: [110, 140, 170, 200] },
    { fromLessons: 3, byPeople: [100, 130, 160, 190] },
  ],
  maxPeople: 4,
};

export const FRIEND_RULES: Rules = {
  currency: "GEL",
  lessonMinutes: 120,
  starts: ["10:00", "12:30", "14:30"],
  tiers: [
    { fromLessons: 1, byPeople: [330, 480, 600, 700] },
    { fromLessons: 2, byPeople: [300, 450, 550, 650] },
  ],
  maxPeople: 4,
};

/** settings.md lines for TEST_RULES, to go inside a frontmatter block. */
export const TEST_RULES_YAML = [
  "currency: USD",
  "lesson_minutes: 120",
  'starts: ["10:00", "12:00", "15:00"]',
  "prices:",
  "  - from_lessons: 1",
  "    by_people: [110, 140, 170, 200]",
  "  - from_lessons: 3",
  "    by_people: [100, 130, 160, 190]",
  "",
].join("\n");

/** A whole settings.md holding TEST_RULES and, before them, any other lines given. */
export const testSettings = (other = ""): string => `---\n${other}${TEST_RULES_YAML}---\n`;

/** A booking file read with TEST_RULES. */
export const pb = (id: string, text: string): Booking => parseBooking(id, text, TEST_RULES);
