// How the Settings tab reads, keeps and saves. A card keeps what he typed, with the hash of the file
// as it was then, until it is saved or cancelled; without changes it shows the file as it is now. The
// server decides (src/settings-rpc.ts): it saves, refuses in plain words, or asks first.
// What he typed and the drafts to check outlive the tab: he opens a booking and comes back. They are
// kept in this page's memory only, and are gone when the page is loaded again.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRealtime } from "@get-bb/plugin-sdk/app";
import type { Rpc } from "../app";
import type { SettingsChange } from "../src/settings-edit";
import type { ShareCalendars } from "../src/share-rpc";
import type { SaveAsk, SaveChoice, SettingsCalendars, SettingsView } from "../src/settings-view";

const words = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
/** The plugin was updated on one side only: the server refuses the shape of what this page sends. */
const unknownThere = (cause: unknown) => (cause as { code?: unknown } | null)?.code === "invalid_input" || words(cause).startsWith("rpc input validation failed");
const RELOAD = "Reload the page, then save again.";
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

type Draft = { id: string; client: string };
/** `from`: the file's value it was typed over; `hash`: that file. */
type Edit = { value: unknown; from: unknown; hash: string };
type EditName = "prices" | "bookings" | "daysOff" | "shared" | "times" | "length" | "week" | "drafts";

const NO_DRAFTS: Draft[] = [];
const edits = new Map<EditName, Edit>();
let drafts = NO_DRAFTS;
const watchers = new Set<() => void>();
const tell = () => watchers.forEach((watcher) => watcher());
function watch(watcher: () => void) {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}
function keep(name: EditName, edit: Edit | null): void {
  if (edit === null) edits.delete(name);
  else edits.set(name, edit);
  tell();
}
/** The bookings whose draft may quote the old prices. */
export function keepDrafts(list: Draft[]): void {
  drafts = list;
  tell();
}
export const useDrafts = (): Draft[] => useSyncExternalStore(watch, () => drafts);
/** As after loading the page again (tests). */
export function forgetSettings(): void {
  edits.clear();
  keepDrafts(NO_DRAFTS);
}

/**
 * A setting as a card shows it: the file's value, or his own until `clear`. One left here earlier
 * comes back when the file still has the value it was typed over, and then counts as typed on the
 * file as it is now; else it is dropped. `ready`: `seen` is really the file's value.
 */
export function useEdit<T>(name: EditName, seen: T, hash: string, ready = true) {
  const held = useSyncExternalStore(watch, () => edits.get(name)) as { value: T; from: T; hash: string } | undefined;
  const [checked, setChecked] = useState(false);
  // His own card is drawn again at once: just after the first paint it does not watch the kept edits yet.
  const [, draw] = useState({});
  const put = (edit: Edit | null) => {
    keep(name, edit);
    draw({});
  };
  const mine = held !== undefined && (checked || (ready && same(held.from, seen))) ? held : null;
  useEffect(() => {
    if (checked || !ready) return;
    if (held !== undefined) keep(name, same(held.from, seen) ? { ...held, hash } : null);
    setChecked(true);
  }, [checked, ready, held, name, seen, hash]);
  return {
    value: mine === null ? seen : mine.value,
    dirty: mine !== null,
    hash: mine === null ? hash : mine.hash,
    set: (value: T) => {
      const { from, hash: on } = mine ?? { from: seen, hash };
      put(same(value, from) ? null : { value, from, hash: on });
    },
    clear: () => put(null),
  };
}

/** One change on its way: `hash` is the file it was made on, `done` forgets the typed values. `name`: what a save of two calls it, with its verb ("The prices were"). One that isn't about settings.md sends itself. */
export type Step = { done: () => void; name?: string } & ({ change: SettingsChange; hash: string } | { send: () => Promise<{ note: string | null }> });
/** The second of two did not go through; `why` may say of itself that nothing was saved, which is not so here. */
const halfSaved = (before: string, step: Step, why: string | null) =>
  `${before} saved. ${step.name} not${why === null ? "." : `: ${why.replace(/ Nothing was saved\.$/, "").replace(": nothing was saved.", ".")}`}`;
