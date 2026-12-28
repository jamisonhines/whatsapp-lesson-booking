// settings.md's one_day_per_week rule: its shape and how people read it. The page uses these
// (free.ts), so this file imports nothing: settings.ts needs node:path, which the browser lacks.
// settings.ts parses the rule and re-exports all of this.

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
/** The instructor works only one of these two days in a week; `prefer` is the one to offer first. */
export type OneDayRule = { days: [Weekday, Weekday]; prefer: Weekday | null };

/** The pair as people read it, in the order written: "Mon/Fri". */
export const pairLabel = (rule: OneDayRule): string => rule.days.map((d) => d[0].toUpperCase() + d.slice(1)).join("/");
