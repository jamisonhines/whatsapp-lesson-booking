import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { I, SnowflakeIcon } from "../ui/icons";
import { SELECT_CLASS, SelectBox } from "../ui/SelectBox";
import { CSS } from "../ui/style";

describe("the Lessons stylesheet", () => {
  test("palette is Leads'", () => {
    expect(CSS).toContain(".lessons{--bar:#e2dacb");
    expect(CSS).toContain(".dark .lessons{");
    expect(CSS).toContain("--go:#c4f060");
  });
  test("no class contains the word ad", () => {
    const classes = [...CSS.matchAll(/\.([a-z][\w-]*)/gi)].map((m) => m[1]);
    expect(classes.filter((c) => /(^|[-_])(ad|ads|add)([-_]|$)/i.test(c))).toEqual([]);
  });
  test("element resets sit in the base layer, so the Tailwind classes of the chat parts still win", () => {
    const layer = CSS.slice(CSS.indexOf("@layer base{"), CSS.indexOf("\n}\n", CSS.indexOf("@layer base{")));
    for (const rule of [".lessons p,", ".lessons button,", ".lessons select{"]) expect(layer).toContain(rule);
  });
  test("only the page's own title is hidden, not a booking's name", () => {
    expect(CSS).toContain(".lessons .app>h1{");
    expect(CSS).not.toContain(".lessons h1{");
  });
  test("breakpoints match Leads", () => {
    expect(CSS).toContain("container:lessons/inline-size");
    expect(CSS).toContain("@container lessons (max-width:759px)");
    expect(CSS).toContain("@container main (max-width:700px)");
  });
  test("on a phone the lesson card's price and percent boxes type at 16 px, so iOS does not zoom", () => {
    const phone = CSS.slice(CSS.indexOf("@container lessons (max-width:759px){")).split("\n}")[0];
    expect(phone).toContain(".lessons .lc .pin input{font-size:16px}");
  });
  test("on a phone the Overview's chip line fades at its right edge, with room after the last chip", () => {
    const phone = CSS.slice(CSS.indexOf("@container lessons (max-width:759px){")).split("\n}")[0];
    const rule = ".lessons .ohd .chips{order:0;flex-basis:0;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;padding-right:28px;-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent)}";
    expect(phone).toContain(rule);
    expect(phone).toContain("padding-right:28px");
    expect(phone).toContain("mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent)");
    expect(phone).toContain("-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent)");
  });
  test("a button with no padding in Settings (Done) is still 44 px wide to tap", () => {
    expect(CSS).toMatch(/\.lessons \.sett \.row>\.b\.ghost\{[^}]*min-width:44px/);
  });
  test("the header name truncates but never vanishes; a narrow phone makes room in the pill, not the name (checked at 320 and 360 px)", () => {
    expect(CSS).toContain(".lessons .bline .nm{flex:0 1 auto;min-width:3.5em;overflow:hidden;text-overflow:ellipsis;");
    const block = (q: string) => CSS.slice(CSS.indexOf(`@container lessons (${q}){`)).split("\n}")[0];
    expect(block("max-width:759px")).toContain(".lessons .bline .chip.q{display:none}");
    expect(block("max-width:379px")).toContain(".lessons .stp>summary svg.i{display:none}");
    expect(block("max-width:349px")).toContain(".lessons .stp .pm{display:none}");
  });
  test("the wide steps hide only what their markup uses: small words at 700 px, other names at 600 px", () => {
    const block = (q: string) => CSS.slice(CSS.indexOf(`@container main (${q}){`)).split("\n}")[0];
    expect(block("max-width:700px")).toContain(".lessons .steps li:not(.now) small{display:none}");
    expect(block("max-width:600px")).toContain(".lessons .steps li:not(.now) b{display:none}");
    expect(CSS).not.toMatch(/\.steps li[^{]*\b(span|\.due)\b/);
  });
});

describe("dropdowns styled with Tailwind", () => {
  // The stylesheet's `.lessons select` draws an arrow as a background image; a Tailwind
  // select draws its own chevron, so bg-background (a color) is not enough to remove it.
  test("SELECT_CLASS turns the stylesheet's arrow off, compact or not", () => {
    expect(SELECT_CLASS.split(" ")).toContain("bg-none");
    for (const compact of [false, true]) {
      const html = renderToStaticMarkup(createElement(SelectBox, { label: "Time", value: "a", options: [{ value: "a", label: "A" }], onChange: () => {}, compact }));
      expect(html.match(/<select[^>]*class="([^"]*)"/)![1].split(" ")).toContain("bg-none");
    }
  });
  test("every <select> in ui/ takes SELECT_CLASS, except the list's and the lesson card's own (its TeachBox too), which keep the stylesheet's arrow", () => {
    const ui = join(__dirname, "..", "ui");
    for (const name of readdirSync(ui).filter((n) => n.endsWith(".tsx"))) {
      const tags = readFileSync(join(ui, name), "utf8").match(/<select\b[\s\S]*?>\n/g) ?? [];
      for (const tag of tags) {
        if (name === "BookingList.tsx" || name === "LessonCard.tsx" || name === "TeachBox.tsx") expect(tag, name).not.toContain("SELECT_CLASS");
        else expect(tag, `${name}: ${tag}`).toContain("SELECT_CLASS");
      }
    }
  });
});

describe("the page's icons", () => {
  test("each is an inline svg with class i", () => {
    for (const name of ["back", "search", "plus", "bot", "down", "user", "cal", "pen", "copy", "ext", "sync", "x", "snow", "pers"] as const) {
      expect(renderToStaticMarkup(createElement(I[name]))).toMatch(/^<svg class="i" viewBox="0 0 24 24"/);
    }
  });
  test("the rail snowflake draws the same lines with its own stroke, since bb shows it outside the page", () => {
    const rail = renderToStaticMarkup(createElement(SnowflakeIcon, { className: "size-4" }));
    const inPage = renderToStaticMarkup(createElement(I.snow));
    expect(rail).toContain('class="size-4"');
    expect(rail).toContain('stroke="currentColor"');
    expect(rail).toContain('fill="none"');
    expect(rail).toContain(inPage.match(/<path [^>]*>/)![0]);
  });
});
