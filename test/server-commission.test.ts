import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import plugin from "../server";
import { partHash } from "../src/lessons";
import { todayIn } from "../src/store";

/** settings.md here has no time_zone, so the plugin dates by the Mac's own zone. */
const todayHere = () => todayIn(Intl.DateTimeFormat().resolvedOptions().timeZone);
import { testSettings } from "./helpers/rules";

let root: string;
let host: ReturnType<typeof createFakePluginHost>;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "lessons-"));
  cpSync(join(__dirname, "fixtures", "bookings"), join(root, "bookings"), { recursive: true });
  writeFileSync(join(root, "settings.md"), testSettings());
  // A data folder of its own: the fake host's default is one folder every run and test file shares.
  host = createFakePluginHost({ pluginId: "lessons", dataDir: mkdtempSync(join(tmpdir(), "lessons-data-")), settings: { lessonsPath: root } } as unknown as Parameters<typeof createFakePluginHost>[0]);
  await plugin(host.bb);
});

afterEach(async () => {
  await host.harness.lifecycle.dispose();
});

const call = (method: string, input: unknown = null) => host.harness.behavior.callRpc(method, input);
const cli = (...argv: string[]) => host.harness.behavior.runCli(argv);
const booking = (id: string) => readFileSync(join(root, "bookings", `${id}.md`), "utf8");
const instructorsFile = () => readFileSync(join(root, "instructors.md"), "utf8");
const signals = () => host.harness.inspection.realtimeSignals.filter((s) => s.channel === "lessons-changed");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const ANNA = "anna-smith-2027-01";
type Handoff = { way: string; instructor: string; percent: number; settled?: string };
type Row = { id: string; client: string; whatsapp: string | null; guests: unknown[]; slots: { id: string; status: string; handoff?: Handoff }[] };
type Book = { default_percent: number; instructors: { id: string; name: string; percent: number | null; sample: boolean; whatsapp: string | null }[] };
const show = async (id = ANNA) => JSON.parse((await cli("show", id, "--json")).stdout!) as Row;
const handoffs = async () => (await show()).slots.map((s) => s.handoff ?? null);
const list = async () => (await call("bookings_list")) as { instructors: Book };
const add = async (name: string) => (await call("instructor_add", { name })) as { id: string; book: Book };
const teach = async (...argv: string[]) => {
  const r = await cli("lesson", "teach", ANNA, ...argv);
  expect(r.stderr ?? "").toBe("");
  expect(r.exitCode).toBe(0);
};
const settle = async (instructor: string, ...lessons: string[]) => (await call("commission_settle", { instructor, items: lessons.map((lesson) => ({ id: ANNA, lesson })) })) as { settled: number; skipped: number };

