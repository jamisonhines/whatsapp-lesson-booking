// The watchdog's one run, started every 30 minutes by a bb automation: `node --no-warnings repair-workspace/watchdog.mjs`
// with LESSONS_REPO (the folder bb loads the plugin from) and LESSONS_DATA (the plugin's own data folder). All it does is
// in src/repair-watchdog.ts, which node runs as it is. It prints one line when it did something and nothing when not.
import { homedir } from "node:os";
import { localRunner } from "../src/repair-run.ts";
import { watchdog } from "../src/repair-watchdog.ts";

const { LESSONS_REPO: repo, LESSONS_DATA: ownData } = process.env;
if (!repo?.startsWith("/") || !ownData?.startsWith("/")) throw new Error("LESSONS_REPO and LESSONS_DATA must be full paths.");

const { run, stop: kill } = localRunner();
const { go, stop } = watchdog({ repo, ownData, home: homedir(), now: () => new Date(), run, kill });
// bb stops a run with SIGTERM and kills it a second later. Its commands are in groups of their own: they end here.
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  process.once(signal, () => {
    stop();
    process.exit(0);
  });
}
const line = await go();
if (line !== "") console.log(line);
