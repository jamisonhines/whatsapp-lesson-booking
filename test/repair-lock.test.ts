// The locks that keep the plugin's server and the watchdog off each other's work: held by the system for the program
// that has the file open, so one that is killed never leaves its lock behind.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { fileLock } from "../src/repair-lock";

const TMP = mkdtempSync(join(tmpdir(), "lessons-lock-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe("the locks", () => {
  test("one holder at a time; the same holder may enter again, and leaves as often", () => {
    const path = join(TMP, "deep", "a.lock");
    const [a, b] = [fileLock(path), fileLock(path)];
    expect(a.enter()).toBe(true);
    expect(a.enter()).toBe(true);
    expect(b.enter()).toBe(false);
    a.leave();
    expect(b.enter()).toBe(false);
    a.leave();
    expect(b.enter()).toBe(true);
    // What is dropped is dropped, however often it was entered; a late leave changes nothing.
    b.enter();
    b.drop();
    expect(a.enter()).toBe(true);
    b.leave();
    expect(b.enter()).toBe(false);
    a.leave();
  });

  test("during waits for its turn, and gives up with words", async () => {
    const path = join(TMP, "b.lock");
    const [a, b] = [fileLock(path), fileLock(path)];
    a.enter();
    setTimeout(() => a.leave(), 60);
    expect(await b.during(async () => "done")).toBe("done");
    a.enter();
    await expect(b.during(async () => "never", 50)).rejects.toThrow("another program is writing");
    a.leave();
    await expect(b.during(async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(a.enter()).toBe(true);
    a.leave();
  });

  test("a program that is killed leaves no lock behind", async () => {
    const path = join(TMP, "c.lock");
    const src = join(__dirname, "..", "src", "repair-lock.ts");
    const child = spawn(process.execPath, ["--no-warnings", "-e", `import(${JSON.stringify(src)}).then((m) => { console.log(m.fileLock(${JSON.stringify(path)}).enter()); setInterval(() => {}, 1000); })`], { stdio: ["ignore", "pipe", "inherit"] });
    expect(String(await new Promise((ok) => child.stdout.once("data", ok))).trim()).toBe("true");
    const here = fileLock(path);
    expect(here.enter()).toBe(false);
    const over = new Promise((ok) => child.once("exit", ok));
    child.kill("SIGKILL");
    await over;
    expect(here.enter()).toBe(true);
    here.leave();
  });
});
