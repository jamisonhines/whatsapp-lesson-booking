// When the page's navigation hides and shows, from the hand's scrolling. Pure: no DOM, no timers.
export type NavState = { hidden: boolean; sum: number; quietUntil: number };

export const NAV_START: NavState = { hidden: false, sum: 0, quietUntil: 0 };
/** How far one way the hand has to scroll to hide or show, in px. */
export const NAV_STEP = 24;
/** How long moves are ignored after a hide or show: the slide's length, in ms. */
export const NAV_QUIET = 250;

/**
 * "move": one wheel event or touchmove step, positive dy is down; `keep` when something holds the navigation shown.
 * A move of 0 (sideways wheel, empty trackpad event) changes nothing. A box that cannot scroll never hides,
 * but an upward move over it still counts, so the navigation can always be brought back.
 * "top": a scroll left its box at the top. "reveal": focus moved into the hidden block, or Escape.
 * For NAV_QUIET after a hide or show, moves and "top" are ignored: the header folding grows the box, which can
 * clamp its scroll to the top and would bounce it. "reveal" and `keep` always show.
 * A plain scroll is no input: the header changing the box's size cannot hide it again.
 */
export type NavInput =
  | { kind: "move"; dy: number; at: number; canScroll: boolean; keep: boolean }
  | { kind: "top"; at: number }
  | { kind: "reveal"; at: number };

/** Shown, with nothing added up; the quiet time starts only if it was hidden. */
function shown(state: NavState, at: number): NavState {
  return { hidden: false, sum: 0, quietUntil: state.hidden ? at + NAV_QUIET : state.quietUntil };
}

export function navStep(state: NavState, input: NavInput): NavState {
  if (input.kind === "reveal" || (input.kind === "move" && input.keep)) return shown(state, input.at);
  if (input.at < state.quietUntil) return state;
  if (input.kind === "top") return shown(state, input.at);
  const { dy, at, canScroll } = input;
  if (dy === 0 || (dy > 0 && !canScroll)) return state;
  const sum = Math.sign(dy) === Math.sign(state.sum) ? state.sum + dy : dy;
  const flips = state.hidden ? sum <= -NAV_STEP : sum >= NAV_STEP;
  return flips ? { hidden: !state.hidden, sum: 0, quietUntil: at + NAV_QUIET } : { ...state, sum };
}
