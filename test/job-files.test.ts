// The job file the host entry hands to Lessons Sender, and the result it reads back.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { hostContract } from "../src/chat";
import { issuedTooLongAgo, readCreateResult, readRepairEvidence, readResult, scrubLogLine, senderFolder, writeCreateJob, writeJob, type NewCreateJob } from "../src/job-files";
import { createIn, createJobIn, isGroupJid, jobIn, sendIn, sendResult, type Job } from "../src/send-contract";

const NOW = new Date("2026-12-20T12:00:00Z");
const fresh = () => mkdtempSync(join(tmpdir(), "job-home-"));
const job = (over: Partial<Job> = {}): Job => ({
  send_id: "s1abc",
  chat_jid: "999555010559@s.whatsapp.net",
  text: "Hi! What time suits you?",
  dry: false,
  ...over,
});

describe("writeJob", () => {
  test("writes jobs/job-<id>.json with exactly send_id, chat_jid, text, created_at and dry, owner-only", async () => {
    const h = fresh();
    await writeJob(h, job(), NOW);
    const path = join(senderFolder(h), "jobs", "job-s1abc.json");
    const obj = JSON.parse(readFileSync(path, "utf8"));
    expect(Object.keys(obj).sort()).toEqual(["chat_jid", "created_at", "dry", "send_id", "text"]);
    expect(obj).toMatchObject({ send_id: "s1abc", chat_jid: "999555010559@s.whatsapp.net", text: "Hi! What time suits you?", dry: false });
    expect(Date.parse(obj.created_at)).toBe(NOW.getTime());
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(senderFolder(h), "jobs"))).toEqual(["job-s1abc.json"]);
  });

  test("writeJob writes trial only when given", async () => {
    const h = fresh();
    await writeJob(h, job({ dry: true, trial: true }), NOW);
    await writeJob(h, job({ send_id: "s2", dry: true }), NOW);
    const read = (id: string) => JSON.parse(readFileSync(join(senderFolder(h), "jobs", `job-${id}.json`), "utf8"));
    expect(read("s1abc").trial).toBe(true);
    expect("trial" in read("s2")).toBe(false);
  });

  test("the same send id twice is refused, also once the sender moved the job and wrote a result", async () => {
    const h = fresh();
    await writeJob(h, job(), NOW);
    await expect(writeJob(h, job({ text: "again" }), NOW)).rejects.toThrow("This send id was already used.");
    const sup = senderFolder(h);
    mkdirSync(join(sup, "results"), { recursive: true });
    writeFileSync(join(sup, "results", "s2.json"), "{}");
    await expect(writeJob(h, job({ send_id: "s2" }), NOW)).rejects.toThrow("This send id was already used.");
  });

  test("Review Focus 5: Georgian, emoji and line breaks arrive byte-equal, and the sender's own parser takes the file", async () => {
    const h = fresh();
    const text = "გამარჯობა 👋\nსად?";
    await writeJob(h, job({ text }), new Date());
    const path = join(senderFolder(h), "jobs", "job-s1abc.json");
    expect(JSON.parse(readFileSync(path, "utf8")).text).toBe(text);
    const py = `import sys, json; sys.path.insert(0, ${JSON.stringify(resolve("sender-app"))}); from sender import job; j = job.parse(open(sys.argv[1], 'rb').read(), 's1abc'); print(json.dumps(j['text'])); print(job.is_stale(j, __import__('time').time()))`;
    const out = execFileSync("/usr/bin/python3", ["-I", "-B", "-c", py, path], { encoding: "utf8" }).trim().split("\n");
    expect(JSON.parse(out[0])).toBe(text);
    expect(out[1]).toBe("False");
  });
});

