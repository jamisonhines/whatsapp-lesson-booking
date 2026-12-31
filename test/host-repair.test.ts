// The host entry's repairLook: what a repair may read from a Mac, through the contract.
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { afterEach, describe, expect, test, vi } from "vitest";
import { hostContract } from "../src/chat";
import { senderFolder } from "../src/job-files";
import hostEntry from "../host";

afterEach(() => vi.unstubAllEnvs());

function fakeMac(): string {
  const home = mkdtempSync(join(tmpdir(), "repair-home-"));
  const sup = senderFolder(home);
  mkdirSync(join(sup, "results"), { recursive: true });
  mkdirSync(join(home, "Library/Logs"), { recursive: true });
  writeFileSync(
    join(sup, "results", "s1.json"),
    JSON.stringify({ state: "failed", code: "chat_not_found", pressed: false, measure: { rows: 2 }, steps: [{ step: "open_chat", ok: false, code: "chat_not_found" }] }),
  );
  writeFileSync(join(sup, "status.json"), "{}");
  const at = new Date("2026-12-30T02:14:02Z");
  utimesSync(join(sup, "status.json"), at, at);
  writeFileSync(join(home, "Library/Logs/lessons-sender.log"), "2026-12-30 06:14:01,000 job s1: state=failed code=chat_not_found\n2026-12-30 06:14:02,123 typed into Ann Park chat\n");
  return home;
}

describe("repairLook", () => {
  test("repairLook reads results, the log tail and the status time", async () => {
    vi.stubEnv("HOME", fakeMac());
    const h = experimental_createHostEntryHarness(hostEntry);
    const got = await h.experimental_call("repairLook", { send_ids: ["s1", "s2"], log_lines: 50 });
    await h.experimental_dispose();
    expect(got).toEqual({
      results: [
        { send_id: "s1", result: { state: "failed", code: "chat_not_found", pressed: false, measure: { rows: 2 }, fail: { step: "open_chat", code: "chat_not_found", detail: null } } },
        { send_id: "s2", result: { state: "pending", code: null, pressed: null } },
      ],
      log: ["2026-12-30 06:14:01,000 job s1: state=failed code=chat_not_found", "2026-12-30 06:14:02,123 _ _ _ _ _"],
      status: { written: "2026-12-30T02:14:02.000Z" },
    });
  });

  test("sendResult gives the measure only when asked", async () => {
    vi.stubEnv("HOME", fakeMac());
    const h = experimental_createHostEntryHarness(hostEntry);
    const plain = await h.experimental_call("sendResult", { send_id: "s1" });
    const asked = await h.experimental_call("sendResult", { send_id: "s1", measure: true });
    await h.experimental_dispose();
    expect(plain).not.toHaveProperty("measure");
    expect(asked).toMatchObject({ measure: { rows: 2 } });
  });

  test("repairLook refuses more than 4 send ids", () => {
    const { input } = hostContract.repairLook;
    const ids = ["s1", "s2", "s3", "s4"];
    expect(input.safeParse({ send_ids: ids, log_lines: 200 }).success).toBe(true);
    expect(input.safeParse({ send_ids: [], log_lines: 1 }).success).toBe(true);
    expect(input.safeParse({ send_ids: [...ids, "s5"], log_lines: 1 }).success).toBe(false);
    expect(input.safeParse({ send_ids: ["../x"], log_lines: 1 }).success).toBe(false);
    expect(input.safeParse({ send_ids: [], log_lines: 0 }).success).toBe(false);
    expect(input.safeParse({ send_ids: [], log_lines: 201 }).success).toBe(false);
    expect(hostContract.repairLook.experimental_retryable).toBe(true);
  });
});
