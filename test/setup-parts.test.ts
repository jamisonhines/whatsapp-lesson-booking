// bb lessons setup: the nine lines, whatever each check comes to.
import { describe, expect, test } from "vitest";
import { checkParts, PART_IDS, partsText, plain, type Finding, type PartId } from "../src/setup-parts";

const all = (over: Partial<Record<PartId, () => Promise<Finding>>> = {}) => ({ ...(Object.fromEntries(PART_IDS.map((id) => [id, async () => ({ state: "done" })])) as Record<PartId, () => Promise<Finding>>), ...over });

describe("the parts", () => {
  test("are always the same nine, in order", async () => {
    expect((await checkParts(all())).map((p) => p.id)).toEqual(["whatsapp", "page", "calendar", "sending", "drafts", "agent", "phone", "instructors", "check"]);
  });
  test("one that never answers and ones that fail are told as that, and the others stand", async () => {
    const failed: PartId[] = [];
    const parts = await checkParts(
      all({
        calendar: () => new Promise(() => {}),
        agent: async () => Promise.reject(new Error("secret words")),
        phone: () => {
          throw new Error("secret words");
        },
        drafts: async () => ({ state: "off", missing: "Turn it on." }),
      }),
      { ms: 30, failed: (id) => failed.push(id) },
    );
    expect(parts.find((p) => p.id === "calendar")).toEqual({ id: "calendar", state: "started", missing: expect.stringMatching(/^This check gave no answer in 1 seconds\./) });
    for (const id of ["agent", "phone"]) expect(parts.find((p) => p.id === id)).toEqual({ id, state: "started", missing: expect.stringMatching(/^This check failed, so nothing is known\./) });
    expect(parts.find((p) => p.id === "drafts")).toEqual({ id: "drafts", state: "off", missing: "Turn it on." });
    expect(parts.filter((p) => p.state === "done").map((p) => p.id)).toEqual(["whatsapp", "page", "sending", "instructors", "check"]);
    expect(failed.sort()).toEqual(["agent", "phone"]);
    expect(JSON.stringify(parts)).not.toContain("secret");
  });
  test("print one line each", () => {
    expect(partsText([{ id: "page", state: "done" }, { id: "whatsapp", state: "off", missing: "No Mac is set." }, { id: "sending", state: "done", note: "Groups: off." }])).toBe(
      ["page         done", "whatsapp     off       No Mac is set.", "sending      done      (Groups: off.)"].join("\n"),
    );
  });
  test("an address or a number that got into a line does not get out; a date and a time do", async () => {
    expect(plain("ask robin.p@example.com or +999 555 000001, (999) 555-000-001")).toBe("ask [address] or [number], [number]".replace(", [number]", ", ([number]"));
    expect(plain("2027-01-10, 09:00 and 120 minutes,\nhost_x in 15 seconds")).toBe("2027-01-10, 09:00 and 120 minutes, host_x in 15 seconds");
    const [, page] = await checkParts(all({ page: async () => ({ state: "started", missing: "x robin@example.com", note: "+999555000001" }) }));
    expect(page).toEqual({ id: "page", state: "started", missing: "x [address]", note: "[number]" });
  });
});