/** What stands under a card: a refusal, or what a save had to say. */
type Said = { error: string | null; notes: string[] };
const QUIET: Said = { error: null, notes: [] };

/** What the cards share. */
export type Panel = {
  rpc: Rpc;
  view: SettingsView;
  onOpen: (bookingId: string) => void;
  /** A save of any card runs: one at a time, or the second would carry an old hash. */
  busy: boolean;
  /** False when a save already runs. */
  begin: () => boolean;
  end: () => void;
  /** The hash to send for a change made on `hash`: the page's own saves since then are no hand edit. */
  tip: (hash: string) => string;
  saved: (from: string, view: SettingsView) => void;
  reload: () => Promise<SettingsView | null>;
};

/** One card's saving: its steps in order, the question in between, and what to say after. */
export function useCard(panel: Panel, onRefused?: () => void) {
  const [said, setSaid] = useState(QUIET);
  const [saving, setSaving] = useState(false);
  const [asked, setAsked] = useState<{ steps: Step[]; before: string | null; token: string; ask: SaveAsk } | null>(null);
  // Save was tapped with a bad box: from then on the boxes say what is wrong with them.
  const [tried, setTried] = useState(false);
  // Counts those taps, so each one brings the bad box into sight again; null once he changes something.
  const [refused, setRefused] = useState<number | null>(null);

  async function run(steps: Step[], answer?: { token: string; choice: SaveChoice }, saved: string | null = null): Promise<void> {
    if (steps.length === 0 || !panel.begin()) return;
    setSaving(true);
    if (answer === undefined) setSaid(QUIET);
    let at = 0;
    /** The step of this save that went through already, by name; also one from before the question answered here. */
    let before = saved;
    try {
      for (; at < steps.length; at++) {
        const step = steps[at];
        const { done } = step;
        const say = (note: string | null) => {
          done();
          before = step.name ?? before;
          setTried(false);
          setSaid((was) => ({ error: null, notes: note === null || was.notes.some((n) => n.includes(note)) ? was.notes : [...was.notes, note] }));
        };
        if ("send" in step) {
          say((await step.send()).note);
          continue;
        }
        const { change, hash } = step;
        const sent = panel.tip(hash);
        const out = await panel.rpc.call("settings_save", { hash: sent, change, ...(at === 0 && answer !== undefined ? { answer } : {}) });
        if (out.status === "ask") return setAsked({ steps: steps.slice(at), before, token: out.token, ask: out.ask });
        setAsked(null);
        panel.saved(sent, out.view);
        say(out.note);
        if (change.kind === "prices") keepDrafts(out.drafts);
      }
    } catch (cause) {
      setAsked(null);
      const why = unknownThere(cause) ? RELOAD : words(cause);
      const error = before === null ? why : halfSaved(before, steps[at], why);
      setSaid((was) => ({ ...was, error }));
      onRefused?.();
      // Another file than the one he worked on: his values go, the file's show. Any other refusal keeps them.
      // The hash to compare is taken before the read, which may shorten the chain.
      const step = steps[at];
      if ("send" in step) return;
      const on = panel.tip(step.hash);
      const now = await panel.reload();
      if (now !== null && now.hash !== on) {
        for (const step of steps.slice(at)) step.done();
        setTried(false);
      }
    } finally {
      setSaving(false);
      panel.end();
    }
  }

  return {
    said,
    saving,
    tried,
    refused,
    asked,
    run,
    answer: (choice: SaveChoice) => asked !== null && void run(asked.steps, { token: asked.token, choice }, asked.before),
    leave: () => {
      setAsked(null);
      if (asked?.before != null) setSaid((was) => ({ ...was, notes: [halfSaved(asked.before!, asked.steps[0], null), ...was.notes] }));
    },
    /** Every change he makes: what was said about the last save goes. */
    touch: () => {
      setSaid(QUIET);
      setRefused(null);
    },
    refuse: (error: string) => setSaid({ ...QUIET, error }),
    bad: () => {
      setTried(true);
      setRefused((n) => (n ?? 0) + 1);
    },
    reset: () => {
      setTried(false);
      setRefused(null);
      setSaid(QUIET);
    },
  };
}

