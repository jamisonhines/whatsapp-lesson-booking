import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { freshHealth, type HealthState } from "../src/health";
import { healthPath, readHealthFile, writeHealthFile } from "../src/health-file";

describe("health.json", () => {
  test("no file reads as fresh", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lessons-health-"));
    expect(await readHealthFile(dir)).toEqual(freshHealth());
  });

  test("a broken file reads as fresh", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lessons-health-"));
    writeFileSync(healthPath(dir), "{ not json");
    expect(await readHealthFile(dir)).toEqual(freshHealth());
  });

  test("a write is read back whole, private (600)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lessons-health-"));
    const versions = { whatsapp: "27.1.19", macos: "14.5", bb: "0.52.0" };
    const run = { at: "2026-12-30T06:01:00.000Z", hostId: "host_air1", mac: "MacBook Air", why: "daily", sendId: "s".padEnd(21, "a"), outcome: "pass", code: "dry_stop", step: null, detail: null, versions } as const;
    const s: HealthState = {
      ...freshHealth(),
      versionReadAt: "2026-12-30T06:00:00.000Z",
      macs: {
        host_air1: {
          hostId: "host_air1",
          mac: "MacBook Air",
          label: "Air",
          day: "2026-12-30",
          autoRuns: 1,
          fails: 0,
          passAt: run.at,
          failed: null,
          running: null,
          waiting: null,
          dueSoon: null,
          notChecked: null,
          closedDay: null,
          seen: versions,
          last: run,
        },
      },
      runs: [run],
    };
    await writeHealthFile(dir, s);
    expect(await readHealthFile(dir)).toEqual(s);
    expect(statSync(healthPath(dir)).mode & 0o777).toBe(0o600);
  });
});
