// The two shapes the sharing modules pass around. No imports: the page uses them too.

/** A stretch of time, both ends UTC ISO to the second ("2027-01-11T06:00:00Z"). */
export type Span = { startUtc: string; endUtc: string };
/** What is put in the shared Google calendar: a stretch that is taken, or one lesson start that is open. */
export type Block = Span & { kind: "open" | "taken" };
/**
 * One as the calendar holds it. Changed by hand, so it says something else and has to go: "wrong" still marks
 * its time as busy, "stray" was an Open or closes nothing.
 */
export type SharedEvent = Span & { id: string; kind: Block["kind"] | "wrong" | "stray" };
