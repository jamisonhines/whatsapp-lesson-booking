// The page remembers the last page he was on (ui/lastPage.ts) in localStorage:
// each test starts with nothing remembered, so one test's page never leaks into the next.
import { beforeEach } from "vitest";

beforeEach(() => {
  try {
    globalThis.localStorage?.clear();
  } catch {
    /* a node test has no storage */
  }
});
