// Small pieces shared by the chat screen and the contact page.
import type { Sport } from "../src/booking";
import { initials } from "../src/format";
import { cn } from "@/lib/utils";

export function SportTag({ sport }: { sport: Sport }) {
  return (
    <span
      className={cn(
        "inline-block shrink-0 rounded-full px-1.5 py-px text-[11px] font-bold tracking-wide",
        sport === "ski" ? "bg-sky-500/15 text-sky-700 dark:text-sky-300" : "bg-violet-500/15 text-violet-700 dark:text-violet-300",
      )}
    >
      {sport === "ski" ? "SKI" : "SNB"}
    </span>
  );
}

export function SportTags({ sports }: { sports: Sport[] }) {
  return (
    <>
      {sports.map((s) => (
        <SportTag key={s} sport={s} />
      ))}
    </>
  );
}

/** Initials in a circle, or the WhatsApp photo when there is one. */
export function Avatar({ name, size = "md", src }: { name: string; size?: "sm" | "md" | "lg"; src?: string | null }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center overflow-hidden rounded-full bg-secondary font-semibold text-foreground",
        size === "sm" ? "size-9 text-[13px]" : size === "md" ? "size-10 text-sm" : "size-24 text-3xl",
      )}
    >
      {src ? <img src={src} alt="" className="size-full object-cover" /> : initials(name)}
    </span>
  );
}

export function ProblemDot() {
  return <span role="img" aria-label="Needs a look" title="Needs a look" className="size-2.5 shrink-0 rounded-full bg-amber-500" />;
}

/** The Agent's robot: a head with an antenna, two eyes and a mouth. */
export function RobotIcon({ className = "size-5" }: { className?: string }) {
  return (
    <svg aria-hidden data-icon="robot" viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="4" y="8" width="16" height="12" rx="3" />
      <path d="M12 8V4" />
      <circle cx="12" cy="3" r="1" />
      <path d="M2 13v3M22 13v3" />
      <circle cx="9" cy="13" r="1" fill="currentColor" />
      <circle cx="15" cy="13" r="1" fill="currentColor" />
      <path d="M9.5 17h5" />
    </svg>
  );
}
