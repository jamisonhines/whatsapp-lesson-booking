// Hold a day in the Calendar, slide to another, let go: both and all between them. A finger
// holds still for a moment first, so a scroll stays a scroll; a mouse may also just drag.
// Listens on the box of months; each day's button carries data-day.
import { useCallback, useEffect, useRef, useState } from "react";

const HOLD_MS = 300;
/** A finger that moved this far before the hold is scrolling. */
const MOVED_PX = 8;

const dayAt = (el: Element | null): string | null => el?.closest("[data-day]")?.getAttribute("data-day") ?? null;

export function useHoldDays(onDays: ((from: string, to: string, held: string) => void) | null, first: string): { ref: (el: HTMLElement | null) => void; held: (date: string) => boolean } {
  const [box, setBox] = useState<HTMLElement | null>(null);
  const ref = useCallback((el: HTMLElement | null) => setBox(el), []);
  const [range, setRange] = useState<[string, string] | null>(null);
  const done = useRef(onDays);
  useEffect(() => void (done.current = onDays));
  const on = onDays !== null;
  useEffect(() => {
    if (box === null || !on) return;
    const doc = box.ownerDocument;
    let down: { id: number; date: string; x: number; y: number; mouse: boolean } | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** Holding: from the first day to the one under the finger. */
    let to: string | null = null;
    // The click that follows letting go would open the day.
    let swallow = false;
    const show = (date: string) => {
      to = date;
      setRange(down!.date <= date ? [down!.date, date] : [date, down!.date]);
    };
    const hold = () => {
      show(down!.date);
      navigator.vibrate?.(10);
    };
    const stop = () => {
      clearTimeout(timer);
      down = null;
      to = null;
      setRange(null);
    };
    const pointerdown = (e: PointerEvent) => {
      swallow = false;
      // A second finger: not a hold.
      if (down !== null || e.isPrimary === false) return stop();
      const date = dayAt(e.target as Element);
      if (date === null || date < first || e.button !== 0) return;
      down = { id: e.pointerId, date, x: e.clientX, y: e.clientY, mouse: e.pointerType === "mouse" };
      timer = setTimeout(hold, HOLD_MS);
    };
    const pointermove = (e: PointerEvent) => {
      if (down === null || e.pointerId !== down.id) return;
      const over = dayAt(doc.elementFromPoint(e.clientX, e.clientY));
      if (to === null) {
        if (down.mouse) {
          if (over === null || over === down.date) return;
          clearTimeout(timer);
        } else {
          if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > MOVED_PX) stop();
          return;
        }
      }
      if (over !== null && over !== to) show(over < first ? first : over);
    };
    const pointerup = (e: PointerEvent) => {
      if (down === null || e.pointerId !== down.id) return;
      const [date, last] = [down.date, to];
      stop();
      if (last === null) return;
      swallow = true;
      done.current?.(...((date <= last ? [date, last] : [last, date]) as [string, string]), date);
    };
    const touchmove = (e: TouchEvent) => {
      if (to !== null) e.preventDefault();
    };
    const click = (e: MouseEvent) => {
      // No detail: pressed with a key.
      if (!swallow || e.detail === 0) return;
      swallow = false;
      e.preventDefault();
      e.stopPropagation();
    };
    const menu = (e: Event) => {
      if (down !== null) e.preventDefault();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && to !== null) stop();
    };
    box.addEventListener("pointerdown", pointerdown);
    box.addEventListener("touchmove", touchmove, { passive: false });
    box.addEventListener("click", click, true);
    box.addEventListener("contextmenu", menu);
    doc.addEventListener("pointermove", pointermove);
    doc.addEventListener("pointerup", pointerup);
    doc.addEventListener("pointercancel", stop);
    doc.addEventListener("keydown", key);
    return () => {
      stop();
      box.removeEventListener("pointerdown", pointerdown);
      box.removeEventListener("touchmove", touchmove);
      box.removeEventListener("click", click, true);
      box.removeEventListener("contextmenu", menu);
      doc.removeEventListener("pointermove", pointermove);
      doc.removeEventListener("pointerup", pointerup);
      doc.removeEventListener("pointercancel", stop);
      doc.removeEventListener("keydown", key);
    };
  }, [box, on, first]);
  return { ref, held: (date) => range !== null && date >= range[0] && date <= range[1] };
}