/** settings.md and the calendars, read when the tab opens and when they change. `google`: null while they are being read. */
export function useSettings(rpc: Rpc, report: (cause: unknown) => void, onOpen: (bookingId: string) => void) {
  const [view, setView] = useState<SettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  // The newest read or save wins: an answer that was overtaken is not shown.
  const turn = useRef(0);
  /** The page's own saves: the hash one was made on, to the hash it left. */
  const saves = useRef(new Map<string, string>());

  const read = useCallback(async () => {
    const mine = ++turn.current;
    const now = await rpc.call("settings_get");
    if (mine === turn.current) {
      // The file as it is leads nowhere, also when it was put back by hand to its text before a save.
      saves.current.delete(now.hash);
      setView(now);
      setError(null);
    }
    return now;
  }, [rpc]);
  const first = useCallback(() => void read().catch((cause) => setError(words(cause))), [read]);
  useEffect(first, [first]);
  // The cards stay as they are while a read fails, so its reason goes to the page's own line.
  useRealtime("lessons-changed", () => void read().catch(report));

  // Google is asked apart: when the calendars settings.md names are others (the signal above comes with
  // every booking), after a refused calendar save, and when he looks at the page again.
  const calendar = view?.calendar;
  const asks = calendar?.on ? JSON.stringify([calendar.bookings, calendar.daysOff]) : null;
  const [google, setGoogle] = useState<{ asks: string; found: SettingsCalendars } | null>(null);
  const [again, setAgain] = useState(0);
  const askGoogle = useCallback(() => {
    // A list stays in sight while it is read again; an error goes, so "Try again" is seen to do something.
    setGoogle((was) => (was !== null && was.found.calendars === null ? null : was));
    setAgain((n) => n + 1);
  }, []);
  useEffect(() => {
    if (asks === null) return;
    let gone = false;
    const show = (found: SettingsCalendars) => gone || setGoogle({ asks, found });
    rpc.call("settings_calendars").then(show, (cause) => show({ calendars: null, error: words(cause), chosen: { bookings: null, daysOff: [] } }));
    return () => {
      gone = true;
    };
  }, [rpc, asks, again]);
  useEffect(() => {
    const look = () => document.visibilityState === "visible" && askGoogle();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [askGoogle]);

  const panel: Panel | null = view && {
    rpc,
    view,
    onOpen,
    busy,
    begin: () => {
      if (running.current) return false;
      running.current = true;
      setBusy(true);
      return true;
    },
    end: () => {
      running.current = false;
      setBusy(false);
    },
    tip: (hash) => {
      let at = hash;
      while (saves.current.has(at)) at = saves.current.get(at)!;
      return at;
    },
    saved: (from, now) => {
      turn.current++;
      // The newest text leads nowhere, so a change and its undoing never go round in a circle.
      saves.current.delete(now.hash);
      if (from !== now.hash) saves.current.set(from, now.hash);
      setView(now);
    },
    reload: () => read().catch(() => null),
  };
  return { view, error, first, google: google !== null && google.asks === asks ? google.found : null, askGoogle, panel };
}

/** The calendars he can show other instructors, or why they can't be listed; null until the first answer. Google is asked about each one, so only when `key` changes (null: not at all) or on `ask`; the last list stays in sight meanwhile. */
export function useSharedCalendars(rpc: Rpc, key: string | null) {
  const [found, setFound] = useState<ShareCalendars | null>(null);
  const [again, setAgain] = useState(0);
  const ask = useCallback(() => {
    setFound((was) => (was?.calendars === null ? null : was));
    setAgain((n) => n + 1);
  }, []);
  useEffect(() => {
    if (key === null) return;
    let gone = false;
    const show = (out: ShareCalendars) => gone || setFound(out);
    rpc.call("share_calendars").then(show, (cause) => show({ calendars: null, fresh: null, error: words(cause) }));
    return () => {
      gone = true;
    };
  }, [rpc, key, again]);
  return { found, ask };
}