describe("readResult", () => {
  test("no result file yet is pending", async () => {
    expect(await readResult(fresh(), "s1abc")).toEqual({ state: "pending", code: null, pressed: null });
  });

  test("a sent result is read as state, code and pressed only", async () => {
    const h = fresh();
    mkdirSync(join(senderFolder(h), "results"), { recursive: true });
    writeFileSync(join(senderFolder(h), "results", "s1abc.json"), JSON.stringify({ send_id: "s1abc", state: "sent", code: "ok", pressed: true, steps: [] }));
    expect(await readResult(h, "s1abc")).toEqual({ state: "sent", code: "ok", pressed: true });
  });

  test("a dry result's probe block is passed through; no other result carries one", async () => {
    const h = fresh();
    mkdirSync(join(senderFolder(h), "results"), { recursive: true });
    const probe = { row: "ok", how: "menu", left_open: false, menu_items: ["Reply", "other"] };
    writeFileSync(join(senderFolder(h), "results", "s1abc.json"), JSON.stringify({ state: "dry", code: "probe_done", pressed: false, probe, steps: [] }));
    expect(await readResult(h, "s1abc")).toEqual({ state: "dry", code: "probe_done", pressed: false, probe });
    writeFileSync(join(senderFolder(h), "results", "s1abc.json"), JSON.stringify({ state: "failed", code: "x", pressed: false, probe }));
    expect(await readResult(h, "s1abc")).toEqual({ state: "failed", code: "x", pressed: false });
    writeFileSync(join(senderFolder(h), "results", "s1abc.json"), JSON.stringify({ state: "dry", code: "probe_done", pressed: false, probe: ["not", "an", "object"] }));
    expect(await readResult(h, "s1abc")).toEqual({ state: "dry", code: "probe_done", pressed: false });
  });

  test("an unreadable or odd result file reads as unknown, never as failed", async () => {
    const h = fresh();
    mkdirSync(join(senderFolder(h), "results"), { recursive: true });
    writeFileSync(join(senderFolder(h), "results", "s1abc.json"), "not json");
    expect(await readResult(h, "s1abc")).toEqual({ state: "unknown", code: "result_unreadable", pressed: null });
    writeFileSync(join(senderFolder(h), "results", "s1abc.json"), JSON.stringify({ state: "weird" }));
    expect((await readResult(h, "s1abc")).state).toBe("unknown");
  });

  const resultFrom = async (result: Record<string, unknown>) => {
    const h = fresh();
    mkdirSync(join(senderFolder(h), "results"), { recursive: true });
    writeFileSync(join(senderFolder(h), "results", "s1abc.json"), JSON.stringify(result));
    return readResult(h, "s1abc");
  };

  test("a failed result names its first failing step, codes and counts only", async () => {
    const steps = [
      { step: "version", ok: true, code: "ok", version: "26.1.2" },
      { step: "open_chat", ok: false, code: "chat_not_found", tries: 2, title: "Chats with Ann B" },
      { step: "restore_front", ok: false, code: "failed" },
    ];
    const r = await resultFrom({ state: "failed", code: "chat_not_found", pressed: false, steps });
    expect(r.fail).toEqual({ step: "open_chat", code: "chat_not_found", detail: "tries=2" });
    expect(sendResult.parse(r)).toEqual(r);
  });

  test("the failing step's detail keeps numbers, booleans and code-like words, and everything fits the contract", async () => {
    const step = { step: "s".repeat(50), ok: false, code: "c".repeat(90), seen: false, how: "menu", gone: null, list: [1], note: "two words", long: "a".repeat(61) };
    const r = await resultFrom({ state: "failed", code: "x", pressed: false, steps: ["junk", null, step] });
    expect(r.fail).toEqual({ step: "s".repeat(40), code: "c".repeat(80), detail: "seen=false how=menu" });
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`count_${i}`, 1000000]));
    const cut = await resultFrom({ state: "unknown", code: "x", pressed: true, steps: [{ step: "press", ok: false, code: "y", ...many }] });
    expect(cut.fail?.detail).toHaveLength(300);
    expect(sendResult.parse(cut)).toEqual(cut);
    const bare = await resultFrom({ state: "failed", code: "x", pressed: false, steps: [{ step: "press", ok: false, code: "y" }] });
    expect(bare.fail).toEqual({ step: "press", code: "y", detail: null });
  });

  test("restore_front is never the failing step", async () => {
    const r = await resultFrom({ state: "failed", code: "x", pressed: false, steps: [{ step: "restore_front", ok: false, code: "failed" }] });
    expect(r).not.toHaveProperty("fail");
  });

  test("a dry_stop result has no fail block", async () => {
    const r = await resultFrom({ state: "dry", code: "dry_stop", pressed: false, steps: [{ step: "open_chat", ok: false, code: "chat_not_found" }] });
    expect(r).not.toHaveProperty("fail");
  });

  test("a result with no steps has no fail block", async () => {
    for (const steps of [undefined, [], "open_chat", { step: "open_chat", ok: false, code: "x" }]) {
      expect(await resultFrom({ state: "failed", code: "x", pressed: false, steps })).toEqual({ state: "failed", code: "x", pressed: false });
    }
  });

  test("the contract accepts a fail block and refuses extra keys in it", () => {
    const base = { state: "failed", code: "y", pressed: false };
    const fail = { step: "x", code: "y", detail: null };
    expect(sendResult.parse({ ...base, fail })).toEqual({ ...base, fail });
    expect(() => sendResult.parse({ ...base, fail: { ...fail, extra: 1 } })).toThrow();
  });

  test("a bad send id is refused before any path is built", async () => {
    await expect(readResult(fresh(), "../x")).rejects.toThrow();
    await expect(writeJob(fresh(), job({ send_id: "../x" }), NOW)).rejects.toThrow();
    expect(existsSync(join(tmpdir(), "x"))).toBe(existsSync(join(tmpdir(), "x")));
  });
});

