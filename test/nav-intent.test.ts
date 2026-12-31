import { describe, expect, test } from "vitest";
import { NAV_QUIET, NAV_START, NAV_STEP, navStep, type NavInput, type NavState } from "../src/nav-intent";

const move = (dy: number, at: number, over: { canScroll?: boolean; keep?: boolean } = {}): NavInput => ({ kind: "move", dy, at, canScroll: true, keep: false, ...over });
const run = (inputs: NavInput[], from: NavState = NAV_START): NavState => inputs.reduce(navStep, from);
/** Hidden by one move at `at`. */
const hiddenAt = (at: number): NavState => run([move(NAV_STEP, at)]);

describe("navStep", () => {
  test("24 px down hides, 24 px up shows", () => {
    expect(run([move(10, 0), move(10, 10)]).hidden).toBe(false);
    const hidden = run([move(10, 0), move(10, 10), move(10, 20)]);
    expect(hidden.hidden).toBe(true);
    const t = 20 + NAV_QUIET;
    expect(run([move(-10, t), move(-10, t + 10)], hidden).hidden).toBe(true);
    expect(run([move(-10, t), move(-10, t + 10), move(-10, t + 20)], hidden).hidden).toBe(false);
  });

  test("small moves that change direction never add up", () => {
    let state = NAV_START;
    for (const [i, dy] of [10, -10, 10, -10, 10, -10].entries()) {
      state = navStep(state, move(dy, i * 10));
      expect(state.hidden).toBe(false);
    }
  });

  test("input in the 250 ms after a toggle is ignored", () => {
    const hidden = hiddenAt(0);
    const early = navStep(hidden, move(-100, 100));
    expect(early).toEqual(hidden);
    expect(navStep(early, move(-100, 300)).hidden).toBe(false);
  });

  test("a box that cannot scroll never hides", () => {
    expect(run([move(100, 0, { canScroll: false }), move(100, 10, { canScroll: false })])).toEqual(NAV_START);
  });

  test("keep shows it and holds it shown", () => {
    const shown = navStep(hiddenAt(0), move(10, 10, { keep: true }));
    expect(shown).toEqual({ hidden: false, sum: 0, quietUntil: 10 + NAV_QUIET });
    expect(navStep(shown, move(100, 1000, { keep: true })).hidden).toBe(false);
  });

  test("reaching the top shows it", () => {
    expect(navStep(hiddenAt(0), { kind: "top", at: 300 })).toEqual({ hidden: false, sum: 0, quietUntil: 300 + NAV_QUIET });
  });

  test("a top in the 250 ms after a hide is ignored", () => {
    const hidden = hiddenAt(0);
    const early = navStep(hidden, { kind: "top", at: 100 });
    expect(early).toEqual(hidden);
    expect(navStep(early, { kind: "top", at: 300 }).hidden).toBe(false);
  });

  test("an upward move shows it even where the box cannot scroll", () => {
    const still = { canScroll: false };
    expect(run([move(-12, 300, still), move(-12, 310, still)], hiddenAt(0)).hidden).toBe(false);
  });

  test("a move of 0 changes nothing", () => {
    const ten = run([move(10, 0)]);
    const same = navStep(ten, move(0, 10));
    expect(same).toEqual(ten);
    expect(navStep(same, move(14, 20)).hidden).toBe(true);
  });

  test("reveal shows it", () => {
    expect(navStep(hiddenAt(0), { kind: "reveal", at: 10 })).toEqual({ hidden: false, sum: 0, quietUntil: 10 + NAV_QUIET });
  });

  test("scroll events alone never hide", () => {
    let state = NAV_START;
    for (let at = 0; at < 2000; at += 100) {
      state = navStep(state, { kind: "top", at });
      expect(state).toEqual(NAV_START);
    }
  });
});
