// The rules lessons are booked and priced by, read from settings.md: currency,
// lesson length, start times and the price table. Pure: no file access. There
// are no defaults: nobody gets another instructor's prices.
import { frontmatter } from "./booking";

/** The whole lesson's price by number of people, from this many lessons on. */
export type PriceTier = { fromLessons: number; byPeople: number[] };
/** `tiers` are sorted by fromLessons; `starts` by time of day. */
export type Rules = { currency: string; lessonMinutes: number; starts: string[]; tiers: PriceTier[]; maxPeople: number };

const MIN_MINUTES = 5;
const MAX_MINUTES = 600;
const MAX_TIER_PRICE = 100000;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const whole = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** Never throws: `rules` is null whenever `problems` has a line. */
export function parseRules(md: string): { rules: Rules | null; problems: string[] } {
  if (md.trim() === "") return { rules: null, problems: ["settings.md is missing or empty."] };
  let raw: Record<string, unknown>;
  try {
    raw = frontmatter(md);
  } catch (cause) {
    return { rules: null, problems: [`The file can't be read (${(cause as Error).message.split("\n")[0]}). Ask Claude to fix it.`] };
  }
  const problems: string[] = [];

  /** The value `read` makes of a key; a missing or bad one is null with a problem line. */
  const field = <T>(key: string, add: string, read: (v: unknown) => T | string): T | null => {
    const value = raw[key];
    if (value === undefined || value === null) {
      problems.push(`${key} is missing: add ${add} (see template/settings.md).`);
      return null;
    }
    const out = read(value);
    if (typeof out !== "string") return out;
    problems.push(out);
    return null;
  };

  // A string back from `read` is the problem line, so the currency is wrapped.
  const currency = field("currency", "your currency, like USD", (v) =>
    typeof v === "string" && /^[A-Z]{3}$/.test(v) ? { code: v } : "currency must be 3 capital letters, like USD.");
  const lessonMinutes = field("lesson_minutes", "how long a lesson is in minutes, like 120", (v) =>
    whole(v, MIN_MINUTES, MAX_MINUTES) ? v : `lesson_minutes must be a whole number of minutes from ${MIN_MINUTES} to ${MAX_MINUTES}, like 120.`);
  const starts = field("starts", 'your start times, like ["10:00", "14:00"]', (v) => {
    if (!Array.isArray(v) || v.length === 0 || !v.every((x): x is string => typeof x === "string" && TIME.test(x))) {
      return 'starts must be a list of times written like ["10:00", "14:00"].';
    }
    const sorted = [...v].sort();
    for (let i = 1; i < sorted.length; i++) {
      const [before, time] = [sorted[i - 1], sorted[i]];
      if (before === time) return `starts has ${time} twice: write each time once.`;
      if (lessonMinutes !== null && minutes(time) - minutes(before) < lessonMinutes) {
        return `starts ${before} and ${time} overlap: put them at least ${lessonMinutes} minutes apart.`;
      }
    }
    return sorted;
  });
  const tiers = field("prices", "your price table", readTiers);

  if (currency === null || lessonMinutes === null || starts === null || tiers === null) return { rules: null, problems };
  return { rules: { currency: currency.code, lessonMinutes, starts, tiers, maxPeople: tiers[0].byPeople.length }, problems };
}

/** The price table sorted by from_lessons, or the problem line for it. */
function readTiers(value: unknown): PriceTier[] | string {
  const shape = "prices must be a list, each with from_lessons and by_people (see template/settings.md).";
  if (!Array.isArray(value) || value.length === 0) return shape;
  const tiers: PriceTier[] = [];
  for (const row of value as unknown[]) {
    if (typeof row !== "object" || row === null) return shape;
    const { from_lessons: from, by_people: by } = row as Record<string, unknown>;
    if (!whole(from, 1, Number.MAX_SAFE_INTEGER)) return "prices: from_lessons must be a whole number, 1 or more.";
    if (!Array.isArray(by) || by.length === 0 || !by.every((p): p is number => typeof p === "number" && p >= 0 && p <= MAX_TIER_PRICE)) {
      return `prices: by_people must be a list of prices from 0 to ${MAX_TIER_PRICE}, for 1 person, 2 people and so on.`;
    }
    tiers.push({ fromLessons: from, byPeople: [...by] });
  }
  tiers.sort((a, b) => a.fromLessons - b.fromLessons);
  if (tiers[0].fromLessons !== 1) return "prices must have a row with from_lessons: 1.";
  if (tiers.some((t, i) => i > 0 && t.fromLessons === tiers[i - 1].fromLessons)) return "prices has two rows with the same from_lessons: keep one.";
  if (tiers.some((t) => t.byPeople.length !== tiers[0].byPeople.length)) return "prices: every by_people list must be the same length.";
  return tiers;
}