describe("instructors", () => {
  test("no file: bookings_list has the default percent and nobody", async () => {
    expect((await list()).instructors).toEqual({ default_percent: 20, instructors: [] });
    expect(existsSync(join(root, "instructors.md"))).toBe(false);
  });

  test("instructor_add, instructor_set and default_percent_set write instructors.md beside days-off.md and tell open pages", async () => {
    const before = signals().length;
    const added = await add("Giorgi");
    expect(added.id).toBe("giorgi");
    expect(added.book.instructors).toEqual([{ id: "giorgi", name: "Giorgi", percent: null, sample: false, whatsapp: null, google: null, their_calendar: null }]);
    expect(signals().length).toBeGreaterThan(before);
    const set = (await call("instructor_set", { id: "giorgi", name: "Giorgi B", percent: 30 })) as Book;
    expect(set.instructors[0]).toMatchObject({ name: "Giorgi B", percent: 30 });
    const def = (await call("default_percent_set", { percent: 15 })) as Book;
    expect(def.default_percent).toBe(15);
    expect((await list()).instructors).toEqual(def);
    expect(instructorsFile()).toContain("default_percent: 15");
    const cleared = (await call("instructor_set", { id: "giorgi", percent: null })) as Book;
    expect(cleared.instructors[0].percent).toBeNull();
  });

  test("instructor_add takes an own rate, from the page and the command", async () => {
    const added = (await call("instructor_add", { name: "Ivan", percent: 30 })) as { id: string; book: Book };
    expect(added.book.instructors).toEqual([{ id: "ivan", name: "Ivan", percent: 30, sample: false, whatsapp: null, google: null, their_calendar: null }]);
    expect(instructorsFile()).toContain("percent: 30");
    expect((await cli("instructor", "add", "Vojta", "Novak", "percent=25")).stdout).toBe("Added Vojta Novak (vojta-novak)");
    expect((await list()).instructors.instructors.find((i) => i.id === "vojta-novak")?.percent).toBe(25);
    await expect(call("instructor_add", { name: "Bad", percent: 120 })).rejects.toThrow();
  });

  test("two adds at once keep both people", async () => {
    await Promise.all([add("Giorgi"), add("Nino")]);
    expect((await list()).instructors.instructors.map((i) => i.id).sort()).toEqual(["giorgi", "nino"]);
  });

  test("instructor_set refuses percent 101 and an unknown id, and writes nothing", async () => {
    await add("Giorgi");
    const before = instructorsFile();
    await expect(call("instructor_set", { id: "giorgi", percent: 101 })).rejects.toThrow("Commission percent must be from 0 to 100");
    await expect(call("default_percent_set", { percent: 101 })).rejects.toThrow("Commission percent must be from 0 to 100");
    await expect(call("instructor_set", { id: "nino", percent: 10 })).rejects.toThrow("No instructor nino");
    expect(instructorsFile()).toBe(before);
  });

  test("a file with a problem is never written over: every change is refused and names the problem", async () => {
    const broken = "---\ndefault_percent: 20\ninstructors:\n  - id: giorgi\n    name: Giorgi\n  - name: Nino with no id\n---\n";
    writeFileSync(join(root, "instructors.md"), broken);
    const why = "An instructor can't be read";
    await expect(call("instructor_add", { name: "Levan" })).rejects.toThrow(why);
    await expect(call("instructor_set", { id: "giorgi", percent: 10 })).rejects.toThrow(why);
    await expect(call("default_percent_set", { percent: 10 })).rejects.toThrow("Instructors can't be changed until that is fixed in the file");
    for (const argv of [["add", "Levan"], ["set", "giorgi", "percent=10"], ["default", "10"]]) {
      const r = await cli("instructor", ...argv);
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain(why);
    }
    expect(instructorsFile()).toBe(broken);
    expect((await cli("instructor", "list")).stdout).toContain(why);
  });

  test("a change to instructors.md by hand tells open pages", async () => {
    const before = signals().length;
    // The OS watcher can take a while to start on a busy machine, and an edit made before it
    // is ready is lost: write again until a signal arrives.
    for (let tries = 0; signals().length === before && tries < 10; tries += 1) {
      writeFileSync(join(root, "instructors.md"), "---\ndefault_percent: 25\ninstructors: []\n---\n");
      await sleep(800);
    }
    expect(signals().length).toBeGreaterThan(before);
  });

  test("bb lessons instructor add, set, default and list", async () => {
    expect((await cli("instructor", "list")).stdout).toBe("Default commission 20%\nNo instructors yet.");
    expect((await cli("instructor", "add", "Giorgi")).stdout).toBe("Added Giorgi (giorgi)");
    await cli("instructor", "add", "Nino", "B");
    expect((await cli("instructor", "set", "giorgi", "percent=25", "name=Giorgi K")).exitCode).toBe(0);
    expect((await cli("instructor", "default", "15")).exitCode).toBe(0);
    expect((await cli("instructor", "list")).stdout).toBe("Default commission 15%\ngiorgi  Giorgi K  25%  chat instructor--giorgi\nnino-b  Nino B  15% (default)  chat instructor--nino-b");
    await cli("instructor", "set", "giorgi", "percent=default");
    const out = JSON.parse((await cli("instructor", "list", "--json")).stdout!) as { book: Book };
    expect(out.book.instructors[0].percent).toBeNull();
    const before = instructorsFile();
    for (const argv of [["set", "giorgi", "percent=101"], ["set", "giorgi", "percent="], ["default", "lots"], ["set", "giorgi", "color=red"]]) {
      expect((await cli("instructor", ...argv)).exitCode).toBe(1);
    }
    expect(instructorsFile()).toBe(before);
  });

  test("an instructor's WhatsApp number: from the page, --whatsapp, whatsapp=none and the list", async () => {
    expect((await cli("instructor", "add", "Giorgi", "percent=25", "--whatsapp", "+999 555 0101")).stdout).toBe("Added Giorgi (giorgi)");
    await call("instructor_add", { name: "Nika", whatsapp: "+999 555 0102" });
    expect((await cli("instructor", "add", "Nino", "B", "--whatsapp=+999 555 0103")).stdout).toBe("Added Nino B (nino-b)");
    expect((await cli("instructor", "list")).stdout).toBe("Default commission 20%\ngiorgi  Giorgi  25%  +9995550101  chat instructor--giorgi\nnika  Nika  20% (default)  +9995550102  chat instructor--nika\nnino-b  Nino B  20% (default)  +9995550103  chat instructor--nino-b");
    expect((await cli("instructor", "set", "giorgi", "whatsapp=none")).exitCode).toBe(0);
    expect((await cli("instructor", "set", "nino-b", "whatsapp=00999 555 0104")).exitCode).toBe(0);
    const set = (await call("instructor_set", { id: "nika", whatsapp: null })) as Book;
    expect(set.instructors.map((i) => i.whatsapp)).toEqual([null, null, "+9995550104"]);
    const before = instructorsFile();
    expect((await cli("instructor", "set", "giorgi", "whatsapp=0999 555 010")).stderr).toContain("The WhatsApp number has no country code.");
    expect((await cli("instructor", "set", "giorgi", "color=red")).stderr).toContain("Fields: name, percent, whatsapp");
    expect(instructorsFile()).toBe(before);
  });

  test("another instructor's number is refused and the file is left as it was", async () => {
    await cli("instructor", "add", "Giorgi", "--whatsapp", "+999 555 0101");
    await cli("instructor", "add", "Nika");
    const before = instructorsFile();
    const r = await cli("instructor", "set", "nika", "whatsapp=+999 555 0101");
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("Nika has the same WhatsApp number as Giorgi.");
    expect(instructorsFile()).toBe(before);
  });

  test("an empty number from the command or the page is none", async () => {
    await cli("instructor", "add", "Giorgi", "--whatsapp", "+999 555 0101");
    expect((await cli("instructor", "set", "giorgi", "whatsapp=")).exitCode).toBe(0);
    expect((await list()).instructors.instructors[0].whatsapp).toBeNull();
    await call("instructor_add", { name: "Nika", whatsapp: "" });
    const set = (await call("instructor_set", { id: "giorgi", whatsapp: "" })) as Book;
    expect(set.instructors.map((i) => i.whatsapp)).toEqual([null, null]);
  });

  test("a hand-typed local number blocks no handoff and no change, and is still shown", async () => {
    writeFileSync(join(root, "instructors.md"), "---\ndefault_percent: 20\ninstructors:\n  - {id: giorgi, name: Giorgi, whatsapp: 0999555010}\n  - {id: nika, name: Nika}\n---\n");
    const line = "Giorgi's WhatsApp number has no country code.";
    expect((await cli("instructor", "list")).stdout).toContain(line);
    const listed = JSON.parse((await cli("instructor", "list", "--json")).stdout!) as { problems: string[]; numberProblems: string[] };
    expect(listed.problems).toEqual([]);
    expect(listed.numberProblems).toEqual([expect.stringContaining(line)]);
    await teach("l1", "to:giorgi");
    expect((await handoffs())[0]).toMatchObject({ instructor: "giorgi", percent: 20 });
    expect((await cli("instructor", "set", "nika", "percent=30")).exitCode).toBe(0);
    expect(instructorsFile()).toContain("0999555010");
    const set = (await call("instructor_set", { id: "giorgi", whatsapp: "+999 555 0101" })) as Book;
    expect(set.instructors[0].whatsapp).toBe("+9995550101");
    expect((await cli("instructor", "list")).stdout).not.toContain(line);
  });
});

