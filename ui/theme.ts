// The Tailwind color variables, set again on the page's root, so every bg-card,
// bg-muted, border-border and text-muted-foreground below it follows. The values
// are ui/style.ts's palette (--pane, --card, --raised, --line, --ink,
// --quiet, --go, --on-go): cream in light mode, warm grays in dark mode.
const LIGHT = [
  "[--background:#f4eee3]",
  "[--card:#fcfaf6]",
  "[--card-foreground:#26231f]",
  "[--popover:#fcfaf6]",
  "[--popover-foreground:#26231f]",
  "[--muted:#ebe4d7]",
  "[--secondary:#e2dacb]",
  "[--border:#26231f21]",
  "[--input:#26231f4d]",
  "[--foreground:#26231f]",
  "[--muted-foreground:#5f584c]",
  "[--primary:#3d6e14]",
  "[--primary-foreground:#fcfaf6]",
  "[--ring:#3d6e14]",
  "[--dot:#26231f1c]",
  "[--bubble-in:#fcfaf6]",
  "[--bubble-out:#e3f0c8]",
  // Calendar and Timeline slot colors: bar colors, and the text on a booked row. Orange is style.ts's --org.
  "[--slot-free:#26231f40]",
  "[--slot-booked:#3d6e14]",
  "[--slot-booked-fg:#fcfaf6]",
  "[--slot-done:#8fa569]",
  "[--slot-paid:#bccaa2]",
  "[--slot-away-a:#e2dacb]",
  "[--slot-away-b:#ebe4d7]",
];
const DARK = [
  "dark:[--background:#2b2926]",
  "dark:[--card:#322f2b]",
  "dark:[--card-foreground:#ece7dc]",
  "dark:[--popover:#322f2b]",
  "dark:[--popover-foreground:#ece7dc]",
  "dark:[--muted:#363330]",
  "dark:[--secondary:#45413b]",
  "dark:[--border:#ece7dc1f]",
  "dark:[--input:#ece7dc33]",
  "dark:[--foreground:#ece7dc]",
  "dark:[--muted-foreground:#b9b2a5]",
  "dark:[--primary:#c4f060]",
  "dark:[--primary-foreground:#1f2412]",
  "dark:[--ring:#c4f060]",
  "dark:[--dot:#ece7dc1c]",
  "dark:[--bubble-in:#45413b]",
  "dark:[--bubble-out:#3d4a26]",
  "dark:[--slot-free:#ece7dc40]",
  "dark:[--slot-booked:#c4f060]",
  "dark:[--slot-booked-fg:#1f2412]",
  "dark:[--slot-done:#6f8640]",
  "dark:[--slot-paid:#4b5638]",
  "dark:[--slot-away-a:#45413b]",
  "dark:[--slot-away-b:#2b2926]",
];

/** Classes for the page root. */
export const THEME = [...LIGHT, ...DARK, "bg-background", "text-foreground"].join(" ");

/** The site's dot grid: a 0.75 px dot every 18 px on the page background. */
export const CHAT_BG = "bg-background bg-[radial-gradient(circle,var(--dot)_0_0.75px,transparent_1.15px)] bg-[length:18px_18px] bg-center";
