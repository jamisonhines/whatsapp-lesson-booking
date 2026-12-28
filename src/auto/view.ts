// What the page says about auto drafts on each booking: the lines behind an untouched auto draft, or
// why there is none. Pure: the server hands it the run records, the handled marks and the newest
// message times it has seen.
import type { AutoLine, Booking } from "../booking";
import { draftHash, draftSource } from "../draft-by";
import type { RunRecord } from "./state";
import type { Handled } from "./watch";

const time = (iso: string) => Date.parse(iso);

/**
 * One booking's line, or null. `ready`: the draft is still auto's and the booking's latest run wrote
 * it. `no-reply` / `skipped`: no draft, and the booking's last handled chat ended that way with no
 * newer message seen there since.
 */
function lineFor(b: Booking, latest: RunRecord | undefined, mark: { key: string; handled: Handled } | undefined, runs: Map<string, RunRecord>, seen: Map<string, string>): AutoLine | null {
  if (b.draft !== null) {
    if (draftSource(b) !== "auto" || latest === undefined || latest.draftHash !== draftHash(b.draft)) return null;
    // A run already taken back changed nothing that is still there.
    return { state: "ready", lines: latest.undone === null ? latest.lines : [], leftForYou: latest.leftForYou, reason: null };
  }
  if (mark === undefined) return null;
  const { outcome, at, runId, reason } = mark.handled;
  if (outcome !== "no-reply" && outcome !== "skipped") return null;
  const newest = seen.get(mark.key);
  if (newest !== undefined && time(newest) > time(at)) return null;
  return { state: outcome, lines: [], leftForYou: (runId === null ? undefined : runs.get(runId))?.leftForYou ?? null, reason };
}

/** Sets `auto` on every booking of `rows`. With no `handled` marks, only `ready` lines show. */
export function fillAutoLines(rows: Booking[], runs: RunRecord[], handled: Record<string, Handled>, seen: Map<string, string>): void {
  const byId = new Map<string, RunRecord>();
  const latest = new Map<string, RunRecord>();
  for (const r of runs) {
    byId.set(r.id, r);
    if (Number.isNaN(time(r.at))) continue;
    const was = latest.get(r.bookingId);
    if (was === undefined || time(r.at) > time(was.at)) latest.set(r.bookingId, r);
  }
  const marks = new Map<string, { key: string; handled: Handled }>();
  for (const [key, h] of Object.entries(handled)) {
    const was = marks.get(h.bookingId);
    if (was === undefined || time(h.at) > time(was.handled.at)) marks.set(h.bookingId, { key, handled: h });
  }
  for (const b of rows) b.auto = lineFor(b, latest.get(b.id), marks.get(b.id), byId, seen);
}
