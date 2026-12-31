// A booking's steps, in two forms: the wide line under the header, and on a
// phone a pill of dots in the header that drops the steps as a list. Both are
// always drawn; the stylesheet shows the one that fits. A commission step is a
// square.
import type { StepItem } from "../src/board";
import { I } from "./icons";

const LINE: Record<StepItem["state"], string> = { done: "d", now: "now", todo: "" };
const DOT: Record<StepItem["state"], string> = { done: "d", now: "n", todo: "" };
const cls = (...names: string[]) => names.filter((n) => n !== "").join(" ");

/** The wide line: a dot, the step's name and a small word under it. */
export function Steps({ items }: { items: StepItem[] }) {
  return (
    <div className="sline navi">
      <div className="steps">
        <ol aria-label="Steps">
          {items.map((s) => (
            <li key={s.key} className={cls(LINE[s.state], s.kind === "commission" ? "cm" : "")} aria-current={s.state === "now" ? "step" : undefined}>
              <i aria-hidden />
              <b>{s.label}</b>
              {s.sub === "" ? null : <small className={s.tone}>{s.sub}</small>}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

/** The phone's pill: one dot per step and the total; open, the steps as a list, with `about` (who and what) over them. */
export function StepsPill({ items, total, about = "" }: { items: StepItem[]; total: string; about?: string }) {
  const done = items.filter((s) => s.state === "done").length;
  // Lessons show their time on the right (and who teaches under the date, when the step has both); the other steps say their word under the name.
  const right = (s: StepItem) => s.time === undefined && (s.kind === "step" || s.kind === "lesson");
  return (
    <details className="stp">
      <summary aria-label="Booking steps">
        {items.map((s) => (
          <span key={s.key} className={cls("md", DOT[s.state], s.kind === "commission" ? "c" : "")} />
        ))}
        <b className="pm">{total}</b>
        <I.down />
      </summary>
      <div className="stpp">
        <div className="top">
          <span>{about}</span>
          <span>{`${done} of ${items.length} done`}</span>
        </div>
        <div className="vsteps">
          {items.map((s) => (
            <div key={s.key} className={cls("vst", DOT[s.state], s.kind === "commission" ? "c" : "")}>
              <i aria-hidden />
              <span>
                <b>{s.label}</b>
                {right(s) || s.sub === "" ? null : <small className={s.tone}>{s.sub}</small>}
              </span>
              <span className="r">{s.time ?? (right(s) ? s.sub : "")}</span>
            </div>
          ))}
        </div>
      </div>
    </details>
  );
}