describe("handoffs", () => {
  test("booking_patch of lessons with a handoff is accepted and round-trips", async () => {
    const a = await show();
    const handoff = { way: "out", instructor: "giorgi", percent: 25, settled: "2027-01-20" };
    const slots = a.slots.map((s, i) => (i === 0 ? { ...s, handoff } : s));
    const out = (await call("booking_patch", { id: ANNA, patch: { slots }, baseHash: partHash(a as never) })) as Row;
    expect(out.slots[0].handoff).toEqual(handoff);
    expect((await show()).slots[0].handoff).toEqual(handoff);
    // saved again exactly as the page read it
    const again = await show();
    await call("booking_patch", { id: ANNA, patch: { slots: again.slots }, baseHash: partHash(again as never) });
    expect((await show()).slots[0].handoff).toEqual(handoff);
  });

  test("booking_patch refuses a bad handoff", async () => {
    const a = await show();
    const before = booking(ANNA);
    for (const handoff of [{ way: "sideways", instructor: "giorgi", percent: 20 }, { way: "out", instructor: "giorgi", percent: 101 }, { way: "out", instructor: "giorgi", percent: 20, extra: 1 }]) {
      const slots = a.slots.map((s, i) => (i === 0 ? { ...s, handoff } : s));
      await expect(call("booking_patch", { id: ANNA, patch: { slots } })).rejects.toThrow();
    }
    expect(booking(ANNA)).toBe(before);
  });

  test("lesson teach to: writes the handoff with --percent, me removes it", async () => {
    await add("Giorgi");
    await teach("l1", "to:giorgi", "--percent", "25");
    expect(await handoffs()).toEqual([{ way: "out", instructor: "giorgi", percent: 25 }, null, null]);
    await teach("l1", "me");
    expect(await handoffs()).toEqual([null, null, null]);
  });

  test("lesson teach from: takes the instructor's percent, else the default; --all covers the other lessons", async () => {
    await add("Giorgi");
    await teach("l2", "from:giorgi");
    expect((await handoffs())[1]).toEqual({ way: "in", instructor: "giorgi", percent: 20 });
    await call("instructor_set", { id: "giorgi", percent: 30 });
    await teach("l1", "from:giorgi", "--all");
    // l2 was already from Giorgi, so it keeps its stored percent.
    const from = (percent: number) => ({ way: "in", instructor: "giorgi", percent });
    expect(await handoffs()).toEqual([from(30), from(20), from(30)]);
    await teach("l1", "from:giorgi", "--all", "--percent", "30");
    expect(await handoffs()).toEqual(Array(3).fill(from(30)));
    await teach("l1", "me", "--all");
    expect(await handoffs()).toEqual([null, null, null]);
  });

  test("teaching the same instructor again keeps the stored percent and the settled date", async () => {
    await add("Giorgi");
    await teach("l1", "to:giorgi", "--percent", "25", "--all");
    await settle("giorgi", "l1", "l2");
    const before = await handoffs();
    for (const argv of [["to:giorgi"], ["to:giorgi", "--percent", "25"], ["to:giorgi", "--all"]]) {
      const r = await cli("lesson", "teach", ANNA, "l1", ...argv);
      expect(r.stdout, argv.join(" ")).toBe(`Updated ${ANNA}`);
      expect(await handoffs(), argv.join(" ")).toEqual(before);
    }
  });

  test("a real change on a settled lesson clears the settled date and says so", async () => {
    await add("Giorgi");
    await add("Nino");
    const changes: [string[], Handoff | null][] = [
      [["to:giorgi", "--percent", "30"], { way: "out", instructor: "giorgi", percent: 30 }],
      [["from:giorgi"], { way: "in", instructor: "giorgi", percent: 20 }],
      [["to:nino"], { way: "out", instructor: "nino", percent: 20 }],
      [["me"], null],
    ];
    for (const [argv, expected] of changes) {
      await teach("l1", "me");
      await teach("l1", "to:giorgi", "--percent", "25");
      await settle("giorgi", "l1");
      const r = await cli("lesson", "teach", ANNA, "l1", ...argv);
      expect(r.stdout, argv.join(" ")).toBe(`Updated ${ANNA}\nCleared the settled date on l1 (was ${todayHere()}).`);
      expect((await handoffs())[0], argv.join(" ")).toEqual(expected);
    }
  });

  test("lesson teach without --percent refuses while instructors.md has a problem", async () => {
    writeFileSync(join(root, "instructors.md"), "---\ninstructors:\n  - id: giorgi\n    name: Giorgi\n    percent: 250\n---\n");
    const before = booking(ANNA);
    const r = await cli("lesson", "teach", ANNA, "l1", "to:giorgi");
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("Commission percent must be from 0 to 100");
    expect(r.stderr).toContain("--percent");
    expect(booking(ANNA)).toBe(before);
    await teach("l1", "to:giorgi", "--percent", "25");
    expect((await handoffs())[0]).toEqual({ way: "out", instructor: "giorgi", percent: 25 });
  });

  test("lesson teach refuses an unknown instructor, a bad percent and a bad word, writing nothing", async () => {
    const before = booking(ANNA);
    const unknown = await cli("lesson", "teach", ANNA, "l1", "to:giorgi", "--percent", "25");
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr).toBe("No instructor giorgi. Add them first: bb lessons instructor add Giorgi");
    await add("Giorgi");
    for (const argv of [["to:giorgi", "--percent", "101"], ["to:giorgi", "--percent", ""], ["giorgi"], ["me", "--percent", "10"]]) {
      expect((await cli("lesson", "teach", ANNA, "l1", ...argv)).exitCode, argv.join(" ")).toBe(1);
    }
    expect(booking(ANNA)).toBe(before);
  });
});

