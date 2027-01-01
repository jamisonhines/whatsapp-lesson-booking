// The page before Lessons is set up: what to paste into a bb chat, where an AI does the rest
// (skills/lessons-setup/).
import { SETUP_MESSAGE } from "../src/setup-words";
import { useCopy } from "./CalendarButtons";
import { I } from "./icons";

export function SetUp() {
  const [copy, write] = useCopy();
  return (
    <section className="card setup" aria-label="Set up Lessons">
      <p>Lessons isn't set up yet. Paste this into a bb chat:</p>
      <p>
        <b>{SETUP_MESSAGE}</b>
      </p>
      <button type="button" className="b go" onClick={() => void write(SETUP_MESSAGE)}>
        <I.copy />
        <span aria-live="polite">{copy === "copied" ? "Copied" : copy === "failed" ? "Couldn't copy" : "Copy"}</span>
      </button>
    </section>
  );
}
