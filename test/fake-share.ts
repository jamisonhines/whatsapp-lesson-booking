// The shared calendar held in memory, standing in for Google in the sharing tests.
import { TwoCalendars, type AclRule, type OwnCalendar, type ShareConnector } from "../src/gws-share";
import type { SharedEvent, Span } from "../src/share-types";
import type { MadeByLessons } from "../src/their-times";

type Op = keyof ShareConnector;
type Call = { op: Op; calendarId?: string; id?: string };
type Held = { name: string; timeZone: string; events: Map<string, SharedEvent>; rules: AclRule[]; words: OwnCalendar["words"]; primary?: true };
export type FakeShare = ShareConnector & {
  /** What "Google" holds, by calendar id. Delete one to have it gone; change its rules as a hand edit would. */
  calendars_: Map<string, Held>;
  calls: Call[];
  /** What busy() answers for an id; anyone not here is not shared. */
  busy_: Map<string, Span[] | "not-shared" | "error">;
  /** What theirs() answers: calendars other people's Lessons made, in his list. */
  theirs_: MadeByLessons[];
  /** How Google writes an address it is given, for one it keeps in another form. */
  writes: (email: string) => string;
  /** True: a calendar made from now on also lists its own id as an owner, as Google may. */
  ownsItself: boolean;
  /** "after": the change is made, then it throws. Without an error of its own: no answer in a minute. */
  failNext(op: Op, how: "before" | "after", error?: Error): void;
  /** The next call of op waits until the returned release() is called. */
  hold(op: Op): () => void;
};

export function fakeShare(): FakeShare {
  const calendars_ = new Map<string, Held>();
  const calls: Call[] = [];
  const busy_: FakeShare["busy_"] = new Map();
  const failures = new Map<Op, { how: "before" | "after"; error: Error }[]>();
  const holds = new Map<Op, Promise<void>[]>();
  let made = 0;

  /** Note the call, wait if held, then do it, failing as asked. */
  async function doing<T>(call: Call, act: () => T): Promise<T> {
    calls.push(call);
    const held = holds.get(call.op)?.shift();
    const failure = failures.get(call.op)?.shift();
    if (held) await held;
    if (failure?.how === "before") throw failure.error;
    const out = act();
    if (failure) throw failure.error;
    return structuredClone(out);
  }

  const must = (id: string): Held => {
    const c = calendars_.get(id);
    if (!c) throw new Error("Google Calendar (gws) failed: Google answered 404.");
    return c;
  };
  const inside = (s: Span, fromUtc: string, toUtc: string) => Date.parse(s.endUtc) > Date.parse(fromUtc) && Date.parse(s.startUtc) < Date.parse(toUtc);

  const fake: FakeShare = {
    calendars_,
    calls,
    busy_,
    theirs_: [],
    writes: (email) => email,
    ownsItself: false,
    failNext(op, how, error = new Error("Google Calendar (gws) failed: no answer in a minute.")) {
      failures.set(op, [...(failures.get(op) ?? []), { how, error }]);
    },
    hold(op) {
      let release!: () => void;
      const wait = new Promise<void>((resolve) => (release = resolve));
      holds.set(op, [...(holds.get(op) ?? []), wait]);
      return release;
    },
    find: () =>
      doing({ op: "find" }, () => {
        const [found, second] = [...calendars_].filter(([, c]) => c.words === "ours");
        if (second) throw new TwoCalendars();
        return found ? { id: found[0], name: found[1].name } : null;
      }),
    make: (name, timeZone) =>
      doing({ op: "make" }, () => {
        const id = `shared${++made}@group.calendar.google.com`;
        // Google puts whoever makes a calendar on its list.
        const owner = (who: string): AclRule => ({ id: `user:${who}`, role: "owner", scope: "user", who });
        calendars_.set(id, { name, timeZone, words: "ours", events: new Map(), rules: [owner("me@example.com"), ...(fake.ownsItself ? [owner(id)] : [])] });
        return { id };
      }),
    owned: () =>
      doing({ op: "owned" }, () =>
        [...calendars_].flatMap(([id, c]) => (c.rules.some((r) => r.role === "owner") ? [{ id, name: c.name, primary: c.primary === true, words: c.words }] : [])),
      ),
    hasOthers: (calendarId) => doing({ op: "hasOthers", calendarId }, () => [...must(calendarId).events.values()].some((e) => e.kind === "wrong" || e.kind === "stray")),
    mark: (calendarId, on) =>
      doing({ op: "mark", calendarId }, () => {
        must(calendarId).words = on ? "ours" : "none";
      }),
    events: (calendarId, fromUtc, toUtc) =>
      doing({ op: "events", calendarId }, () => {
        const c = calendars_.get(calendarId);
        return c ? [...c.events.values()].filter((e) => inside(e, fromUtc, toUtc)) : ("gone" as const);
      }),
    create(calendarId, s) {
      const call: Call = { op: "create", calendarId };
      return doing(call, () => {
        const c = must(calendarId);
        const id = `taken${++made}`;
        call.id = id;
        c.events.set(id, { id, kind: s.kind, startUtc: s.startUtc, endUtc: s.endUtc });
      });
    },
    remove: (calendarId, eventId) =>
      doing({ op: "remove", calendarId, id: eventId }, () => {
        calendars_.get(calendarId)?.events.delete(eventId);
      }),
    rules: (calendarId) => doing({ op: "rules", calendarId }, () => calendars_.get(calendarId)?.rules ?? ("gone" as const)),
    share: (calendarId, email) =>
      doing({ op: "share", calendarId, id: email }, () => {
        const c = must(calendarId);
        const who = fake.writes(email);
        const id = `user:${who}`;
        // One rule for each person: sharing again changes theirs.
        c.rules = [...c.rules.filter((r) => r.id !== id), { id, role: "reader", scope: "user", who }];
        return id;
      }),
    unshare: (calendarId, ruleId) =>
      doing({ op: "unshare", calendarId, id: ruleId }, () => {
        const c = calendars_.get(calendarId);
        if (c) c.rules = c.rules.filter((r) => r.id !== ruleId);
      }),
    theirs: () => doing({ op: "theirs" }, () => fake.theirs_),
    busy: (calendarIds, fromUtc, toUtc) =>
      doing({ op: "busy", id: calendarIds.join(",") }, () =>
        Object.fromEntries(
          calendarIds.map((id) => {
            const theirs = busy_.get(id) ?? "not-shared";
            return [id, typeof theirs === "string" ? theirs : theirs.filter((s) => inside(s, fromUtc, toUtc))];
          }),
        ),
      ),
  };
  return fake;
}
