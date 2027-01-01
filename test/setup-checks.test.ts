// What bb lessons setup says of each part, with everything it asks faked and the lessons folder a real one.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ensureAgentFolder } from "../src/agent-folder";
import type { MacHealth } from "../src/health";
import type { MacCheck } from "../src/pick-mac";
import type { MacState } from "../src/send-contract";
import { claudeSaid, phonesIn, readClaude, setupChecks, type SetupDeps } from "../src/setup-checks";
import { fillSettings } from "../src/setup-page";
import { checkParts, PART_IDS, type Finding, type PartId } from "../src/setup-parts";
import { HEALTH_DEFAULTS } from "../src/settings";
import { TEST_RULES_YAML } from "./helpers/rules";

const AIR = "host_air1";
const PRO = "host_pro1";
const NOW = new Date("2027-01-20T12:00:00Z");
const SENDER: MacState = {
  idleSeconds: 600, locked: false, displayAsleep: false, onPower: true, screenHeld: false, whatsappRunning: true, whatsappVersion: "27.1.19", versionProven: true,
  senderInstalled: true, senderFresh: true, senderBusy: false, axTrusted: true, groups: false, allowGroups: null, create: false, createProven: false, allowJids: null,
} as MacState;
const mac = (state: Partial<MacState> | null, name = "MacBook Air", hostId = AIR): MacCheck => ({ hostId, mac: name, connected: state !== null, state: state === null ? null : { ...SENDER, ...state }, error: null });
const CALENDAR = "calendar:\n  connector: gws\n  account: /private/robin-sign-in\n  lessons_calendar: Lessons\n  days_off_calendars: [No lessons]\n";
const LIST = [{ id: "robin@example.com", name: "robin@example.com", canWrite: true, primary: true as const }, { id: "a@group", name: "Lessons", canWrite: true }, { id: "b@group", name: "No lessons", canWrite: true }];

let root: string;
let set: Awaited<ReturnType<SetupDeps["settings"]>>;
let over: Partial<SetupDeps>;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lessons-checks-"));
  mkdirSync(join(root, "bookings"));
  settings();
  set = { lessonsPath: root, readMacs: `${AIR}=MacBook Air`, dispatchProject: "proj_test", dispatchHost: AIR, clientPush: true };
  over = {};
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
function settings(more = "", body = "\n# My own rules\n\n- Lift pass not included.\n", top = "name: Robin\nplace: High Pass\ntime_zone: Europe/Zurich\n") {
  writeFileSync(join(root, "settings.md"), `---\n${top}${TEST_RULES_YAML}${more}---\n${body}`);
}
const look = (id: PartId): Promise<Finding> =>
  setupChecks({
    settings: async () => set,
    agentWorkspace: async () => join(root, "agent"),
    macZone: "UTC",
    home: "/home/x",
    now: () => NOW,
    bookings: async () => [],
    bookingNumber: async () => "+999 555 000001",
    watching: async () => true,
    hosts: async () => [{ id: AIR, status: "connected" }, { id: PRO, status: "connected" }],
    primaryHostId: async () => AIR,
    projects: async () => [{ id: "proj_test" }],
    openWhatsApp: async () => undefined,
    macChecks: async () => [mac({})],
    sentOne: async () => true,
    connector: () => ({ calendars: async () => LIST }),
    lastSync: () => ({ error: null, failed: 0 }),
    claude: async () => "ready",
    studied: async () => true,
    phoneLink: async () => ({ url: "https://someone.example.com/phone" }),
    phones: async () => 1,
    health: async () => ({ cfg: HEALTH_DEFAULTS, present: false, problems: [], state: { schema: 1, versionReadAt: null, macs: {}, runs: [] } }),
    ...over,
  })[id]();
const state = (s: "done" | "started" | "off", words?: RegExp) => ({ state: s, ...(words === undefined ? {} : { missing: expect.stringMatching(words) }) });