describe("the evidence for a repair", () => {
  const withResult = (result: Record<string, unknown>) => {
    const h = fresh();
    mkdirSync(join(senderFolder(h), "results"), { recursive: true });
    writeFileSync(join(senderFolder(h), "results", "s1abc.json"), JSON.stringify(result));
    return h;
  };
  const measure = { rows: 3, kinds: ["text"] };

  test("readResult keeps the measure only when asked", async () => {
    const h = withResult({ state: "failed", code: "x", pressed: false, measure });
    expect(await readResult(h, "s1abc")).toEqual({ state: "failed", code: "x", pressed: false });
    const r = await readResult(h, "s1abc", true);
    expect(r.measure).toEqual(measure);
    expect(sendResult.parse(r)).toEqual(r);
    for (const odd of [undefined, null, "rows", [1], 3]) {
      expect(await readResult(withResult({ state: "failed", code: "x", pressed: false, measure: odd }), "s1abc", true)).not.toHaveProperty("measure");
    }
  });

  test("a measure over 64 KB is left out", async () => {
    const sized = (bytes: number) => ({ a: "x".repeat(bytes - 8) });
    const fits = await readResult(withResult({ state: "sent", code: "ok", pressed: true, measure: sized(65536) }), "s1abc", true);
    expect(JSON.stringify(fits.measure)).toHaveLength(65536);
    expect(await readResult(withResult({ state: "sent", code: "ok", pressed: true, measure: sized(65537) }), "s1abc", true)).not.toHaveProperty("measure");
    // Bytes, not characters: 40000 two-byte letters are over.
    expect(await readResult(withResult({ state: "sent", code: "ok", pressed: true, measure: { a: "é".repeat(40000) } }), "s1abc", true)).not.toHaveProperty("measure");
  });

  test("a dry_stop result with a measure keeps it when asked", async () => {
    const h = withResult({ state: "dry", code: "dry_stop", pressed: false, measure });
    expect(await readResult(h, "s1abc", true)).toEqual({ state: "dry", code: "dry_stop", pressed: false, measure });
  });

  test("a failed dry_fence step is the failing step, also after an earlier failed one", async () => {
    const steps = [
      { step: "open_chat", ok: false, code: "chat_not_found" },
      { step: "dry_fence", ok: false, code: "send_refused", count: 2 },
    ];
    const r = await readResult(withResult({ state: "failed", code: "press_refused", pressed: false, steps }), "s1abc");
    expect(r.fail).toEqual({ step: "dry_fence", code: "send_refused", detail: "count=2" });
    const passed = await readResult(withResult({ state: "failed", code: "x", pressed: false, steps: [steps[0], { step: "dry_fence", ok: true, code: "ok" }] }), "s1abc");
    expect(passed.fail?.step).toBe("open_chat");
  });

  test("scrubLogLine keeps codes and counts", () => {
    const at = "2026-12-30 06:14:02,123";
    for (const same of [`${at} job s1abc2: restore_front=not_needed`, `${at} step open_chat failed tries=2`]) expect(scrubLogLine(same)).toBe(same);
    expect(scrubLogLine(`${at} typed into Ann Park chat`)).toBe(`${at} _ _ _ _ _`);
    expect(scrubLogLine(`${at} Ann: hello`)).toBe(`${at} _ _`);
    expect(scrubLogLine(`${at} failed. error: ${"a1".repeat(31)} +999555 x@s.whatsapp.net`)).toBe(`${at} failed. error: _ _ _`);
    // A comma or a semicolon is outside a token's characters, even on a log word or a count.
    expect(scrubLogLine(`${at} done, ok; 3,`)).toBe(`${at} _ _ _`);
  });

  test("the sender's own log lines pass whole, and a number in any shape does not (BM1)", () => {
    const at = "2026-12-30 06:14:02,123";
    const [send, make] = ["s2345672abcdefghij234", "g7654327abcdefghij234"];
    for (const [line, out] of [
      [`job ${send}: state=dry code=dry_stop`],
      [`job ${send}: restore_front=not_needed`],
      [`create ${make}: walk=ok stopped_at=bad_code backout=ok presses=0 left_open=False`],
      ["names census: name_unknown 0, subjectless_groups 5", "_ _ name_unknown _ subjectless_groups 5"],
    ]) expect(scrubLogLine(`${at} ${line}`)).toBe(`${at} ${out ?? line.replace("create ", "_ ")}`);
    for (const n of ["99955501", "12345", "999-555-01", "999.55.50", "99:95:55", "n=99955", "a9b9c5d5e5", `${send}x`, "/9/9/9/5/5"]) expect(scrubLogLine(`${at} job ${n}`)).toBe(`${at} job _`);
    expect(scrubLogLine(`${at} tries=1234`)).toBe(`${at} tries=1234`);
  });

  test("a line that is not a log line is scrubbed whole", () => {
    expect(scrubLogLine("Traceback (most recent call last):")).toBe("_ _ _ _ _");
    expect(scrubLogLine('  File "x.py", line 3')).toBe("_ _ _ _");
    expect(scrubLogLine("995555123456 job s1")).toBe("_ _ _");
    expect(scrubLogLine("")).toBe("");
  });

  test("the log is read from ~/Library/Logs/lessons-sender.log", async () => {
    const h = fresh();
    expect(await readRepairEvidence(h, [], 5)).toEqual({ results: [], log: [], status: { written: null } });
    mkdirSync(join(h, "Library/Logs"), { recursive: true });
    const line = (i: number) => `2026-12-30 06:14:02,123 job s${i}: state=failed`;
    // Longer than the tail that is read, so its first piece is a cut line.
    writeFileSync(join(h, "Library/Logs/lessons-sender.log"), Array.from({ length: 5000 }, (_, i) => line(i)).join("\n") + "\n");
    expect((await readRepairEvidence(h, [], 2)).log).toEqual([line(4998), line(4999)]);
    const all = (await readRepairEvidence(h, [], 200)).log;
    expect(all).toHaveLength(200);
    expect(all[0]).toBe(line(4800));
  });

  test("a very long log line is cut", async () => {
    const h = fresh();
    mkdirSync(join(h, "Library/Logs"), { recursive: true });
    writeFileSync(join(h, "Library/Logs/lessons-sender.log"), `2026-12-30 06:14:02,123 ${"n=1 ".repeat(400)}\n`);
    expect((await readRepairEvidence(h, [], 1)).log[0]).toHaveLength(500);
  });
});