describe("commission_settle", () => {
  beforeEach(async () => {
    await add("Giorgi");
    await add("Nino");
    await teach("l1", "to:giorgi", "--all");
  });

  test("dates each named lesson today in settings.md's zone and tells open pages; a second time skips them", async () => {
    const before = signals().length;
    expect(await settle("giorgi", "l1", "l2")).toEqual({ settled: 2, skipped: 0 });
    expect((await handoffs()).map((h) => h?.settled ?? null)).toEqual([todayHere(), todayHere(), null]);
    expect(signals().length).toBeGreaterThan(before);
    expect(await settle("giorgi", "l1", "l2", "l3")).toEqual({ settled: 1, skipped: 2 });
  });

  test("skips a lesson that was moved to another instructor meanwhile", async () => {
    await teach("l2", "to:nino");
    expect(await settle("giorgi", "l1", "l2")).toEqual({ settled: 1, skipped: 1 });
    expect((await handoffs())[1]).toEqual({ way: "out", instructor: "nino", percent: 20 });
  });

  test("skips a cancelled lesson, a missing lesson or booking, and your own lesson, writing nothing for them", async () => {
    await cli("lesson", "set", ANNA, "l1", "status=cancelled");
    await teach("l2", "me");
    const before = booking(ANNA);
    expect(await settle("giorgi", "l1", "l2", "l9")).toEqual({ settled: 0, skipped: 3 });
    expect(await call("commission_settle", { instructor: "giorgi", items: [{ id: "nobody-2027-01", lesson: "l1" }] })).toEqual({ settled: 0, skipped: 1 });
    expect(booking(ANNA)).toBe(before);
  });
});

