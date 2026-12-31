// `bb lessons repair`, `--json` and `log <id>`: read only, and listed in the usage.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { statusLines } from "../src/repair";
import { view, AIR, w, own, repairsFolder, start, sleep, cli, ai, only, states, sdk, spawns, pushes, writeHealth, macHealth, working, old, putOld } from "./helpers/repair-world";

const run = (...argv: string[]) => w.fake.harness.behavior.runCli(argv);
/** Every file the repair keeps and the daily check's record, as they are. */
const files = () => [
  ...readdirSync(repairsFolder()).sort().map((f) => [f, readFileSync(join(repairsFolder(), f), "utf8")]),
  ["health.json", readFileSync(join(own(), "health.json"), "utf8")],
];
const CFG = { present: true, on: true, perDay: 3, tell: "push" as const };

describe("bb lessons repair", { timeout: 60_000 }, () => {
  test("prints the setting and the running repair", async () => {
    await working();
    const lines = statusLines(states(), CFG, [], new Date(), "Asia/Dubai");
    expect(lines).toContain("Repair: on, up to 3 a day, telling by push.");
    for (const out of [await cli([]), await ai()]) expect(out).toMatchObject({ exitCode: 0, stdout: lines.join("\n") });
  });

  test("--json gives config, problems and every repair state", async () => {
    await working();
    putOld(old("raaaaaaaaaaaa", {}), old("rdddddddddddd", { kind: "watchdog", startedAt: "2026-12-28T05:00:00.000Z" }));
    for (const argv of [["repair", "--json"], ["--json", "repair"]]) {
      const out = await run(...argv);
      expect(out.exitCode).toBe(0);
      const got = JSON.parse(out.stdout!);
      expect(got.config).toMatchObject({ ...CFG, repo: w.repo });
      expect(got.problems).toEqual([]);
      expect(got.repairs).toEqual(states());
    }
  });

  test("log prints the record", async () => {
    const s = await working();
    const record = readFileSync(join(repairsFolder(), `${s.id}.md`), "utf8");
    for (const out of [await cli(["log", s.id]), await ai("log", s.id), await run("repair", "log", "--json", s.id)]) expect(out).toMatchObject({ exitCode: 0, stdout: record });
  });

  test("log of an unknown id says so, and a word that is no id reads no file", async () => {
    await working();
    // What a path made from the word would find.
    writeFileSync(join(own(), "x.md"), "secret");
    writeFileSync(join(repairsFolder(), "-x.md"), "secret");
    writeFileSync(join(repairsFolder(), ".md"), "secret");
    for (const id of ["raaaaaaaaaaaa", "../x", "-x", "", "raaaaaaaaaaaa\n", "raaaaaaaaaaaa\n../x", join(own(), "x")]) {
      const out = await cli(["log", id]);
      expect(out).toMatchObject({ exitCode: 1, stderr: `No repair ${id}.` });
      expect(out.stdout ?? "").not.toContain("secret");
    }
  });

  test("a settings.md that can't be read is said, and the repairs are listed all the same", async () => {
    const s = await working();
    writeFileSync(join(w.root, "settings.md"), "---\nformat: [\n---\n");
    const out = await cli([]);
    expect(out.exitCode).toBe(0);
    expect(out.stdout!.split("\n")[0]).toBe("settings.md can't be read.");
    expect(out.stdout).toContain(`Repair ${s.id}: the Air, chat did not open`);
    expect(out.stdout).not.toMatch(/^Repair: (on|off)/m);
    const got = JSON.parse((await run("repair", "--json")).stdout!);
    expect(got).toMatchObject({ config: null, repairs: [{ id: s.id }] });
    expect(got.problems).toEqual(["settings.md can't be read"]);
    const lines = (await view()).lines.map((l) => l.text);
    expect(lines.some((l) => l.startsWith("Repairing the Air's sender"))).toBe(true);
    expect(lines.filter((l) => l.startsWith("Repair: settings.md can't be read"))).toHaveLength(1);
  });

  test("bare, --json and log write nothing, start nothing and push nothing", async () => {
    writeHealth(macHealth(AIR));
    await start();
    await sleep(100);
    // Old enough that a listing which tidies up would delete it.
    const at = "2026-10-01T05:00:00.000Z";
    putOld(old("raaaaaaaaaaaa", { startedAt: at, stepAt: at, ending: { kind: "not-fixed", why: "6 trials used", at } }));
    writeFileSync(join(repairsFolder(), "raaaaaaaaaaaa.md"), "# Record\n");
    const before = files();
    const calls = sdk().calls.filter((c) => c.path.startsWith("threads.") || c.path === "plugins.callRpc").length;
    for (const argv of [["repair"], ["repair", "--json"], ["repair", "log", "raaaaaaaaaaaa"]]) expect((await run(...argv)).exitCode).toBe(0);
    await sleep(100);
    expect(files()).toEqual(before);
    expect([spawns(), pushes(), w.terms]).toEqual([[], [], []]);
    expect(sdk().calls.filter((c) => c.path.startsWith("threads.") || c.path === "plugins.callRpc")).toHaveLength(calls);
  });

  test("the usage lists the repair commands", async () => {
    await start();
    const out = await run("help");
    expect(out.stdout).toContain(
      [
        "  bb lessons health run <mac>                         run the daily check on one Mac now (a test run, never presses Send)",
        "  bb lessons repair [--json]                          the repair AI: the current or last repair and its state",
        "  bb lessons repair start <mac> [--rehearsal]         start a repair of one Mac's sender now (refused while one runs)",
        "  bb lessons repair log <id>                          one repair's record",
        "  bb lessons repair clear <id>                        let repairs start again: one stopped halfway, a watchdog's left 2 hours, or an old sender 30 minutes overdue",
        "  bb lessons repair look|try|result|test|ready|give-up  the repair thread's own commands (refused from anywhere else)",
      ].join("\n"),
    );
  });

  test("the command is registered with its summary", async () => {
    await start();
    expect(JSON.stringify(w.fake.harness.inspection.registrations.cli)).toContain(
      JSON.stringify({ name: "repair", summary: "The repair AI: its state, its record, or a repair now (it never presses Send)", usage: "bb lessons repair [--json] | bb lessons repair start <mac> | bb lessons repair log <id>" }),
    );
  });
});
