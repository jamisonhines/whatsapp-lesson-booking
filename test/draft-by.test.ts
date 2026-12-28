import { describe, expect, test } from "vitest";
import { draftHash, draftSource, mayAutoReplace, readDraftBy, DRAFT_SOURCES } from "../src/draft-by";

const by = (who: (typeof DRAFT_SOURCES)[number], text: string) => ({ by: who, hash: draftHash(text) });

describe("draftHash", () => {
  test("the same text gives the same hash, one more space another; the length leads", () => {
    expect(draftHash("Hi")).toBe(draftHash("Hi"));
    expect(draftHash("Hi")).not.toBe(draftHash("Hi "));
    expect(draftHash("Hi").startsWith("2:")).toBe(true);
  });

  test("is FNV-1a 32-bit as 8 lowercase hex", () => {
    expect(draftHash("")).toBe("0:811c9dc5");
    expect(draftHash("a")).toBe("1:e40c292c");
    expect(draftHash("foobar")).toBe("6:bf9cf968");
  });
});

describe("draftSource", () => {
  test("null with no draft, even with a draft_by left behind", () => {
    expect(draftSource({ draft: null, draft_by: null })).toBeNull();
    expect(draftSource({ draft: null, draft_by: by("auto", "Hi") })).toBeNull();
  });

  test("the recorded source while the text is what it wrote", () => {
    for (const who of DRAFT_SOURCES) expect(draftSource({ draft: "Hi", draft_by: by(who, "Hi") })).toBe(who);
  });

  test("you for a changed text or a draft with no draft_by", () => {
    expect(draftSource({ draft: "Hi there", draft_by: by("auto", "Hi") })).toBe("you");
    expect(draftSource({ draft: "Hi", draft_by: null })).toBe("you");
  });
});

describe("mayAutoReplace", () => {
  test("true for no draft and an untouched auto draft", () => {
    expect(mayAutoReplace({ draft: null, draft_by: null })).toBe(true);
    expect(mayAutoReplace({ draft: "Hi", draft_by: by("auto", "Hi") })).toBe(true);
  });

  test("false for ai, agent, you, and an auto draft that was edited", () => {
    for (const who of ["ai", "agent", "you"] as const) expect(mayAutoReplace({ draft: "Hi", draft_by: by(who, "Hi") })).toBe(false);
    expect(mayAutoReplace({ draft: "Hi!", draft_by: by("auto", "Hi") })).toBe(false);
  });
});

describe("readDraftBy", () => {
  test("a readable value passes; anything else reads as null", () => {
    expect(readDraftBy(by("agent", "Hi"))).toEqual(by("agent", "Hi"));
    for (const bad of [undefined, null, "auto", 3, [], {}, { by: "robot", hash: "2:x" }, { by: "auto" }, { by: "auto", hash: 5 }]) expect(readDraftBy(bad)).toBeNull();
  });
});
