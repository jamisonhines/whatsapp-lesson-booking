import { describe, expect, test } from "vitest";
import { CSS } from "../ui/style";
import { CHAT_BG, THEME } from "../ui/theme";

describe("the cream and warm-gray palette", () => {
  const has = (cls: string) => expect(THEME.split(/\s+/)).toContain(cls);
  test("light values, from the site's cream palette", () => {
    for (const c of ["[--background:#f4eee3]", "[--card:#fcfaf6]", "[--muted:#ebe4d7]", "[--border:#26231f21]", "[--foreground:#26231f]", "[--muted-foreground:#5f584c]", "[--primary:#3d6e14]"]) has(c);
  });
  test("dark values, from the site's warm grays and green", () => {
    for (const c of ["dark:[--background:#2b2926]", "dark:[--card:#322f2b]", "dark:[--popover:#322f2b]", "dark:[--muted:#363330]", "dark:[--secondary:#45413b]", "dark:[--border:#ece7dc1f]", "dark:[--foreground:#ece7dc]", "dark:[--muted-foreground:#b9b2a5]", "dark:[--primary:#c4f060]", "dark:[--primary-foreground:#1f2412]"]) has(c);
  });
  test("slot colors for the Calendar and Timeline, light and dark", () => {
    for (const c of ["[--slot-booked:#3d6e14]", "[--slot-booked-fg:#fcfaf6]", "[--slot-done:#8fa569]", "[--slot-paid:#bccaa2]", "[--slot-away-a:#e2dacb]", "[--slot-away-b:#ebe4d7]", "[--slot-free:#26231f40]"]) has(c);
    for (const c of ["dark:[--slot-booked:#c4f060]", "dark:[--slot-booked-fg:#1f2412]", "dark:[--slot-done:#6f8640]", "dark:[--slot-paid:#4b5638]", "dark:[--slot-away-a:#45413b]", "dark:[--slot-away-b:#2b2926]", "dark:[--slot-free:#ece7dc40]"]) has(c);
  });
  test("the chat background is the site's 18 px dot grid", () => {
    expect(CHAT_BG).toContain("18px");
    expect(CHAT_BG).toContain("radial-gradient");
  });
});

test("the drawn tick in the Timeline is not the check box row in Settings (both were .tick once)", () => {
  expect(CSS).not.toMatch(/\.lessons \.tick\{/);
  expect(CSS).toContain(".lessons .didit{");
});

describe("the three colors", () => {
  const light = (h: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
  test.each([["light", ".lessons{"], ["dark", ".dark .lessons{"]])("green, orange and purple words can be read on every ground, %s", (_, start) => {
    const at = CSS.indexOf(`\n${start}--bar`);
    const block = CSS.slice(at, CSS.indexOf("}", at));
    const of = (name: string) => new RegExp(`--${name}:(#[0-9a-f]{6});`).exec(block)![1];
    for (const word of ["go-ink", "org", "pur"]) for (const ground of ["card", "pane", "side", "raised", "top"]) expect(contrast(of(word), of(ground)), `${word} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(of("pur-on-go"), of("go")), "a tag on a booked row").toBeGreaterThanOrEqual(4.5);
  });
});