describe("nothing set at all", () => {
  test("every part but the phone's is off, and nothing throws", async () => {
    set = { lessonsPath: " ", readMacs: "", dispatchProject: "", dispatchHost: "", clientPush: true };
    over.phoneLink = async () => ({ url: null, why: "off" });
    for (const id of ["page", "whatsapp", "calendar", "sending", "drafts", "agent", "phone", "instructors", "check"] as const) expect(await look(id), id).toMatchObject(state("off", /./));
    expect(await look("page")).toMatchObject(state("off", /bb lessons setup page/));
    expect(await look("calendar")).toMatchObject(state("off", /sign-in can be done now/));
  });
});

describe("a settings.md that can't be read", () => {
  test("is the page's to fix, and the parts that need it say so", async () => {
    writeFileSync(join(root, "settings.md"), "---\nname: [Robin\n---\n");
    expect(await look("page")).toMatchObject(state("started", /^Fix settings\.md: /));
    for (const id of ["calendar", "drafts", "check"] as const) expect(await look(id), id).toMatchObject(state("started", /Fix settings\.md first/));
    for (const id of ["whatsapp", "sending", "agent"] as const) expect(await look(id), id).toMatchObject({ state: "done" });
  });
});

describe("page", () => {
  test("done when the folder reads and the page follows it", async () => {
    expect(await look("page")).toEqual({ state: "done" });
  });
  test("its own rules still empty is only a note", async () => {
    settings("", "\n# My own rules\n");
    expect(await look("page")).toEqual({ state: "done", note: expect.stringContaining("No rules of their own") });
  });
  const TEMPLATE = readFileSync(join(__dirname, "..", "template", "settings.md"), "utf8");
  const write = (md: string) => writeFileSync(join(root, "settings.md"), md);
  test("an untouched copy of the template is not theirs yet, also with Windows line ends or other prices", async () => {
    for (const md of [TEMPLATE, TEMPLATE.replaceAll("\n", "\r\n"), TEMPLATE.replace("[120, 160, 200, 240]", "[90, 100, 110, 120]")]) {
      write(md);
      expect(await look("page")).toMatchObject(state("started", /still the examples/));
    }
  });
  test("a real Alex, and an Alex in Snowpeak whose page was made from answers, are not taken for the example", async () => {
    write(TEMPLATE.replace("place: Snowpeak", "place: High Pass"));
    expect(await look("page")).toMatchObject({ state: "done" });
    const answers = { folder: root, name: "Alex", place: "Snowpeak", timeZone: "Europe/Zurich", currency: "USD", minutes: 120, starts: ["09:00", "11:00", "14:00"], tiers: [{ fromLessons: 1, byPeople: [120, 160, 200, 240] }, { fromLessons: 3, byPeople: [110, 150, 190, 230] }] };
    write(fillSettings(TEMPLATE, answers));
    expect(await look("page")).toMatchObject({ state: "done" });
  });
  test("the template's example rules are not their rules", async () => {
    write(TEMPLATE.replace("name: Alex", "name: Robin"));
    expect(await look("page")).toEqual({ state: "done", note: expect.stringMatching(/rules under the settings are still the examples/) });
    write(`${TEMPLATE.replace("name: Alex", "name: Robin")}- Helmets are a must.\n`);
    expect(await look("page")).toEqual({ state: "done" });
  });
  test("started, with the one next thing", async () => {
    over.watching = async () => false;
    expect(await look("page")).toMatchObject(state("started", /bb plugin reload lessons/));
    settings("", "", "name: Robin\n");
    expect(await look("page")).toMatchObject(state("started", /no place/));
    settings("confirm_hours: 9999\n");
    expect(await look("page")).toMatchObject(state("started", /^Fix settings\.md: confirm_hours/));
    rmSync(join(root, "settings.md"));
    expect(await look("page")).toMatchObject(state("started", /no settings\.md/));
    rmSync(join(root, "bookings"), { recursive: true });
    expect(await look("page")).toMatchObject(state("started", /no bookings folder/));
    set.lessonsPath = join(root, "gone");
    expect(await look("page")).toMatchObject(state("started", /isn't there/));
  });
});

describe("whatsapp", () => {
  test("done only when the chats really open on the Mac", async () => {
    const asked: string[] = [];
    over.openWhatsApp = async (id) => void asked.push(id);
    expect(await look("whatsapp")).toEqual({ state: "done" });
    expect(asked).toEqual([AIR]);
    over.openWhatsApp = async () => Promise.reject(new Error("WhatsApp's database can't be opened on this Mac."));
    expect(await look("whatsapp")).toMatchObject(state("started", /can't be opened on the MacBook Air.*Full Disk Access/));
    over.openWhatsApp = async () => Promise.reject(new Error("WhatsApp's chat database isn't on this Mac (is WhatsApp linked here?)."));
    expect(await look("whatsapp")).toMatchObject(state("started", /No WhatsApp chats are found on the MacBook Air.*link it with the phone.*Full Disk Access/));
  });
  test("a setting that is no list, an id bb doesn't have, a Mac that is away", async () => {
    set.readMacs = "my mac";
    expect(await look("whatsapp")).toMatchObject(state("started", /can't be read/));
    set.readMacs = "host_x=Studio";
    expect(await look("whatsapp")).toMatchObject(state("started", /no machine with the id set for the Studio/));
    set.readMacs = `${AIR}=MacBook Air,${PRO}=MacBook Pro`;
    over.hosts = async () => [{ id: AIR, status: "connected" }, { id: PRO, status: "disconnected" }];
    expect(await look("whatsapp")).toEqual({ state: "done", note: "Not checked: the MacBook Pro isn't connected to bb." });
    over.hosts = async () => [{ id: AIR, status: "disconnected" }, { id: PRO, status: "disconnected" }];
    expect(await look("whatsapp")).toMatchObject(state("started", /isn't connected to bb/));
  });
});

describe("calendar", () => {
  const google = (calendars: () => Promise<typeof LIST>) => (over.connector = () => ({ calendars }));
  test("off with no block, or one that is off", async () => {
    expect(await look("calendar")).toMatchObject(state("off", /No Google Calendar yet/));
    settings(CALENDAR.replace("gws", "off"));
    expect(await look("calendar")).toMatchObject(state("off", /connector: off/));
  });
  test("done when Google gives the list and the calendars are in it", async () => {
    settings(CALENDAR);
    expect(await look("calendar")).toEqual({ state: "done" });
    settings(CALENDAR.replace("calendar: Lessons", "calendar: lessons ").replace("  days_off_calendars: [No lessons]\n", ""));
    expect(await look("calendar")).toEqual({ state: "done", note: expect.stringMatching(/No calendar for days off/) });
  });
  test.each<[string, RegExp]>([
    ["Google Calendar (gws) failed: Google answered 500.", /^The last calendar sync failed: Google Calendar \(gws\) failed: Google answered 500\. .*bb lessons calendar sync/],
    ["Google Calendar (gws) failed: no answer in a minute.", /^The last calendar sync failed: Google could not be reached/],
    ["needs access: the account in /private/robin-sign-in has no Google Calendar permission.", /^The last calendar sync failed: The Google sign-in has no calendar permission/],
    ['Google Calendar can\'t read or write the calendar "robin@example.com". Check the calendars in settings.md.', /^The last calendar sync failed: .*can't read or write/],
  ])("started when the last sync failed with: %s", async (said, words) => {
    settings(CALENDAR);
    over.lastSync = () => ({ error: said, failed: 0 });
    const [, , part] = await checkParts({ ...Object.fromEntries(PART_IDS.map((id) => [id, async () => ({ state: "done" })])), calendar: () => look("calendar") } as never);
    expect(part).toMatchObject(state("started", words));
    expect(JSON.stringify(part)).not.toMatch(/robin/);
  });
  test.each<[{ error: null; failed: number } | null, RegExp]>([
    [null, /^No calendar sync has finished/],
    [{ error: null, failed: 1 }, /could not write 1 lesson: .*calendar status/],
    [{ error: null, failed: 3 }, /could not write 3 lessons/],
  ])("started until a sync has put every lesson in: %j", async (last, words) => {
    settings(CALENDAR);
    over.lastSync = () => last;
    expect(await look("calendar")).toMatchObject(state("started", words));
  });
  test("a busy or days-off calendar given by its id, and not in the list, is a note: the sync reads it by that id", async () => {
    for (const line of ["  busy_calendars: [primary, sam@example.com]\n", "  days_off_calendars: [sam@example.com]\n"]) {
      settings(CALENDAR.replace("  days_off_calendars: [No lessons]\n", line));
      const found = await look("calendar");
      expect(found).toMatchObject({ state: "done", note: expect.stringMatching(/given by its id under (busy|days_off)_calendars/) });
      expect(JSON.stringify(found)).not.toContain("sam@");
    }
    settings(`${CALENDAR}  busy_calendars: [primary, Family]\n`);
    expect(await look("calendar")).toMatchObject(state("started", /busy_calendars/));
  });
  test.each<[string, RegExp]>([
    ["Google Calendar (gws) failed: the sign-in has run out.", /sign in again/],
    ["Google Calendar (gws) failed: gws is not on this machine.", /install it there/],
    ["needs access: the account in /private/robin-sign-in has no Google Calendar permission.", /tick every box/],
    ["Google Calendar (gws) failed: Google could not be reached.", /internet/],
    ["Google Calendar (gws) failed. /private/robin-sign-in robin@example.com", /gave no list of calendars/],
  ])("started when Google says: %s", async (said, words) => {
    settings(CALENDAR);
    google(async () => Promise.reject(new Error(said)));
    const found = await look("calendar");
    expect(found).toMatchObject(state("started", words));
    expect(JSON.stringify(found)).not.toMatch(/robin/);
  });
  test("started when a calendar isn't there, is there twice, or can't be written in", async () => {
    settings(CALENDAR);
    google(async () => LIST.filter((c) => c.name !== "Lessons"));
    expect(await look("calendar")).toMatchObject(state("started", /lessons_calendar.*isn't in this Google account/));
    google(async () => [...LIST, { id: "c@group", name: "Lessons", canWrite: true }]);
    expect(await look("calendar")).toMatchObject(state("started", /Two calendars/));
    google(async () => LIST.map((c) => ({ ...c, canWrite: false })));
    expect(await look("calendar")).toMatchObject(state("started", /may not write/));
    google(async () => LIST.filter((c) => c.name !== "No lessons"));
    expect(await look("calendar")).toMatchObject(state("started", /days_off_calendars/));
    settings(CALENDAR.replace("  account: /private/robin-sign-in\n", ""));
    expect(await look("calendar")).toMatchObject(state("started", /^Fix settings\.md: calendar account is missing/));
  });
});

describe("sending", () => {
  const macs = (...list: MacCheck[]) => (over.macChecks = async () => list);
  test("done with the sender running, allowed, tested and used once", async () => {
    expect(await look("sending")).toEqual({ state: "done", note: "Groups: off. Making groups: off." });
    macs(mac({ groups: true, create: true, whatsappRunning: false }), mac(null, "MacBook Pro", PRO));
    expect(await look("sending")).toEqual({ state: "done", note: "Groups: on. Making groups: on, but its test run hasn't passed. WhatsApp is closed on the MacBook Air now. Not checked: the MacBook Pro." });
  });
  test("needs WhatsApp, a Mac that answers and the sender on it", async () => {
    set.readMacs = "";
    expect(await look("sending")).toMatchObject(state("off", /WhatsApp comes first/));
    set.readMacs = `${AIR}=MacBook Air`;
    macs(mac(null));
    expect(await look("sending")).toMatchObject(state("started", /didn't answer/));
    macs(mac({ senderInstalled: false }));
    expect(await look("sending")).toMatchObject(state("off", /isn't installed/));
  });
  test.each<[Partial<MacState>, RegExp]>([
    [{ senderFresh: false }, /isn't running/],
    [{ axTrusted: false }, /Accessibility/],
    [{ versionProven: false }, /No test run has passed/],
    [{ allowJids: ["999555000001@s.whatsapp.net"] }, /may send to 1 chat only/],
  ])("started while the Mac says %j", async (s, words) => {
    macs(mac(s));
    const found = await look("sending");
    expect(found).toMatchObject(state("started", words));
    expect(JSON.stringify(found)).not.toContain("999555");
  });
  test("started until one real message went out", async () => {
    over.sentOne = async () => false;
    expect(await look("sending")).toMatchObject(state("started", /number of their own/));
  });
});

describe("drafts", () => {
  const ON = "auto_drafts:\n  on: true\n";
  test("off, then done", async () => {
    expect(await look("drafts")).toMatchObject(state("off", /on: true under auto_drafts/));
    settings(ON);
    expect(await look("drafts")).toEqual({ state: "done" });
    over.studied = async () => false;
    over.claude = async () => "unknown";
    expect(await look("drafts")).toEqual({ state: "done", note: expect.stringMatching(/bb lessons study, only after a yes.*first draft will show/) });
  });
  test("started without WhatsApp, Claude Code, or a file it names", async () => {
    settings(ON);
    over.claude = async () => "missing";
    expect(await look("drafts")).toMatchObject(state("started", /claudePath/));
    over.claude = async () => "signed-out";
    expect(await look("drafts")).toMatchObject(state("started", /claude auth login/));
    over.claude = async () => "ready";
    settings(`${ON}  files:\n    voice: notes/voice.md\n`);
    expect(await look("drafts")).toMatchObject(state("started", /voice file.*isn't there/));
    settings("auto_drafts:\n  on: maybe\n");
    expect(await look("drafts")).toMatchObject(state("started", /^Fix settings\.md: auto_drafts on/));
    settings(ON);
    set.readMacs = "";
    expect(await look("drafts")).toMatchObject(state("started", /need WhatsApp/));
  });
  test("Claude Code's answer: only its yes or no", async () => {
    expect(claudeSaid('{"loggedIn":true,"email":"robin@example.com"}')).toBe("ready");
    expect(claudeSaid('{"loggedIn":false}')).toBe("signed-out");
    for (const out of ["", "Logged in as robin@example.com", "null", "{}"]) expect(claudeSaid(out)).toBe("unknown");
    expect(await readClaude(join(root, "no-claude"), {})).toBe("missing");
  });
});

describe("agent", () => {
  test("done when bb has the project and the Mac; its folder may still be to come", async () => {
    expect(await look("agent")).toEqual({ state: "done", note: expect.stringContaining("made at the first question") });
    await ensureAgentFolder(root, join(root, "agent"));
    expect(await look("agent")).toEqual({ state: "done" });
    over.claude = async () => "unknown";
    expect(await look("agent")).toMatchObject({ state: "done", note: expect.stringMatching(/first question will show/) });
  });
  test("started while Claude Code isn't there or isn't signed in", async () => {
    over.claude = async () => "missing";
    expect(await look("agent")).toMatchObject(state("started", /claudePath/));
    over.claude = async () => "signed-out";
    expect(await look("agent")).toMatchObject(state("started", /claude auth login/));
  });
  test("started with one setting, an id bb doesn't have, another Mac, or another folder's lock-down", async () => {
    set.dispatchHost = "";
    expect(await look("agent")).toMatchObject(state("started", /no Agent Mac/i));
    set.dispatchHost = "host_y";
    expect(await look("agent")).toMatchObject(state("started", /no machine with the id/));
    set.dispatchHost = PRO;
    expect(await look("agent")).toMatchObject(state("started", /must be the Mac the bb server runs on/));
    set.dispatchHost = AIR;
    set.dispatchProject = "project-gone";
    expect(await look("agent")).toMatchObject(state("started", /no project with the id/));
    set.dispatchProject = "proj_test";
    await ensureAgentFolder("/another/room", join(root, "agent"));
    expect(await look("agent")).toMatchObject(state("started", /another lessons folder/));
  });
});

describe("phone", () => {
  test("is never done: no program sees the icon, and the line says so", async () => {
    expect(await look("phone")).toEqual({ state: "started", missing: expect.stringContaining("no program can see that"), note: "Remote access is on. bb's app with notifications is on 1 phone." });
    over.phones = async () => 0;
    set.clientPush = false;
    expect(await look("phone")).toMatchObject({ note: expect.stringMatching(/No phone has bb's app.*clientPush\) is off/) });
  });
  test("off without remote access, started when bb doesn't say", async () => {
    over.phoneLink = async () => ({ url: null, why: "off" });
    expect(await look("phone")).toMatchObject(state("off", /bb account login/));
    over.phoneLink = async () => ({ url: null, why: "unknown" });
    expect(await look("phone")).toMatchObject(state("started", /didn't say/));
  });
  test("counts the phones bb lists, and nothing else of them", () => {
    expect(phonesIn('{"subscriptions":[{"deviceLabel":"Robin"},{}]}')).toBe(2);
    for (const out of ["", "bb: error", "{}", "null"]) expect(phonesIn(out)).toBeNull();
  });
});

describe("instructors", () => {
  const people = (rows: string) => writeFileSync(join(root, "instructors.md"), `---\ndefault_percent: 15\ninstructors:\n${rows}---\n`);
  test("off with none, or only the samples", async () => {
    expect(await look("instructors")).toMatchObject(state("off", /No other instructor/));
    people("  - id: nika\n    name: Nika\n    sample: true\n");
    expect(await look("instructors")).toMatchObject(state("off", /No other instructor/));
  });
  test("done with a real one, and no name in the line", async () => {
    people('  - id: sam\n    name: Sam\n    whatsapp: "+999 555 000002"\n  - id: kim\n    name: Kim\n');
    const found = await look("instructors");
    expect(found).toEqual({ state: "done", note: expect.stringMatching(/^2 instructors, usual commission 15%\. 1 without a WhatsApp number\./) });
    expect(JSON.stringify(found)).not.toMatch(/Sam|Kim|555/);
  });
  test("a file with a problem is started, and names nobody", async () => {
    people('  - id: sam\n    name: Sam\n    whatsapp: "555"\n');
    const found = await look("instructors");
    expect(found.state).toBe("started");
    expect(JSON.stringify(found)).not.toMatch(/Sam/);
  });
});

describe("check", () => {
  const runs = (m: Partial<MacHealth>, cfg = {}, problems: string[] = []) =>
    (over.health = async () => ({ cfg: { ...HEALTH_DEFAULTS, on: true, booking: "test-1", number: "999555000001", macs: ["air"], ...cfg }, present: true, problems, state: { schema: 1, versionReadAt: null, runs: [], macs: { [AIR]: { hostId: AIR, mac: "MacBook Air", label: "Air", failed: null, passAt: null, ...m } as MacHealth } } }));
  test("off, then started until a check passed, then done", async () => {
    expect(await look("check")).toMatchObject(state("off", /daily check is off/));
    runs({});
    expect(await look("check")).toMatchObject(state("started", /No check has passed on the Air.*health run air/));
    runs({ passAt: "2027-01-20T06:00:00Z" });
    expect(await look("check")).toEqual({ state: "done", note: "The repair AI is off." });
  });
  test("repair on without a test number is off, as the plugin has it, and the line says what it needs", async () => {
    settings("repair:\n  on: true\n  repo: /a/plugin\n");
    runs({ passAt: "2027-01-20T06:00:00Z" }, { number: null });
    expect(await look("check")).toMatchObject(state("started", /repair needs your test number/));
    runs({ passAt: "2027-01-20T06:00:00Z" });
    expect(await look("check")).toEqual({ state: "done", note: "The repair AI is on." });
  });
  test("started when the last one failed, is old, or its settings are wrong", async () => {
    runs({ passAt: "2027-01-20T06:00:00Z", failed: {} as MacHealth["failed"] });
    expect(await look("check")).toMatchObject(state("started", /failed: bb lessons health says why/));
    runs({ passAt: "2027-01-16T06:00:00Z" });
    expect(await look("check")).toMatchObject(state("started", /is 4 days old/));
    runs({ passAt: "2027-01-20T06:00:00Z" }, { number: "999555000009" });
    const other = await look("check");
    expect(other).toMatchObject(state("started", /doesn't have the number/));
    expect(JSON.stringify(other)).not.toContain("999555");
    runs({}, {}, ["health_check macs: No Mac called that."]);
    expect(await look("check")).toMatchObject(state("started", /^Fix health_check in settings\.md/));
    runs({ passAt: "2027-01-20T06:00:00Z" });
    over.bookingNumber = async () => Promise.reject(new Error("No booking called test-1"));
    expect(await look("check")).toMatchObject(state("started", /test booking.*isn't there/));
  });
});
