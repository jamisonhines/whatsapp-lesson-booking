// The watchdog cut off anywhere: at its time limit, by bb, by a crash. The next runs go on from what is on disk.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { fixed, fresh, MIN, run, t, THREAD } from "./helpers/watchdog-world";

/** What it does that a second time would show: on main, to the plugin, to a thread and to his phone. */
const DOING = /merge --ff-only| revert |bb plugin (build|reload)|bb thread (spawn|archive)|bb push-notifications send/;

/** One plugin that is down, from the first run to the end, with a stop at the `n`th of those commands (0: never):
 * before it, so it was only planned, or after it, so it was done and not written down. */
async function life(n: number, when: "before" | "after", breaks: boolean) {
  fresh();
  if (breaks) t.w.answer("reload.json", t.w.plugin("error"));
  let [seen, merge] = [0, 0];
  const cut = (c: string, stop: () => void) => {
    if (!DOING.test(c)) return;
    seen++;
    if (merge === 0 && c.includes("merge --ff-only")) merge = seen;
    if (seen === n) stop();
  };
  const over = () => t.w.states().some((s) => s.ending?.kind === "taken-back" || s.step === "live");
  for (let i = 0; i < 12 && !over(); i++) {
    await run({ [when]: cut });
    const s = t.w.states().at(-1);
    if (s?.step === "working" && !existsSync(join(s.worktree, "REPAIR_READY.md"))) fixed(s);
    // bb lists the thread it started, whoever still knows of it.
    const spawned = t.w.log().filter((l) => l.startsWith("thread spawn")).at(-1);
    if (spawned !== undefined) t.w.answer("threads.json", JSON.stringify([{ id: THREAD, archivedAt: null, environmentPath: /--environment (\S+)/.exec(spawned)![1] }]));
    t.clock += 30 * MIN;
  }
  await run();
  const last = t.w.states().at(-1)!;
  const count = (re: RegExp) => t.w.log().filter((l) => re.test(l)).length;
  return {
    seen,
    merge,
    end: last.ending?.kind ?? last.step,
    main: t.w.subjects().length,
    reloads: count(/^plugin reload/),
    told: count(/^push-notifications send .*(fixed by itself|taken back)/),
    unclosed: t.w.states().filter((s) => s.threadId !== null && s.closed === undefined).length,
  };
}

async function everyCut(when: "before" | "after", breaks: boolean): Promise<void> {
  const whole = await life(0, when, breaks);
  expect(whole).toMatchObject(breaks ? { end: "taken-back", main: 3, reloads: 2, told: 1, unclosed: 0 } : { end: "live", main: 2, reloads: 1, told: 1, unclosed: 0 });
  expect(whole.seen).toBeGreaterThan(breaks ? 8 : 6);
  // Up to the merge the two lives are the same.
  for (let n = breaks ? whole.merge : 1; n <= whole.seen; n++) {
    const got = await life(n, when, breaks);
    const at = `${when} ${n}`;
    expect({ at, end: got.end, main: got.main, unclosed: got.unclosed }).toEqual({ at, end: whole.end, main: whole.main, unclosed: 0 });
    // One that was done and not written down may be asked for once more, with the plugin down: it cuts nothing off.
    expect(got.reloads, at).toBeLessThanOrEqual(whole.reloads + (when === "after" ? 1 : 0));
    // The same with a push; none is lost.
    expect([1, 2], at).toContain(got.told);
  }
}

describe("a run cut off just before or just after each thing it does: the same end, and main moved once", { timeout: 90_000 }, () => {
  test("a fix that works, before each", () => everyCut("before", false));
  test("a fix that works, after each", () => everyCut("after", false));
  test("a fix that is taken back, before each", () => everyCut("before", true));
  test("a fix that is taken back, after each", () => everyCut("after", true));
});
