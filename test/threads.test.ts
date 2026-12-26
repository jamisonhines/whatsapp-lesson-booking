import { describe, expect, test } from "vitest";
import { sdkThreadApi } from "../src/threads";

describe("sdkThreadApi.events", () => {
  test("reads every event in pages of at most 100 (bb refuses more)", async () => {
    const all = Array.from({ length: 250 }, (_, i) => ({ seq: i + 1, createdAt: 1, type: "x", data: {} }));
    const threads = {
      events: {
        list: async (a: { limit?: string; afterSeq?: string }) => {
          if (Number(a.limit) > 100) throw new Error("HTTP 400: Thread event limit cannot exceed 100");
          return all.filter((e) => e.seq > Number(a.afterSeq ?? 0)).slice(0, Number(a.limit ?? 50));
        },
      },
    };
    const api = sdkThreadApi(threads as never, { projectId: "p", hostId: "h" });
    const got = await api.events("thr_1");
    expect(got.map((e) => e.seq)).toEqual(all.map((e) => e.seq));
  });
});
