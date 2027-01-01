// Lessons on a phone's home screen: the page, its manifest and icons, and where the link comes from.
// @ts-expect-error jsdom has no types here
import { JSDOM } from "jsdom";
import { describe, expect, test, vi } from "vitest";
import { MANIFEST, PHONE_PAGE, phoneLink, phoneRoutes } from "../src/phone";

const status = (over: object = {}) => JSON.stringify({ state: "connected", paired: true, enabled: true, url: "https://someone.example.com", ...over });

describe("the link", () => {
  test("is the page's address on bb's address outside", () => {
    expect(phoneLink(status())).toEqual({ url: "https://someone.example.com/api/v1/plugins/lessons/http/phone" });
  });
  test("is not there while remote access is off or bb is not signed in", () => {
    expect(phoneLink(status({ enabled: false }))).toEqual({ url: null, why: "off" });
    expect(phoneLink(status({ paired: false, url: null }))).toEqual({ url: null, why: "off" });
  });
  test.each([["no JSON", "bb: error"], ["another shape", "{}"], ["no address", status({ url: null })], ["a plain http address", status({ url: "http://someone.example.com" })], ["no address at all", status({ url: "nope" })]])("is unknown with %s", (_, printed) => {
    expect(phoneLink(printed)).toEqual({ url: null, why: "unknown" });
  });
});

describe("what bb serves", () => {
  const routes = new Map<string, () => Response>();
  phoneRoutes((method, path, handler) => void routes.set(`${method} ${path}`, handler));
  const get = (address: string) => routes.get(`GET ${address.replace("/api/v1/plugins/lessons/http", "")}`)!();

  test("the page asks for its manifest with the sign-in cookie, and every address in it is served", async () => {
    expect(PHONE_PAGE).toContain('<link rel="manifest" href="/api/v1/plugins/lessons/http/phone.webmanifest" crossorigin="use-credentials">');
    for (const [, address] of PHONE_PAGE.matchAll(/(?:href|src)="(\/api\/[^"]+)"/g)) expect(get(address).status).toBe(200);
    expect(get("/phone").headers.get("content-type")).toContain("text/html");
  });
  test("the manifest opens Lessons, and takes only Lessons links", async () => {
    const m = (await get("/phone.webmanifest").json()) as typeof MANIFEST;
    expect(m).toMatchObject({ name: "Lessons", id: "/plugins/lessons/lessons", start_url: "/plugins/lessons/lessons", scope: "/plugins/lessons/", display: "standalone" });
    expect(m.start_url.startsWith(m.scope)).toBe(true);
  });
  test("each icon is a PNG of the size the manifest says", async () => {
    for (const { src, sizes } of MANIFEST.icons) {
      const png = Buffer.from(await get(src).arrayBuffer());
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(sizes);
    }
  });
});

describe("the page's one line", () => {
  const ANDROID = "Mozilla/5.0 (Linux; Android 16) Chrome/159.0 Mobile Safari/537.36";
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Version/26.0 Mobile Safari/604.1";
  const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/26.0 Safari/605.1.15";
  const open = (userAgent: string) => {
    let later: () => void = () => {};
    const { window } = new JSDOM(PHONE_PAGE, {
      url: "https://someone.example.com/",
      runScripts: "dangerously",
      beforeParse: (w: { navigator: object; setTimeout: unknown }) => {
        Object.defineProperty(w.navigator, "userAgent", { value: userAgent });
        w.setTimeout = ((f: () => void) => ((later = f), 1));
      },
    });
    const shown = () => ([...window.document.querySelectorAll("button,p")] as HTMLElement[]).filter((e) => !e.hidden).map((e) => e.id);
    const offer = (outcome: string) => {
      const e = Object.assign(new window.Event("beforeinstallprompt", { cancelable: true }), { prompt: vi.fn(), userChoice: Promise.resolve({ outcome }) });
      window.dispatchEvent(e);
      return e;
    };
    return { window, shown, offer, wait: () => later() };
  };

  test.each([["Android", ANDROID, "android"], ["a computer", MAC, "computer"]])("%s with no button from the browser: what to do instead, after a moment", (_, agent, line) => {
    const p = open(agent);
    expect(p.shown()).toEqual([]);
    p.wait();
    expect(p.shown()).toEqual([line]);
  });
  test("iPhone: Share, at once", () => expect(open(IPHONE).shown()).toEqual(["iphone"]));
  test.each([["accepted", "done"], ["dismissed", "android"]])("the button asks the browser once; %s: %s", async (outcome, line) => {
    const p = open(ANDROID);
    const e = p.offer(outcome);
    p.wait();
    expect(p.shown()).toEqual(["add"]);
    p.window.document.getElementById("add")!.click();
    p.window.document.getElementById("add")!.click();
    expect(e.prompt).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(p.shown()).toEqual([line]));
  });
});