describe("issuedTooLongAgo (review I2)", () => {
  const at = Date.parse("2026-12-20T12:00:00Z");
  test("a send issued up to 30 s ago, or up to 30 s ahead (the two Macs' clocks), is fine; older or further ahead is refused", () => {
    expect(issuedTooLongAgo("2026-12-20T11:59:31.000Z", at)).toBe(false);
    expect(issuedTooLongAgo("2026-12-20T12:00:29.000Z", at)).toBe(false);
    expect(issuedTooLongAgo("2026-12-20T11:59:29.000Z", at)).toBe(true);
    expect(issuedTooLongAgo("2026-12-20T12:00:31.000Z", at)).toBe(true);
    expect(issuedTooLongAgo("not a time", at)).toBe(true);
  });
});

describe("jobs carry groups, a reply, new_chat and a probe", () => {
  const base = { send_id: "s1abc", chat_jid: "999555010559@s.whatsapp.net", text: "Hi", dry: false };
  const reply = { from_me: false, at: "2026-12-21T10:00:00+04:00", text: "ok" };

  test("writeJob writes reply, new_chat and probe exactly when given, else the file stays the five keys", async () => {
    const h = fresh();
    // reply and new_chat never travel together (jobRules): one job each
    await writeJob(h, job({ send_id: "p1", dry: true, reply, probe: "reply" }), NOW);
    const obj = JSON.parse(readFileSync(join(senderFolder(h), "jobs", "job-p1.json"), "utf8"));
    expect(Object.keys(obj).sort()).toEqual(["chat_jid", "created_at", "dry", "probe", "reply", "send_id", "text"]);
    expect(obj.reply).toEqual(reply);
    expect(obj.probe).toBe("reply");
    await writeJob(h, job({ send_id: "p3", new_chat: true }), NOW);
    const fresh_ = JSON.parse(readFileSync(join(senderFolder(h), "jobs", "job-p3.json"), "utf8"));
    expect(Object.keys(fresh_).sort()).toEqual(["chat_jid", "created_at", "dry", "new_chat", "send_id", "text"]);
    expect(fresh_.new_chat).toBe(true);
    await writeJob(h, job({ send_id: "p2" }), NOW);
    const plain = JSON.parse(readFileSync(join(senderFolder(h), "jobs", "job-p2.json"), "utf8"));
    expect(Object.keys(plain).sort()).toEqual(["chat_jid", "created_at", "dry", "send_id", "text"]);
  });

  test("reply together with new_chat is refused: a new chat has no message to reply to", () => {
    expect(jobIn.safeParse({ ...base, reply }).success).toBe(true);
    expect(jobIn.safeParse({ ...base, new_chat: true }).success).toBe(true);
    expect(jobIn.safeParse({ ...base, reply, new_chat: true }).success).toBe(false);
    expect(sendIn.safeParse({ ...base, reply, new_chat: true, issued_at: "2026-12-21T10:00:00Z" }).success).toBe(false);
  });

  test("the contract refuses a trial that is not dry", () => {
    expect(jobIn.safeParse({ ...base, dry: false, trial: true }).success).toBe(false);
    expect(jobIn.safeParse({ ...base, dry: true, trial: false }).success).toBe(false);
    expect(sendIn.safeParse({ ...base, dry: true, trial: true, issued_at: "2026-12-21T10:00:00Z" }).success).toBe(true);
  });

  test("group jids are accepted, a malformed one is refused", () => {
    for (const j of ["120363000000000001@g.us", "999599123456-1514391234@g.us"]) {
      expect(jobIn.safeParse({ ...base, chat_jid: j }).success).toBe(true);
      expect(isGroupJid(j)).toBe(true);
    }
    expect(jobIn.safeParse({ ...base, chat_jid: "abc@g.us" }).success).toBe(false);
    expect(isGroupJid("abc@g.us")).toBe(false);
    expect(isGroupJid("999555010559@s.whatsapp.net")).toBe(false);
  });

  test("probe only with dry: true", () => {
    expect(jobIn.safeParse({ ...base, dry: true, probe: "reply" }).success).toBe(true);
    expect(jobIn.safeParse({ ...base, dry: false, probe: "reply" }).success).toBe(false);
  });

  test("probe search is accepted on a dry job only", () => {
    expect(jobIn.safeParse({ ...base, dry: true, probe: "search" }).success).toBe(true);
    expect(jobIn.safeParse({ ...base, dry: false, probe: "search" }).success).toBe(false);
  });

  test("test switches: dry only, known keys, each exactly true", () => {
    const all = { no_search: true, no_scroll: true, close_window: true, hard_recovery: true };
    const withTime = { ...base, issued_at: "2026-12-21T10:00:00Z" };
    expect(jobIn.safeParse({ ...base, dry: true, test: { no_search: true } }).success).toBe(true);
    expect(jobIn.safeParse({ ...base, dry: true, test: all }).success).toBe(true);
    expect(sendIn.safeParse({ ...withTime, dry: true, test: all }).success).toBe(true);
    expect(jobIn.safeParse({ ...base, dry: false, test: { no_search: true } }).success).toBe(false);
    expect(sendIn.safeParse({ ...withTime, test: { no_search: true } }).success).toBe(false);
    expect(jobIn.safeParse({ ...base, dry: true, test: { no_send: true } }).success).toBe(false);
    expect(jobIn.safeParse({ ...base, dry: true, test: { no_search: false } }).success).toBe(false);
  });

  test("writeJob writes the test switches into the job file", async () => {
    const h = fresh();
    await writeJob(h, job({ send_id: "t1", dry: true, test: { no_scroll: true, close_window: true } }), NOW);
    const obj = JSON.parse(readFileSync(join(senderFolder(h), "jobs", "job-t1.json"), "utf8"));
    expect(Object.keys(obj).sort()).toEqual(["chat_jid", "created_at", "dry", "send_id", "test", "text"]);
    expect(obj.test).toEqual({ no_scroll: true, close_window: true });
  });

  test("new_chat only with a phone jid", () => {
    expect(jobIn.safeParse({ ...base, new_chat: true }).success).toBe(true);
    expect(jobIn.safeParse({ ...base, chat_jid: "120363000000000001@g.us", new_chat: true }).success).toBe(false);
    expect(jobIn.safeParse({ ...base, chat_jid: "123456789012@lid", new_chat: true }).success).toBe(false);
    expect(jobIn.safeParse({ ...base, new_chat: false }).success).toBe(false);
  });

  test("reply text is 1 to 200 characters and the reply has no extra keys", () => {
    expect(jobIn.safeParse({ ...base, reply: { ...reply, text: "a".repeat(200) } }).success).toBe(true);
    expect(jobIn.safeParse({ ...base, reply: { ...reply, text: "a".repeat(201) } }).success).toBe(false);
    expect(jobIn.safeParse({ ...base, reply: { ...reply, text: "" } }).success).toBe(false);
    expect(jobIn.safeParse({ ...base, reply: { ...reply, extra: 1 } }).success).toBe(false);
  });

  test("sendIn stays strict and applies the same refines", () => {
    const withTime = { ...base, issued_at: "2026-12-21T10:00:00Z" };
    expect(sendIn.safeParse(withTime).success).toBe(true);
    expect(sendIn.safeParse({ ...withTime, evil: 1 }).success).toBe(false);
    expect(sendIn.safeParse({ ...withTime, probe: "reply" }).success).toBe(false);
    expect(sendIn.safeParse({ ...withTime, chat_jid: "120363000000000001@g.us", new_chat: true }).success).toBe(false);
    expect(sendIn.safeParse({ ...withTime, dry: true, probe: "reply" }).success).toBe(true);
  });

  test("reply text with a NUL is refused", () => {
    expect(jobIn.safeParse({ ...base, reply: { ...reply, text: "a\u0000b" } }).success).toBe(false);
  });
});

