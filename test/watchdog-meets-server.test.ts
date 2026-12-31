// The watchdog and the plugin's server on the same repair: the plugin coming back while the watchdog is in the middle of
// a take-back. One of them acts at a time, and nothing on main, no build and no reload is done by both.
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { repairStore } from "../src/repair-main";
import { localRunner } from "../src/repair-run";
import { watchdog } from "../src/repair-watchdog";
import type { Runner } from "../src/repair-gate";
import { AIR, json, okRun, only, own, pushes, start, tick, w } from "./helpers/repair-world";
import { airOf, begin, builds, main, newServer, PLUGIN, proofs, proOf, SENDER, subjects, tree, upTo } from "./helpers/repair-live-world";

/** What the watchdog asked bb, in order. */
let asked: string[] = [];
let state: "error" | "running" = "error";
/** One run of it, with the server's own repo and data. `during` runs at each command, before it is done. */
async function watch(during: (words: string) => Promise<void> = async () => undefined): Promise<string> {
  const local = localRunner();
  const run: Runner = async (cmd, args, o) => {
    const words = args.join(" ");
    await during(words);
    if (cmd === "git" || ["/bin/ln", "/bin/chmod"].includes(cmd)) return local.run(cmd, args, o);
    if (cmd !== "bb") throw new Error(`never: ${cmd} ${words}`);
    if (words === "plugin list --json") return okRun(JSON.stringify({ plugins: [{ id: "lessons", enabled: true, status: state, statusDetail: null, rootDir: w.repo }] }));
    asked.push(words);
    return okRun('{"ok":true}');
  };
  return watchdog({ repo: w.repo, ownData: own(), home: join(w.dir, "home"), now: () => new Date(), run, kill: local.stop }).go();
}
/** A fix on main and on both Macs, its reload asked for, and a plugin that did not start again since. */
async function reloadThatFailed(): Promise<string> {
  [asked, state] = [[], "error"];
  const before = tree();
  await begin({}, [SENDER, PLUGIN]);
  await upTo(() => w.reloads.length > 0, "the reload");
  await w.fake.harness.lifecycle.dispose();
  await vi.advanceTimersByTimeAsync(11 * 60_000);
  w.reloadNow = { state: "ended", exitCode: 1 };
  w.ran = [];
  return before;
}
/** The new server is up, and some minutes of it go by. */
const comesBack = async () => {
  state = "running";
  await start();
  for (let i = 0; i < 3; i++) await tick();
};
const reverts = () => subjects().filter((s) => s.startsWith("Revert"));

describe("the plugin comes back while the watchdog takes a fix off", { timeout: 120_000 }, () => {
  for (const at of ["revert --no-edit", "plugin build"]) {
    test(`during its ${at}: the server waits, then goes on from the saved step`, async () => {
      const before = await reloadThatFailed();
      let mid: string[] | null = null;
      await watch(async (words) => {
        if (!words.includes(at) || mid !== null) return;
        mid = [];
        await comesBack();
        // Minutes of a running server, and it left main, the build and the plugin alone.
        mid = w.ran.filter((r) => / merge --ff-only| revert |^bb plugin|^reload/.test(r));
      });
      expect(mid).toEqual([]);
      // The watchdog saw it run: it finished what it was at, and asked for no reload.
      expect(asked.filter((a) => a.startsWith("plugin reload"))).toEqual([]);
      expect(only().step).toBe("taking-back");
      const built = asked.filter((a) => a === "plugin build .").length;
      await upTo(() => w.reloads.length === 2, "the server's own reload");
      await newServer();
      await upTo(() => only().ending !== null, "the end");
      expect(only().ending).toMatchObject({ kind: "taken-back", why: "the plugin did not start after the update" });
      expect(tree()).toBe(before);
      expect(reverts()).toHaveLength(2);
      expect(builds().length + built).toBe(1);
      // The old sender is back on both Macs.
      expect([airOf().changing, proOf().changing]).toEqual([null, null]);
    });
  }

  test("by the watchdog's own reload: the server ends the take-back, with no second revert, build, reload or push", async () => {
    const before = await reloadThatFailed();
    const said = await watch(async (words) => {
      if (words === "plugin reload lessons") await comesBack();
    });
    expect(said).toContain("its fix was taken off and the plugin runs again");
    const head = main("rev-parse", "main");
    await upTo(() => only().ending !== null, "the end");
    expect(only().ending).toMatchObject({ kind: "taken-back" });
    expect(main("rev-parse", "main")).toBe(head);
    expect(tree()).toBe(before);
    expect(reverts()).toHaveLength(2);
    expect(builds()).toEqual([]);
    expect(w.reloads).toHaveLength(1);
    expect(asked.filter((a) => /^plugin (build|reload)/.test(a))).toEqual(["plugin build .", "plugin reload lessons"]);
    expect([airOf().changing, proOf().changing]).toEqual([null, null]);
    // The run that confirms it, on the failing Mac.
    expect(proofs().at(-1)).toMatchObject({ hostId: AIR, dry: true });
    // Told by the watchdog, and once.
    for (let i = 0; i < 3; i++) await tick();
    expect(asked.filter((a) => a.startsWith("push-notifications send"))).toHaveLength(1);
    expect(pushes()).toEqual([]);
    expect(Object.keys(json("told.json"))).toEqual([`taken-back:${only().id}`]);
  });

  test("two programs that change one repair at the same time lose nothing of each other's", async () => {
    const s = await begin({}, [PLUGIN]);
    await w.fake.harness.lifecycle.dispose();
    const from = only().seq;
    const store = () => repairStore({ ownData: own(), now: () => new Date(), alive: () => undefined, changed: () => undefined });
    const [a, b] = [store(), store()];
    await Promise.all(Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? a : b).nextSeq(s.id)));
    expect(only().seq).toBe(from + 40);
  });
});
