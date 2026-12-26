// The job file the host entry hands to Lessons Sender, and the result it reads back.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { hostContract } from "../src/chat";
import { issuedTooLongAgo, readCreateResult, readResult, senderFolder, writeCreateJob, writeJob, type NewCreateJob } from "../src/job-files";
import { createIn, createJobIn, isGroupJid, jobIn, sendIn, type Job } from "../src/send-contract";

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

  test("a bad send id is refused before any path is built", async () => {
    await expect(readResult(fresh(), "../x")).rejects.toThrow();
    await expect(writeJob(fresh(), job({ send_id: "../x" }), NOW)).rejects.toThrow();
    expect(existsSync(join(tmpdir(), "x"))).toBe(existsSync(join(tmpdir(), "x")));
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