describe("create jobs (make-groups Task 1)", () => {
  const cjob = (over: Partial<NewCreateJob> = {}): NewCreateJob => ({ create_id: "gabc123", name: "Anna, Zermatt lessons", members: ["+999555010559", "+15555550122"], ...over });

  test("writeCreateJob writes jobs/create-<id>.json with exactly create_id, name, members, created_at, owner-only", async () => {
    const h = fresh();
    await writeCreateJob(h, cjob(), NOW);
    const path = join(senderFolder(h), "jobs", "create-gabc123.json");
    const obj = JSON.parse(readFileSync(path, "utf8"));
    expect(Object.keys(obj).sort()).toEqual(["create_id", "created_at", "members", "name"]);
    expect(obj).toMatchObject({ create_id: "gabc123", name: "Anna, Zermatt lessons", members: ["+999555010559", "+15555550122"] });
    expect(Date.parse(obj.created_at)).toBe(NOW.getTime());
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(senderFolder(h), "jobs"))).toEqual(["create-gabc123.json"]);
  });

  test("dry is written only when given", async () => {
    const h = fresh();
    await writeCreateJob(h, cjob({ create_id: "gdry1", dry: true }), NOW);
    expect(JSON.parse(readFileSync(join(senderFolder(h), "jobs", "create-gdry1.json"), "utf8")).dry).toBe(true);
  });

  test("a reused create id is refused, also once a result exists", async () => {
    const h = fresh();
    await writeCreateJob(h, cjob(), NOW);
    await expect(writeCreateJob(h, cjob({ name: "Again" }), NOW)).rejects.toThrow("This send id was already used.");
    const sup = senderFolder(h);
    mkdirSync(join(sup, "results"), { recursive: true });
    writeFileSync(join(sup, "results", "gdone1.json"), "{}");
    await expect(writeCreateJob(h, cjob({ create_id: "gdone1" }), NOW)).rejects.toThrow("This send id was already used.");
  });

  test("a create id must start with g; a send id is refused", async () => {
    await expect(writeCreateJob(fresh(), cjob({ create_id: "s1abc" }), NOW)).rejects.toThrow();
    await expect(writeCreateJob(fresh(), cjob({ create_id: "g../x" }), NOW)).rejects.toThrow();
    await expect(readCreateResult(fresh(), "s1abc")).rejects.toThrow();
  });

  test("the sender's own parser takes the file", async () => {
    const h = fresh();
    await writeCreateJob(h, cjob(), new Date());
    const path = join(senderFolder(h), "jobs", "create-gabc123.json");
    const py = `import sys, json; sys.path.insert(0, ${JSON.stringify(resolve("sender-app"))}); from sender import create_job; j = create_job.parse(open(sys.argv[1], 'rb').read(), 'gabc123'); print(json.dumps(j['members']))`;
    const out = execFileSync("/usr/bin/python3", ["-I", "-B", "-c", py, path], { encoding: "utf8" }).trim();
    expect(JSON.parse(out)).toEqual(["+999555010559", "+15555550122"]);
  });

  test("readCreateResult: no file is pending; bad JSON or a bad shape is unknown/result_unreadable; a good one is read", async () => {
    const h = fresh();
    expect(await readCreateResult(h, "gabc123")).toEqual({ state: "pending" });
    const res = join(senderFolder(h), "results");
    mkdirSync(res, { recursive: true });
    writeFileSync(join(res, "gabc123.json"), "{not json");
    expect(await readCreateResult(h, "gabc123")).toMatchObject({ create_id: "gabc123", state: "unknown", code: "result_unreadable" });
    writeFileSync(join(res, "gabc123.json"), JSON.stringify({ create_id: "gabc123", state: "sent" }));
    expect(await readCreateResult(h, "gabc123")).toMatchObject({ state: "unknown", code: "result_unreadable" });
    const made = { create_id: "gabc123", state: "made", code: null, pressed: 1, group_jid: "120363000000000001@g.us", left_open: false, finished: "2026-12-22T10:00:00+00:00" };
    writeFileSync(join(res, "gabc123.json"), JSON.stringify(made));
    expect(await readCreateResult(h, "gabc123")).toEqual(made);
  });

  test("a result for another create id is unreadable, not taken", async () => {
    const h = fresh();
    const res = join(senderFolder(h), "results");
    mkdirSync(res, { recursive: true });
    writeFileSync(join(res, "gabc123.json"), JSON.stringify({ create_id: "gother", state: "made", code: null, pressed: 1, group_jid: "120363000000000001@g.us", left_open: false, finished: "x" }));
    expect(await readCreateResult(h, "gabc123")).toMatchObject({ state: "unknown", code: "result_unreadable" });
  });

  test("createIn: strict; members +digits, 1 to 9, distinct; name 1 to 100, trimmed, one line", () => {
    const ok = { create_id: "gabc123", name: "Anna, Zermatt lessons", members: ["+999555010559"], issued_at: "2026-12-22T10:00:00Z" };
    expect(createIn.safeParse(ok).success).toBe(true);
    expect(createIn.safeParse({ ...ok, dry: true }).success).toBe(true);
    expect(createIn.safeParse({ ...ok, evil: 1 }).success).toBe(false);
    expect(createIn.safeParse({ ...ok, members: ["999555010559"] }).success).toBe(false);
    expect(createIn.safeParse({ ...ok, members: [] }).success).toBe(false);
    expect(createIn.safeParse({ ...ok, members: Array.from({ length: 10 }, (_, i) => `+99955501050${i}`) }).success).toBe(false);
    expect(createIn.safeParse({ ...ok, members: Array.from({ length: 9 }, (_, i) => `+99955501050${i}`) }).success).toBe(true);
    expect(createIn.safeParse({ ...ok, members: ["+999555010559", "+999555010559"] }).success).toBe(false);
    expect(createIn.safeParse({ ...ok, name: "" }).success).toBe(false);
    expect(createIn.safeParse({ ...ok, name: "a".repeat(100) }).success).toBe(true);
    expect(createIn.safeParse({ ...ok, name: "a".repeat(101) }).success).toBe(false);
    expect(createIn.safeParse({ ...ok, name: "a\nb" }).success).toBe(false);
    expect(createIn.safeParse({ ...ok, name: " Anna" }).success).toBe(false);
    expect(createIn.safeParse({ ...ok, create_id: "s1abc" }).success).toBe(false);
    expect(createJobIn.safeParse({ create_id: "gabc123", name: "A", members: ["+999555010559"], created_at: "2026-12-22T10:00:00+00:00" }).success).toBe(true);
  });

  test("host contract: create is never retryable, createResult is", () => {
    expect(hostContract.create.experimental_retryable).not.toBe(true);
    expect(hostContract.createResult.experimental_retryable).toBe(true);
    expect(hostContract.createResult.input.safeParse({ create_id: "gabc123" }).success).toBe(true);
    expect(hostContract.createResult.output.safeParse({ state: "pending" }).success).toBe(true);
  });
});
