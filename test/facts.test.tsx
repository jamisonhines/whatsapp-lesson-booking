// @vitest-environment jsdom
// The facts column beside the Chat, People and Notes panels on a wide right
// side: Money (opens downward), a compact Lessons card, Open in WhatsApp.
import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { type Booking } from "../src/booking";
import type { View } from "../src/route";
import { BookingDetail } from "../ui/BookingDetail";
import { forgetPhotos } from "../ui/usePhoto";
import { CSS } from "../ui/style";
import { pb, TEST_RULES } from "./helpers/rules";

installTestPluginRuntime();
const scrolled: string[] = [];
Element.prototype.scrollIntoView = function (this: Element) {
  scrolled.push(this.id);
};
afterEach(() => {
  cleanup();
  forgetPhotos();
  scrolled.length = 0;
});

const GUESTS = [
  { id: "g1", name: "Maya Torres", whatsapp: "+15550100101", level: null },
  { id: "g2", name: "Daniel Kim", whatsapp: null, level: null },
];
// File order is not date order: the facts sort by date.
const SLOTS = [
  { id: "l2", date: "2027-01-06", start: "12:00", status: "booked", sport: "ski", guests: ["g1", "g2"] },
  { id: "l1", date: "2027-01-05", start: "10:00", status: "paid", sport: "snowboard", guests: ["g1", "g2"] },
];
const mayaFile = (whatsapp = "+15550100101") =>
  `---\nformat: 2\nclient: "Maya Torres"\nwhatsapp: "${whatsapp}"\nsport: "ski"\nguests: ${JSON.stringify(GUESTS)}\nslots: ${JSON.stringify(SLOTS)}\n---\n\n## Notes\n`;
const maya = () => pb("maya-torres-2027-01", mayaFile());
const bare = () =>
  pb("nobody-2027-01", `---\nformat: 2\nclient: "Nobody"\nwhatsapp: null\nsport: null\nguests: [{"id":"g1","name":"Nobody","whatsapp":null,"level":null}]\nslots: []\n---\n`);

function Routed({ row, go, start }: { row: Booking; go: (v: View) => void; start: View }) {
  const [view, setView] = useState<View>(start);
  const call = async (method: string): Promise<unknown> =>
    method === "chat_read" ? { state: "ok", note: null, mac: "MacBook Air", readAt: "", name: null, total: 0, messages: [] } : method === "photo_get" ? { photo: null } : null;
  return (
    <BookingDetail rules={TEST_RULES}
      row={row as never}
      rpc={{ call } as never}
      report={vi.fn()}
      refetch={vi.fn()}
      view={view}
      go={(v) => {
        go(v);
        setView(v);
      }}
      onBack={() => undefined}
    />
  );
}
function show(row: Booking = maya(), start: View = "chat") {
  const go = vi.fn();
  render(<Routed row={row} go={go} start={start} />);
  return { go };
}
const facts = () => screen.queryByRole("complementary", { name: "Facts" });

describe("where the facts sit", () => {
  test("beside the Chat, People and Notes panels; not on the Lessons tab", () => {
    show();
    for (const tab of ["Chat", /^People/, /^Notes/] as const) {
      fireEvent.click(screen.getByRole("tab", { name: tab }));
      expect(facts()).not.toBeNull();
      expect(facts()!.closest("[role=tabpanel]")).toBeNull();
    }
    fireEvent.click(screen.getByRole("tab", { name: /^Lessons/ }));
    expect(facts()).toBeNull();
  });

  test("the chat keeps the full height beside them; they go when the right side is under 700 px", () => {
    show();
    const cols = facts()!.parentElement as HTMLElement;
    expect(cols.className).toContain("bcols");
    expect(cols.contains(screen.getByRole("textbox", { name: "Message" }))).toBe(true);
    expect(CSS).toContain(".lessons .bcols{display:grid;grid-template-columns:minmax(0,1fr) 264px;grid-template-rows:minmax(0,1fr);flex:1;min-height:0}");
    const narrow = CSS.slice(CSS.indexOf("@container main (width<700px){")).split("\n}")[0];
    expect(narrow).toContain(".lessons .bcols>.insp{display:none}");
    expect(narrow).toContain(".lessons .bcols{grid-template-columns:minmax(0,1fr)}");
  });
});

