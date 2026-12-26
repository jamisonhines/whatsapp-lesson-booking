import { describe, expect, test } from "vitest";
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
    for (const c of ["[--slot-requested:#e8822e]", "[--slot-offered:#b8915a]", "[--slot-booked:#3d6e14]", "[--slot-booked-fg:#fcfaf6]", "[--slot-done:#9fb37f]", "[--slot-paid:#cfc7b8]", "[--slot-away-a:#e2dacb]", "[--slot-away-b:#ebe4d7]", "[--slot-free:#26231f40]"]) has(c);
    for (const c of ["dark:[--slot-requested:#e8822e]", "dark:[--slot-offered:#d8b783]", "dark:[--slot-booked:#c4f060]", "dark:[--slot-booked-fg:#1f2412]", "dark:[--slot-done:#6f7a5c]", "dark:[--slot-paid:#4b443b]", "dark:[--slot-away-a:#45413b]", "dark:[--slot-away-b:#2b2926]", "dark:[--slot-free:#ece7dc40]"]) has(c);
  });
  test("the chat background is the site's 18 px dot grid", () => {
    expect(CHAT_BG).toContain("18px");
    expect(CHAT_BG).toContain("radial-gradient");
  });
});
