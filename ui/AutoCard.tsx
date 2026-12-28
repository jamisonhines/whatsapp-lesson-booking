// The Overview's Auto drafts card: what settings.md asks for and what is wrong with it, and the one
// button that starts the one-time study. The settings are changed in the file; nothing here turns
// auto drafts on or off.
import { useRef, useState } from "react";
import type { Rpc } from "../app";
import type { AutoStatus } from "../server";

const FILE_LABEL = { voice: "Voice", teaching: "Teaching", learned: "Learned" } as const;

export const STUDY_NOTE = "Samples of your messages go to the AI through your Claude Code sign-in; only your style comes back and is kept.";

export function AutoCard({ auto, rpc, report, refetch }: { auto: AutoStatus; rpc: Rpc; report: (cause: unknown) => void; refetch: () => void }) {
  // A file's problem line starts with its key; it shows under that file, the rest after the files.
  const of = (key: string) => auto.problems.filter((p) => p.startsWith(`${key} file `));
  const rest = auto.problems.filter((p) => !auto.files.some((f) => of(f.key).includes(p)));
  const busy = useRef(false);
  const [starting, setStarting] = useState(false);
  const study = auto.study;
  const studyLines = study === null ? [] : ((study.error ?? study.line)?.split("\n") ?? []);
  const runStudy = async () => {
    if (busy.current) return;
    busy.current = true;
    setStarting(true);
    try {
      await rpc.call("study_start", {});
      refetch();
    } catch (cause) {
      report(cause);
    } finally {
      busy.current = false;
      setStarting(false);
    }
  };
  return (
    <section className="card autoc" aria-label="Auto drafts">
      {!auto.present ? (
        <p>Auto drafts are off. See "Auto drafts and how they learn" in the README.</p>
      ) : (
        <>
          <p className="head">Auto drafts: {auto.on ? "on" : "off"}</p>
          {auto.on ? (
            <p>
              Drafts a reply {auto.quietMinutes} {auto.quietMinutes === 1 ? "minute" : "minutes"} after a client's last message.
            </p>
          ) : null}
          {auto.files.flatMap((f) => [
            <p key={f.key}>
              {FILE_LABEL[f.key]}: {f.path ?? "not set"}
            </p>,
            ...of(f.key).map((p) => <p key={p}>{p}</p>),
          ])}
          {rest.map((p) => (
            <p key={p}>{p}</p>
          ))}
          <p>Skip list: {auto.skip.length === 0 ? "none" : auto.skip.join(", ")}</p>
          <p>Last learning run: {auto.lastLearn ?? "not yet"}</p>
          {auto.paused === null ? null : <p>{auto.paused}</p>}
          <div className="study">
            <button type="button" className="b" disabled={starting || study?.running === true} onClick={() => void runStudy()}>
              Run study
            </button>
            <p>{STUDY_NOTE}</p>
            {studyLines.map((line, i) => (
              <p key={i}>{line}</p>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
