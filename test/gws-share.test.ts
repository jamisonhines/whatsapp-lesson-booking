// The sharing calls against a fake `gws`: a small program in a temp folder that
// notes every call and prints the next canned answer. The real gws never runs.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { gwsShare, NEEDS_OK, NeedsPermission, type ShareConnector } from "../src/gws-share";
import { fakeShare } from "./fake-share";

const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
fs.appendFileSync(path.join(__dirname, "calls.ndjson"), JSON.stringify({ argv: process.argv.slice(2), env: process.env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR }) + "\\n");
const file = path.join(__dirname, "answers.json");
const answers = JSON.parse(fs.readFileSync(file, "utf8"));
const a = answers.shift();
fs.writeFileSync(file, JSON.stringify(answers));
if (a === undefined) { process.stderr.write("no canned answer left"); process.exit(2); }
if (typeof a.fail === "string") {
  if (a.out !== undefined) process.stdout.write(JSON.stringify(a.out));
  process.stderr.write(a.fail);
  process.exit(1);
}
process.stdout.write(typeof a.raw === "string" ? a.raw : JSON.stringify(a));
`;

const NAME = "Nino: open or taken";
const MADE_BY = "Made by Lessons: open or taken times.";
const span = { startUtc: "2027-01-11T06:00:00Z", endUtc: "2027-01-11T10:00:00Z" };

let dir: string;
let google: ShareConnector;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fake-gws-share-"));
  const gwsPath = join(dir, "gws");
  writeFileSync(gwsPath, FAKE);
  chmodSync(gwsPath, 0o755);
  google = gwsShare("/tmp/acct", gwsPath);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const answer = (...a: unknown[]) => writeFileSync(join(dir, "answers.json"), JSON.stringify(a));
type Call = { argv: string[]; env: string };
const calls = (): Call[] => (existsSync(join(dir, "calls.ndjson")) ? readFileSync(join(dir, "calls.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Call) : []);
const params = (n = 0) => {
  const { argv } = calls()[n]!;
  return JSON.parse(argv[argv.indexOf("--params") + 1]!) as Record<string, unknown>;
};
/** The one call made, whole: nothing in it may go unlooked at. */
const only = () => {
  expect(calls()).toHaveLength(1);
  const { argv } = calls()[0]!;
  const at = (flag: string) => (argv.includes(flag) ? (JSON.parse(argv[argv.indexOf(flag) + 1]!) as unknown) : undefined);
  const sent = { verb: argv.slice(0, 3).join(" "), params: at("--params"), json: at("--json") };
  expect(argv).toHaveLength(3 + (sent.params === undefined ? 0 : 2) + (sent.json === undefined ? 0 : 2));
  return sent;
};
/** Google's error as gws prints it: JSON on stdout, words on stderr. */
const fails = (code: number, reason: string, message = "x") => ({ fail: `error[api]: ${message}`, out: { error: { code, reason, message } } });
const OFFLINE = { fail: "error: getaddrinfo ENOTFOUND www.googleapis.com" };
const NO_SCOPE = fails(403, "insufficientPermissions", "Request had insufficient authentication scopes.");

describe("the calendar", () => {
  const list = (items: unknown[], nextPageToken?: string) => ({ kind: "calendar#calendarList", items, ...(nextPageToken ? { nextPageToken } : {}) });
  const own = { id: "ours@group", summary: NAME, description: MADE_BY, accessRole: "owner" };

  test("find: only one he owns with the app's words, whatever its name, hidden ones and later pages too", async () => {
    answer(
      list([{ ...own, id: "a", accessRole: "writer" }, { ...own, id: "b", description: "My own" }, { ...own, id: "c", description: undefined }], "p2"),
      list([{ ...own, summary: "Renamed" }]),
    );
    expect(await google.find()).toEqual({ id: "ours@group", name: "Renamed" });
    expect(calls().map((c) => c.argv.slice(0, 3).join(" "))).toEqual(Array(2).fill("calendar calendarList list"));
    expect(params()).toEqual({ maxResults: 250, showHidden: true, fields: "kind,nextPageToken,items(id,summary,summaryOverride,accessRole,primary,description)" });
    expect(params(1).pageToken).toBe("p2");
    expect(calls()[0]!.env).toBe("/tmp/acct");
  });

  test("find: none is null, and every look reads afresh", async () => {
    answer(list([]), list([own]));
    expect(await google.find()).toBeNull();
    expect(await google.find()).toEqual({ id: "ours@group", name: NAME });
  });

  test("find: two of them is an error, not a pick", async () => {
    answer(list([own], "p2"), list([{ ...own, id: "second@group", summary: "Other" }]));
    await expect(google.find()).rejects.toThrow('Google has two "open or taken" calendars from Lessons. Ask Claude to look.');
  });

  test("find: a list that can't be read is an error, not none", async () => {
    answer({});
    await expect(google.find()).rejects.toThrow("did not give a list of calendars");
  });

  test("theirs: made by Lessons and not his to write to, by the app's words or the name, with the owner when Google says it", async () => {
    const other = { ...own, id: "n@group", summary: "Nino: open or taken", accessRole: "freeBusyReader" };
    answer(
      list([own, { ...other, accessRole: "writer" }, { ...other, dataOwner: "Nino@Example.com" }, { ...other, id: "o@group", summary: undefined }], "p2"),
      list([{ ...other, id: "b@group", description: undefined, summary: "Ben: Open or taken " }, { ...other, id: "c@group", description: undefined, summary: "Ski Club" }]),
    );
    expect(await google.theirs()).toEqual([
      { id: "n@group", name: "Nino: open or taken", owner: "nino@example.com" },
      { id: "o@group", name: "o@group", owner: null },
      { id: "b@group", name: "Ben: Open or taken", owner: null },
    ]);
    expect(params().fields).toBe("kind,nextPageToken,items(id,summary,summaryOverride,accessRole,primary,description,dataOwner)");
  });

  test("make sends the name, the app's words and the zone, nothing else", async () => {
    answer({ id: "new@group" });
    expect(await google.make(NAME, "Asia/Dubai")).toEqual({ id: "new@group" });
    expect(only()).toEqual({ verb: "calendar calendars insert", params: undefined, json: { summary: NAME, description: MADE_BY, timeZone: "Asia/Dubai" } });
  });

  test("owned: every one he owns, with whose words it has", async () => {
    answer(
      list([{ ...own, summary: " Mountain " }, { id: "me@example.com", summary: "Me", accessRole: "owner", primary: true }, { ...own, id: "w@group", accessRole: "writer" }], "p2"),
      list([{ id: "n@group", accessRole: "owner", description: "For the family" }, { id: "s@group", summary: "S", accessRole: "owner", description: " " }]),
    );
    expect(await google.owned()).toEqual([
      { id: "ours@group", name: "Mountain", primary: false, words: "ours" },
      { id: "me@example.com", name: "Me", primary: true, words: "none" },
      { id: "n@group", name: "n@group", primary: false, words: "own" },
      { id: "s@group", name: "S", primary: false, words: "none" },
    ]);
  });

  test("mark puts the app's words on, or takes them off, and touches nothing else", async () => {
    answer({ id: "c@group" });
    await google.mark("c@group", true);
    expect(only()).toEqual({ verb: "calendar calendars patch", params: { calendarId: "c@group" }, json: { description: MADE_BY } });
    rmSync(join(dir, "calls.ndjson"));
    answer({ id: "c@group" });
    await google.mark("c@group", false);
    expect(only()).toEqual({ verb: "calendar calendars patch", params: { calendarId: "c@group" }, json: { description: "" } });
    answer(NO_SCOPE);
    await expect(google.mark("c@group", true)).rejects.toThrow(NEEDS_OK);
  });

  test("make: no id back is an error", async () => {
    answer({});
    await expect(google.make(NAME, "Asia/Dubai")).rejects.toThrow("did not say the calendar was made");
  });
});

describe("the Open and Taken blocks", () => {
  const page = (items: unknown[], nextPageToken?: string) => ({ kind: "calendar#events", items, ...(nextPageToken ? { nextPageToken } : {}) });
  const block = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    status: "confirmed",
    summary: "Taken",
    start: { dateTime: "2027-01-11T10:00:00+04:00" },
    end: { dateTime: "2027-01-11T14:00:00+04:00" },
    extendedProperties: { private: { lessons_app: "1", lessons_share: "1" } },
    ...over,
  });

  test("hasOthers: anything but the app's blocks as made, of any age, and it stops at the first page with one", async () => {
    const open = block("o", { summary: "Open", transparency: "transparent", extendedProperties: { private: { lessons_app: "1", lessons_share: "1", lessons_open: "1" } } });
    const gone = { id: "g", status: "cancelled" };
    answer(page([block("a"), open, gone], "p2"), page([block("b")]));
    expect(await google.hasOthers("c@group")).toBe(false);
    expect(params()).toEqual({ calendarId: "c@group", maxResults: 250, fields: "kind,nextPageToken,items(id,status,summary,description,location,start,end,transparency,attendees,attachments,hangoutLink,extendedProperties)" });
    expect(params(1).pageToken).toBe("p2");
    for (const other of [block("x", { extendedProperties: undefined }), block("x", { summary: "Ann" }), block("x", { location: "Zermatt" }), { ...open, summary: "Free" }, { id: "day", summary: "Trip", start: { date: "2020-01-01" }, end: { date: "2020-01-02" } }]) {
      answer(page([block("a"), other], "p2"));
      expect(await google.hasOthers("c@group")).toBe(true);
    }
    answer({ kind: "calendar#acl" });
    await expect(google.hasOthers("c@group")).rejects.toThrow("did not give a list");
  });

  test("events: every page, only marked ones, in UTC", async () => {
    answer(
      page([block("a"), block("theirs", { extendedProperties: undefined }), block("lesson", { extendedProperties: { private: { lessons_app: "1" } } })], "p2"),
      page([block("b"), block("old", { status: "cancelled" }), { id: "bare" }]),
    );
    expect(await google.events("cal@x", "2027-01-01T00:00:00Z", "2028-01-01T00:00:00Z")).toEqual([{ id: "a", kind: "taken", ...span }, { id: "b", kind: "taken", ...span }]);
    expect(params()).toEqual({
      calendarId: "cal@x",
      privateExtendedProperty: "lessons_share=1",
      timeMin: "2027-01-01T00:00:00Z",
      timeMax: "2028-01-01T00:00:00Z",
      singleEvents: true,
      maxResults: 250,
      fields: "kind,nextPageToken,items(id,status,summary,description,location,start,end,transparency,attendees,attachments,hangoutLink,extendedProperties)",
    });
    expect(params(1)).toEqual({ ...params(), pageToken: "p2" });
  });

  const open = { summary: "Open", transparency: "transparent", extendedProperties: { private: { lessons_app: "1", lessons_share: "1", lessons_open: "1" } } };
  test("events: an Open block is given as one", async () => {
    answer(page([block("a", open), block("b")]));
    expect(await google.events("cal@x", "a", "b")).toEqual([{ id: "a", kind: "open", ...span }, { id: "b", kind: "taken", ...span }]);
  });

  test.each<[string, string, Record<string, unknown>]>([
    ["Taken set to free", "stray", { transparency: "transparent" }],
    ["Open set to busy", "stray", { ...open, transparency: undefined }],
    ["Open with a place", "stray", { ...open, location: "Lift 1" }],
    ["another title", "wrong", { summary: "Ben" }],
    ["Taken renamed Open", "wrong", { summary: "Open" }],
    ["no title", "wrong", { summary: undefined }],
    ["a description", "wrong", { description: "with Ben" }],
    ["a guest", "wrong", { attendees: [{ email: "ben@example.com" }] }],
    ["a file", "wrong", { attachments: [{ title: "Ben.pdf" }] }],
    ["a video call", "wrong", { hangoutLink: "https://meet.example.com/x" }],
  ])("events: changed by hand (%s) is neither Open nor Taken but %s", async (_, kind, over) => {
    answer(page([block("x", over)]));
    expect(await google.events("cal@x", "a", "b")).toEqual([{ id: "x", kind, ...span }]);
  });

  test("events: a marked block with no id or no time fails the read; a cancelled one doesn't", async () => {
    const odd = [{ id: undefined }, { start: undefined }, { end: {} }];
    answer(...odd.map((over) => page([block("a"), block("b", over)])), page([block("c", { status: "cancelled", start: undefined })]));
    for (const _ of odd) await expect(google.events("cal@x", "a", "b")).rejects.toThrow("a shared time that can't be read");
    expect(await google.events("cal@x", "a", "b")).toEqual([]);
  });

  test("events: a block made all-day by hand is still given, so it can be taken out", async () => {
    answer(page([block("day", { start: { date: "2027-01-11" }, end: { date: "2027-01-12" } })]));
    expect(await google.events("cal@x", "a", "b")).toEqual([{ id: "day", kind: "taken", startUtc: "2027-01-11T00:00:00Z", endUtc: "2027-01-12T00:00:00Z" }]);
  });

  test("events: an odd answer or pages without end is an error, never a short list", async () => {
    answer({}, ...Array.from({ length: 21 }, () => page([], "more")));
    await expect(google.events("cal@x", "a", "b")).rejects.toThrow("did not give a list");
    await expect(google.events("cal@x", "a", "b")).rejects.toThrow("more than can be read");
    expect(calls()).toHaveLength(21);
  });

  test("create sends Taken, its times, busy, no reminders and the marker, nothing else, and emails nobody", async () => {
    answer({ id: "ev1" });
    await google.create("cal@x", { ...span, kind: "taken" });
    expect(only()).toEqual({
      verb: "calendar events insert",
      params: { calendarId: "cal@x", sendUpdates: "none" },
      json: {
        summary: "Taken",
        start: { dateTime: "2027-01-11T06:00:00Z" },
        end: { dateTime: "2027-01-11T10:00:00Z" },
        transparency: "opaque",
        reminders: { useDefault: false, overrides: [] },
        extendedProperties: { private: { lessons_app: "1", lessons_share: "1" } },
      },
    });
  });

  test("create sends Open marked free, in green, so nobody's Lessons reads it as busy", async () => {
    answer({ id: "ev1" });
    await google.create("cal@x", { ...span, kind: "open" });
    expect(only()).toEqual({
      verb: "calendar events insert",
      params: { calendarId: "cal@x", sendUpdates: "none" },
      json: {
        summary: "Open",
        start: { dateTime: "2027-01-11T06:00:00Z" },
        end: { dateTime: "2027-01-11T10:00:00Z" },
        transparency: "transparent",
        colorId: "2",
        reminders: { useDefault: false, overrides: [] },
        extendedProperties: { private: { lessons_app: "1", lessons_share: "1", lessons_open: "1" } },
      },
    });
  });

  test("create: no id back is an error", async () => {
    answer({});
    await expect(google.create("cal@x", { ...span, kind: "taken" })).rejects.toThrow("did not say the block was made");
  });

  test("remove deletes that event and emails nobody", async () => {
    answer({ raw: "" });
    await google.remove("cal@x", "ev1");
    expect(only()).toEqual({ verb: "calendar events delete", params: { calendarId: "cal@x", eventId: "ev1", sendUpdates: "none" }, json: undefined });
  });
});

describe("who sees it", () => {
  const page = (items: unknown[], nextPageToken?: string) => ({ kind: "calendar#acl", items, ...(nextPageToken ? { nextPageToken } : {}) });
  const nino = { id: "user:nino@example.com", role: "freeBusyReader", scope: { type: "user", value: "nino@example.com" } };

  test("rules: every page and every kind", async () => {
    answer(
      page([nino, { id: "default", role: "reader", scope: { type: "default" } }], "p2"),
      page([{ id: "group:g@example.com", role: "writer", scope: { type: "group", value: "g@example.com" } }, { id: "domain:example.com", role: "reader", scope: { type: "domain", value: "example.com" } }]),
    );
    expect(await google.rules("cal@x")).toEqual([
      { id: "user:nino@example.com", role: "freeBusyReader", scope: "user", who: "nino@example.com" },
      { id: "default", role: "reader", scope: "default", who: null },
      { id: "group:g@example.com", role: "writer", scope: "group", who: "g@example.com" },
      { id: "domain:example.com", role: "reader", scope: "domain", who: "example.com" },
    ]);
    expect(calls().map((c) => c.argv.slice(0, 3).join(" "))).toEqual(Array(2).fill("calendar acl list"));
    expect(params()).toEqual({ calendarId: "cal@x", maxResults: 250 });
    expect(params(1)).toEqual({ ...params(), pageToken: "p2" });
  });

  test("rules: one that gives no access is left out", async () => {
    answer(page([{ id: "default", role: "none", scope: { type: "default" } }]));
    expect(await google.rules("cal@x")).toEqual([]);
  });

  test("rules: one that can't be understood fails the read, so nobody is on it unseen", async () => {
    const odd = [{ ...nino, scope: { type: "robot", value: "r" } }, { ...nino, scope: undefined }, { ...nino, id: undefined }, { ...nino, role: undefined }];
    answer(...odd.map((r) => page([nino, r])), {});
    for (const _ of odd) await expect(google.rules("cal@x")).rejects.toThrow("can't be read");
    await expect(google.rules("cal@x")).rejects.toThrow("did not give a list");
  });

  test("share lets one person read the blocks, no more, and has Google email them", async () => {
    answer(nino);
    expect(await google.share("cal@x", "nino@example.com")).toBe("user:nino@example.com");
    expect(only()).toEqual({
      verb: "calendar acl insert",
      params: { calendarId: "cal@x", sendNotifications: true },
      json: { role: "reader", scope: { type: "user", value: "nino@example.com" } },
    });
  });

  test("share: no id back is an error", async () => {
    answer({});
    await expect(google.share("cal@x", "nino@example.com")).rejects.toThrow("did not say the person was added");
  });

  test("unshare deletes that rule", async () => {
    answer({ raw: "" });
    await google.unshare("cal@x", "user:nino@example.com");
    expect(only()).toEqual({ verb: "calendar acl delete", params: { calendarId: "cal@x", ruleId: "user:nino@example.com" }, json: undefined });
  });
});

describe("busy", () => {
  const free = (calendars: Record<string, unknown>) => ({ kind: "calendar#freeBusy", calendars });

  test("times in UTC, an open calendar, not shared, other errors, and one Google left out", async () => {
    answer(
      free({
        "nino@example.com": { busy: [{ start: "2027-01-11T10:00:00+04:00", end: "2027-01-11T14:00:00+04:00" }] },
        "ben@example.com": { busy: [] },
        "c@example.com": { errors: [{ domain: "global", reason: "notFound" }], busy: [] },
        "d@example.com": { errors: [{ domain: "global", reason: "internalError" }], busy: [] },
        "f@example.com": {},
        "g@example.com": { busy: [{ start: "soon", end: "later" }] },
      }),
    );
    const ids = ["nino", "ben", "c", "d", "e", "f", "g"].map((n) => `${n}@example.com`);
    expect(await google.busy(ids, "2027-01-01T00:00:00Z", "2027-03-01T00:00:00Z")).toEqual({
      "nino@example.com": [span],
      "ben@example.com": [],
      "c@example.com": "not-shared",
      "d@example.com": "error",
      "e@example.com": "error",
      "f@example.com": "error",
      "g@example.com": "error",
    });
    expect(only()).toEqual({ verb: "calendar freebusy query", params: undefined, json: { timeMin: "2027-01-01T00:00:00Z", timeMax: "2027-03-01T00:00:00Z", items: ids.map((id) => ({ id })) } });
  });

  test("asks at most 50 at a time, each once, and nothing for nobody", async () => {
    expect(await google.busy([], "a", "b")).toEqual({});
    expect(calls()).toEqual([]);
    const ids = Array.from({ length: 101 }, (_, i) => `p${i}@example.com`);
    const all = (some: string[]) => free(Object.fromEntries(some.map((id) => [id, { busy: [] }])));
    answer(all(ids.slice(0, 50)), all(ids.slice(50, 100)), all(ids.slice(100)));
    const out = await google.busy([...ids, ids[0]!], "a", "b");
    expect(calls().map((c) => (JSON.parse(c.argv[c.argv.indexOf("--json") + 1]!) as { items: unknown[] }).items.length)).toEqual([50, 50, 1]);
    expect(out).toEqual(Object.fromEntries(ids.map((id) => [id, []])));
  });

  test("an address Google writes in small letters is still found under the one asked for", async () => {
    answer(free({ "nino@example.com": { busy: [] } }));
    expect(await google.busy(["Nino@Example.com"], "a", "b")).toEqual({ "Nino@Example.com": [] });
  });

  test("an answer that is not free/busy, or none, is an error", async () => {
    answer({}, OFFLINE);
    await expect(google.busy(["nino@example.com"], "a", "b")).rejects.toThrow("did not give");
    await expect(google.busy(["nino@example.com"], "a", "b")).rejects.toThrow("Google Calendar (gws) failed");
  });
});

describe("how it fails", () => {
  const every: [string, () => Promise<unknown>][] = [
    ["find", () => google.find()],
    ["make", () => google.make(NAME, "Asia/Dubai")],
    ["events", () => google.events("cal@x", "a", "b")],
    ["create", () => google.create("cal@x", { ...span, kind: "taken" })],
    ["remove", () => google.remove("cal@x", "ev1")],
    ["rules", () => google.rules("cal@x")],
    ["share", () => google.share("cal@x", "nino@example.com")],
    ["unshare", () => google.unshare("cal@x", "user:nino@example.com")],
    ["theirs", () => google.theirs()],
    ["busy", () => google.busy(["nino@example.com"], "a", "b")],
  ];

  test.each(every)("%s: a missing permission has its own error and words", async (_, act) => {
    answer(NO_SCOPE);
    const e = await act().catch((cause: unknown) => cause);
    expect(e).toBeInstanceOf(NeedsPermission);
    expect((e as Error).message).toBe("Google needs your OK once before Lessons can share. Ask Claude to set up sharing.");
    expect(NEEDS_OK).toBe((e as Error).message);
  });

  test.each(every)("%s: no network, a refusal or a sign-in that isn't found is an error, never gone, and Google's words are not repeated", async (_, act) => {
    answer(OFFLINE, fails(403, "forbidden", "private words about nino@example.com"), fails(401, "authError", "Credentials not found"), { fail: "gws: config not found" });
    await expect(act()).rejects.toThrow(/^Google Calendar \(gws\) failed\.$/);
    await expect(act()).rejects.toThrow(/^Google Calendar \(gws\) failed: Google answered 403\.$/);
    await expect(act()).rejects.toThrow("Google answered 401");
    await expect(act()).rejects.toThrow(/^Google Calendar \(gws\) failed\.$/);
  });

  test.each([404, 410])("%i: reads say gone, taking away counts as done, anything new is an error", async (code) => {
    const gone = fails(code, code === 404 ? "notFound" : "deleted");
    answer(...Array(6).fill(gone));
    expect(await google.events("cal@x", "a", "b")).toBe("gone");
    expect(await google.rules("cal@x")).toBe("gone");
    await expect(google.remove("cal@x", "ev1")).resolves.toBeUndefined();
    await expect(google.unshare("cal@x", "r1")).resolves.toBeUndefined();
    await expect(google.create("cal@x", { ...span, kind: "taken" })).rejects.toThrow(`Google answered ${code}`);
    await expect(google.share("cal@x", "nino@example.com")).rejects.toThrow(`Google answered ${code}`);
  });

  test("an account folder that isn't absolute is refused before gws runs", async () => {
    await expect(gwsShare("acct", join(dir, "gws")).rules("cal@x")).rejects.toThrow("absolute path");
    expect(calls()).toEqual([]);
  });
});

describe("the stand-in for the other sharing tests", () => {
  test("makes, fills, shares and takes back as Google does", async () => {
    const f = fakeShare();
    expect(await f.find()).toBeNull();
    const { id } = await f.make(NAME, "Asia/Dubai");
    expect(await f.find()).toEqual({ id, name: NAME });
    await f.create(id, { ...span, kind: "open" });
    const [e] = (await f.events(id, "2027-01-01T00:00:00Z", "2027-02-01T00:00:00Z")) as { id: string }[];
    expect(e).toEqual({ id: e!.id, kind: "open", ...span });
    expect(await f.events(id, "2027-02-01T00:00:00Z", "2027-03-01T00:00:00Z")).toEqual([]);
    const owner = await f.rules(id);
    const rule = await f.share(id, "nino@example.com");
    expect(await f.share(id, "nino@example.com")).toBe(rule);
    expect(await f.rules(id)).toEqual([...owner, { id: rule, role: "reader", scope: "user", who: "nino@example.com" }]);
    await f.unshare(id, rule);
    await f.unshare(id, rule);
    await f.remove(id, e!.id);
    await f.remove(id, e!.id);
    expect(await f.rules(id)).toEqual(owner);
    expect(await f.events(id, "2027-01-01T00:00:00Z", "2027-02-01T00:00:00Z")).toEqual([]);
    f.calendars_.delete(id);
    expect(await f.rules(id)).toBe("gone");
    expect(await f.events(id, "a", "b")).toBe("gone");
    await expect(f.share(id, "nino@example.com")).rejects.toThrow("404");
  });

  test("fails before or after the change, with the error asked for, and holds a call", async () => {
    const f = fakeShare();
    const { id } = await f.make(NAME, "Asia/Dubai");
    const before = await f.rules(id);
    f.failNext("share", "before", new NeedsPermission());
    await expect(f.share(id, "nino@example.com")).rejects.toThrow(NEEDS_OK);
    expect(await f.rules(id)).toEqual(before);
    f.failNext("share", "after");
    await expect(f.share(id, "nino@example.com")).rejects.toThrow("no answer in a minute");
    expect(await f.rules(id)).toHaveLength(before.length + 1);
    const release = f.hold("create");
    let done = false;
    const made = f.create(id, { ...span, kind: "taken" }).then(() => (done = true));
    await f.rules(id);
    expect(done).toBe(false);
    release();
    await made;
    expect(done).toBe(true);
  });

  test("busy gives what was put in, and not shared for anyone else", async () => {
    const f = fakeShare();
    f.busy_.set("nino@example.com", [span]);
    expect(await f.busy(["nino@example.com", "ben@example.com"], "2027-01-01T00:00:00Z", "2027-02-01T00:00:00Z")).toEqual({ "nino@example.com": [span], "ben@example.com": "not-shared" });
  });
});