describe("instructor_remove", () => {
  const remove = (id: string) => call("instructor_remove", { id });

  test("an open cut refuses, in words, and changes nothing", async () => {
    await add("Giorgi");
    await teach("l1", "to:giorgi");
    const before = instructorsFile();
    await expect(remove("giorgi")).rejects.toThrow("Giorgi has 1 lesson with the cut still open. Mark it settled, or change who teaches it, first.");
    expect(instructorsFile()).toBe(before);
  });

  test("settled: the card goes, the lesson keeps its handoff and the name, and the page is told", async () => {
    await add("Giorgi");
    await teach("l1", "to:giorgi");
    await settle("giorgi", "l1");
    const lesson = (await handoffs())[0];
    const before = signals().length;
    const book = (await remove("giorgi")) as Book & { past?: unknown };
    expect(book.instructors).toEqual([]);
    expect(book.past).toEqual([{ id: "giorgi", name: "Giorgi" }]);
    expect((await handoffs())[0]).toEqual(lesson);
    expect(signals().length).toBeGreaterThan(before);
    expect((await cli("lesson", "teach", ANNA, "l2", "to:giorgi")).exitCode).toBe(1);
  });

  test("a page still open on them may save a lesson after: it shows their name, and nobody new gets the id", async () => {
    await add("Giorgi");
    expect((await cli("instructor", "remove", "giorgi")).exitCode).not.toBe(0);
    await remove("giorgi");
    await expect(remove("giorgi")).rejects.toThrow("No instructor giorgi");
    expect((await list()).instructors).toMatchObject({ instructors: [], past: [{ id: "giorgi", name: "Giorgi" }] });
    expect((await add("Giorgi")).id).toBe("giorgi-2");
  });

  test("a file with a problem is not written over", async () => {
    const broken = "---\ninstructors:\n  - {id: giorgi, name: Giorgi}\n  - {name: No id}\n---\n";
    writeFileSync(join(root, "instructors.md"), broken);
    await expect(remove("giorgi")).rejects.toThrow("can't be read");
    expect(instructorsFile()).toBe(broken);
  });
});
