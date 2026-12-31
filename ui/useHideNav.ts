// The navigation folds away while the hand scrolls down and comes back on a scroll up.
// Listens on one box of the page (.main or .side), in the capture phase, to the hand's
// input: wheel and touch movement, a scroll that reaches the top, focus moving into the
// folded block, Escape. A scroll alone (the chat jumping to its newest message, the
// header folding and growing the box) never hides it. src/nav-intent.ts decides.
// The caller puts data-nav={hidden ? "hidden" : "shown"} on the box; CSS folds its .navi parts.
import { useCallback, useEffect, useRef, useState } from "react";
import { NAV_START, NAV_STEP, navStep, type NavInput, type NavState } from "../src/nav-intent";

/** Something being typed in, anywhere in the page, holds the navigation shown. */
const TYPING = 'input, textarea, select, [contenteditable="true"]';
/** A sheet or pop-up holds it, wherever it is drawn (one may be portalled to the body), while it is on screen. */
const DIALOG = '[role="dialog"]';
/** A menu of the page holds it. */
const MENU = '[role="menu"]';
/** In the box's own navigation: a part held open (Notices, the list's search, the Unlink question) or the phone's open steps list.
 * Not every open fold: an open Money card is content, and the list's search does not hold the booking's header. */
const OWN = '[data-keepnav], details.stp[open]';

/** A host may keep a closed dialog mounted: bb at phone width keeps its sidebar and side panel in the page,
 * inert, data-state="closed", drawn off screen. Only one that is not inert, not marked closed, and is drawn
 * inside the window (or, with no layout, says it is modal and is not hidden) counts. */
function openDialog(el: Element): boolean {
  if (el.closest("[inert]") !== null || el.getAttribute("data-state") === "closed") return false;
  const rects = Array.from(el.getClientRects());
  if (rects.length > 0) {
    const win = el.ownerDocument.defaultView;
    if (win === null) return true;
    return rects.some((r) => r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < win.innerWidth && r.top < win.innerHeight);
  }
  return el.getAttribute("aria-modal") === "true" && el.closest("[hidden]") === null;
}

/** The first box from `from` up to `box` (inclusive) that scrolls up and down, or null. */
function scrollBox(from: EventTarget | null, box: HTMLElement): HTMLElement | null {
  for (let el = from instanceof Element ? from : null; el !== null; el = el.parentElement) {
    if (el instanceof HTMLElement && /^(auto|scroll)$/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1) return el;
    if (el === box) break;
  }
  return null;
}

export function useHideNav(resetKey: string): { ref: (el: HTMLElement | null) => void; hidden: boolean } {
  // A callback ref: .main is drawn anew for each booking, and the listeners follow it.
  const [box, setBox] = useState<HTMLElement | null>(null);
  const ref = useCallback((el: HTMLElement | null) => setBox(el), []);
  const nav = useRef<NavState>(NAV_START);
  const key = useRef(resetKey);
  // The key the navigation was hidden for: a new key (another booking, tab or board) is shown at once.
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  useEffect(() => {
    key.current = resetKey;
    nav.current = NAV_START;
    setHiddenFor(null);
  }, [resetKey]);

  useEffect(() => {
    if (box === null) return;
    const page = () => box.closest(".lessons") ?? box.ownerDocument;
    const keep = () => {
      const doc = box.ownerDocument;
      const active = doc.activeElement;
      if (active !== null && page().contains(active) && active.matches(TYPING)) return true;
      return Array.from(doc.querySelectorAll(DIALOG)).some(openDialog) || page().querySelector(MENU) !== null || box.querySelector(OWN) !== null;
    };
    /** The block's height now: hiding it grows the box by that much. */
    const navHeight = () => Array.from(box.querySelectorAll<HTMLElement>(".navi")).reduce((sum, el) => sum + el.offsetHeight, 0);
    /** A hide must leave the box room to scroll: never clamp it to its top (that would show it again). */
    const canScroll = (target: EventTarget | null) => {
      const el = scrollBox(target, box);
      return el !== null && el.scrollHeight - el.clientHeight > navHeight() + NAV_STEP;
    };
    const step = (input: NavInput) => {
      const was = nav.current.hidden;
      nav.current = navStep(nav.current, input);
      if (nav.current.hidden !== was) setHiddenFor(nav.current.hidden ? key.current : null);
    };
    const move = (dy: number, target: EventTarget | null) => {
      if (dy === 0) return;
      // Only a hide needs the sizes: an upward move may always show, and a folded block has nothing more to fold.
      step({ kind: "move", dy, at: Date.now(), canScroll: dy > 0 && !nav.current.hidden && canScroll(target), keep: keep() });
    };

    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; // sideways: the tab strip, the chips
      move(e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * box.clientHeight : e.deltaY, e.target);
    };
    let last: { x: number; y: number } | null = null;
    const point = (e: TouchEvent) => {
      const t = e.touches[0];
      return t === undefined ? null : { x: t.clientX, y: t.clientY };
    };
    const onTouchStart = (e: TouchEvent) => {
      last = point(e);
    };
    const onTouchMove = (e: TouchEvent) => {
      const now = point(e);
      if (now === null) return;
      // The finger going up scrolls the content down. More sideways than that: the tab strip, the chips.
      if (last !== null && Math.abs(last.x - now.x) <= Math.abs(last.y - now.y)) move(last.y - now.y, e.target);
      last = now;
    };
    const onScroll = (e: Event) => {
      const el = e.target;
      // Only a box that scrolls up and down: a sideways strip always reads 0.
      if (el instanceof Element && el.scrollTop <= 0 && el.scrollHeight > el.clientHeight + 1) step({ kind: "top", at: Date.now() });
    };
    const onFocusIn = (e: FocusEvent) => {
      if (nav.current.hidden && e.target instanceof Element && e.target.closest(".navi") !== null) step({ kind: "reveal", at: Date.now() });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") step({ kind: "reveal", at: Date.now() });
    };
    const opts = { capture: true, passive: true } as const;
    box.addEventListener("wheel", onWheel, opts);
    box.addEventListener("touchstart", onTouchStart, opts);
    box.addEventListener("touchmove", onTouchMove, opts);
    box.addEventListener("scroll", onScroll, opts);
    box.addEventListener("focusin", onFocusIn, opts);
    box.addEventListener("keydown", onKeyDown, opts);
    return () => {
      box.removeEventListener("wheel", onWheel, opts);
      box.removeEventListener("touchstart", onTouchStart, opts);
      box.removeEventListener("touchmove", onTouchMove, opts);
      box.removeEventListener("scroll", onScroll, opts);
      box.removeEventListener("focusin", onFocusIn, opts);
      box.removeEventListener("keydown", onKeyDown, opts);
    };
  }, [box]);

  return { ref, hidden: hiddenFor === resetKey };
}
