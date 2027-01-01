import { describe, expect, it } from "vitest";
import { bbEnv } from "../src/bb-env";

describe("bbEnv", () => {
  it("asks the bb on the server's own port", () => {
    expect(bbEnv({ BB_SERVER_PORT: "39911", A: "1" })).toEqual({ BB_SERVER_PORT: "39911", A: "1", BB_SERVER_URL: "http://127.0.0.1:39911" });
  });
  it("leaves an address that is set, and an environment with no port, alone", () => {
    const set = { BB_SERVER_PORT: "1", BB_SERVER_URL: "http://127.0.0.1:2" };
    expect(bbEnv(set)).toBe(set);
    const none = { A: "1" };
    expect(bbEnv(none)).toBe(none);
    expect(bbEnv({ BB_SERVER_PORT: "x" }).BB_SERVER_URL).toBeUndefined();
  });
});
