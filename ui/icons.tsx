// The page's own icons, as inline SVG: back, search, plus and bot are the Leads
// page's paths, the rest are the approved mockup's. Inside the page,
// `.lessons svg.i` in ui/style.ts draws them.
const i = (paths: React.ReactNode) => () => (
  <svg className="i" viewBox="0 0 24 24" aria-hidden>
    {paths}
  </svg>
);

const snow = <path d="M12 2v20M2 12h20M4.9 4.9l14.2 14.2M19.1 4.9 4.9 19.1" />;

type Name = "back" | "search" | "plus" | "bot" | "down" | "user" | "cal" | "pen" | "copy" | "ext" | "sync" | "x" | "snow" | "pers" | "bell";

export const I: Record<Name, () => React.JSX.Element> = {
  back: i(<path d="M20 12H5M11 5l-7 7 7 7" />),
  search: i(
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </>,
  ),
  plus: i(<path d="M12 5v14M5 12h14" />),
  bot: i(
    <>
      <rect x="4" y="8" width="16" height="12" rx="2" />
      <path d="M12 8V4M9 13v2M15 13v2" />
    </>,
  ),
  down: i(<path d="m6 9 6 6 6-6" />),
  user: i(
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </>,
  ),
  cal: i(
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 3v4M16 3v4" />
    </>,
  ),
  pen: i(
    <>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
    </>,
  ),
  copy: i(
    <>
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </>,
  ),
  ext: i(<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />),
  sync: i(<path d="M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M3 21v-5h5" />),
  x: i(<path d="M18 6 6 18M6 6l12 12" />),
  snow: i(snow),
  bell: i(<path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 8 2.5 8h-17S6 15 6 9M10 20.5a2.2 2.2 0 0 0 4 0" />),
  /** A filled person: one per person on a closed lesson card. */
  pers: i(
    <>
      <circle cx="12" cy="8" r="4" fill="currentColor" stroke="none" />
      <path d="M4 21a8 8 0 0 1 16 0z" fill="currentColor" stroke="none" />
    </>,
  ),
};

/** The rail icon. bb draws it outside the page, so it carries its own stroke. */
export function SnowflakeIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {snow}
    </svg>
  );
}

/** The back arrow of the right side; CSS shows it only when one pane fits. */
export function BackArrow({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="ib back" aria-label="Back" onClick={onClick}>
      <I.back />
    </button>
  );
}
