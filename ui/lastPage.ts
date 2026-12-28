// The page he was on last, so the Lessons page reopens there: bb opens a nav
// page at its top (""), which is the list and the Overview, every time he
// comes back to it. Kept in this browser only (localStorage), one sub-path.
// "" counts as a page too: when he went back to the list himself, it stays.

export const LAST_PAGE_KEY = "lessons-last-page";
/** A sub-path is short and has no scheme; anything else stored is ignored. */
const MAX = 200;

export function readLastPage(): string | null {
  try {
    const v = globalThis.localStorage?.getItem(LAST_PAGE_KEY) ?? null;
    return v !== null && v.length <= MAX && !v.includes(":") ? v : null;
  } catch {
    return null;
  }
}

export function saveLastPage(subPath: string): void {
  try {
    globalThis.localStorage?.setItem(LAST_PAGE_KEY, subPath);
  } catch {
    /* no storage: the page opens at its top, as before */
  }
}

/** Where to go instead of `subPath`, or null to stay. Only at the top (""), and
 * only when the page itself did not just go there (`ownGo`: the last sub-path the
 * page navigated to, undefined when it has not navigated since it opened): then bb
 * opened it fresh, and the last page he was on (`last`) comes back. */
export function reopenTarget(subPath: string, ownGo: string | undefined, last: string | null): string | null {
  if (subPath !== "" || ownGo === "") return null;
  return last === null || last === "" ? null : last;
}