describe("what the facts show", () => {
  test("Money opens downward: one line per lesson in date order, then Total, Paid and Due", () => {
    show();
    const f = facts()!;
    const fold = within(f).getByRole("button", { name: /^Money/ });
    expect(fold.closest("details.card")).not.toBeNull();
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(fold);
    const opens = f.querySelector("details.card .opens") as HTMLElement;
    expect(within(opens).getAllByRole("button", { name: /ppl/ }).map((l) => l.textContent?.replace(/\s+/g, " ").trim())).toEqual(["Jan 5 · 2ppl $140 ›", "Jan 6 · 2ppl $140 ›"]);
    expect(within(opens).getByText("Total").parentElement?.textContent).toContain("$280");
    expect(within(opens).getByText(/^Paid/).parentElement?.textContent).toContain("$140");
    expect(within(opens).getByText("Due").parentElement?.textContent).toContain("$140");
  });

  test("a compact Lessons card: a day line, then dot and time per lesson; a tap opens the Lessons tab with that lesson open", () => {
    const { go } = show();
    const card = within(facts()!).getByRole("region", { name: "Lessons" });
    const rows = Array.from(card.querySelectorAll<HTMLElement>("button.lr"));
    // each row also says who teaches it (Task 11): your own lessons say You
    expect(rows.map((r) => r.textContent)).toEqual(["Tue 5 Jan, 10:00 to 12:00Teaches: You", "Wed 6 Jan, 12:00 to 14:00Teaches: You"]);
    expect(Array.from(card.querySelectorAll(".fday")).map((d) => d.textContent)).toEqual(["Tue 5 Jan", "Wed 6 Jan"]);
    expect(rows[0].querySelector(".ldot")).not.toBeNull();
    fireEvent.click(rows[1]);
    expect(go).toHaveBeenLastCalledWith("lessons");
    expect(screen.getByRole("tab", { name: /^Lessons/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("group", { name: "Lesson Wed 6 Jan" })).toBeTruthy();
    expect(scrolled).toContain("lesson-l2");
  });

  test("the facts list the lessons under day lines", () => {
    const four = [
      { id: "a3", date: "2027-01-23", start: "10:00", status: "booked", sport: "ski", guests: ["g1"] },
      { id: "a1", date: "2027-01-22", start: "10:00", status: "booked", sport: "ski", guests: ["g1"] },
      { id: "a4", date: "2027-01-23", start: "12:00", status: "cancelled", sport: "ski", guests: ["g1"] },
      { id: "a2", date: "2027-01-22", start: "12:00", status: "booked", sport: "ski", guests: ["g1"] },
    ];
    show(pb("maya-torres-2027-01", mayaFile().replace(JSON.stringify(SLOTS), JSON.stringify(four))));
    const card = within(facts()!).getByRole("region", { name: "Lessons" });
    expect(Array.from(card.querySelectorAll(".fday")).map((d) => d.textContent)).toEqual(["Fri 22 Jan", "Sat 23 Jan"]);
    // the day line, then that day's rows
    expect(Array.from(card.querySelectorAll(".fday, .lrw")).map((e) => e.className)).toEqual(["fday", "lrw", "lrw", "fday", "lrw", "lrw"]);
    const rows = Array.from(card.querySelectorAll<HTMLElement>("button.lr"));
    expect(rows).toHaveLength(4);
    // the date is not shown on a row, only said: it stays in the row button's name
    for (const r of rows) expect(Array.from(r.children).filter((c) => !c.classList.contains("vh")).map((c) => c.textContent).join("")).not.toMatch(/Jan/);
    expect(rows.map((r) => r.querySelector(".vh")!.textContent)).toEqual(["Fri 22 Jan, ", "Fri 22 Jan, ", "Sat 23 Jan, ", "Sat 23 Jan, "]);
    expect(within(card).getAllByRole("button", { name: /^Sat 23 Jan,/ })).toHaveLength(2);
    expect(rows[3].className).toContain("line-through");
    expect(within(card).getAllByRole("button", { name: /^Calendar for / }).map((b) => b.getAttribute("aria-label"))).toEqual(["Calendar for Fri 22 Jan 10:00", "Calendar for Fri 22 Jan 12:00", "Calendar for Sat 23 Jan 10:00"]);
  });

  test("a Money line tapped in the facts also opens that lesson on the Lessons tab", () => {
    const { go } = show(maya(), "people");
    fireEvent.click(within(facts()!).getByRole("button", { name: /^Money/ }));
    fireEvent.click(within(facts()!).getByRole("button", { name: /Jan 5/ }));
    expect(go).toHaveBeenLastCalledWith("lessons");
    expect(screen.getByRole("group", { name: "Lesson Tue 5 Jan" })).toBeTruthy();
  });

  test('"Open in WhatsApp ↗" links the client\'s number', () => {
    show();
    expect(within(facts()!).getByRole("link", { name: "Open in WhatsApp ↗" }).getAttribute("href")).toBe("https://wa.me/15550100101");
  });

  test("a number with no country code: the number and \"number has no country code\", quietly, and no link", () => {
    show(pb("maya-torres-2027-01", mayaFile("0555 12 34")));
    const card = within(facts()!).getByRole("region", { name: "WhatsApp" });
    expect(card.textContent).toContain("0555 12 34");
    expect(within(card).getByText("number has no country code").className).toContain("quiet");
    expect(card.textContent).not.toContain("no WhatsApp number");
    expect(within(card).queryByRole("link")).toBeNull();
  });

  test("a booking with nothing yet: quiet lines, no link, no null, undefined or NaN", () => {
    show(bare());
    const f = facts()!;
    expect(within(f).getByText("No lessons yet.")).toBeTruthy();
    expect(within(f).getByText("no WhatsApp number")).toBeTruthy();
    expect(within(f).queryByRole("link")).toBeNull();
    fireEvent.click(within(f).getByRole("button", { name: /^Money/ }));
    for (const bad of ["null", "undefined", "NaN"]) expect(f.textContent).not.toContain(bad);
  });
});
