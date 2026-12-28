// The Overview's Auto drafts card: what settings.md asks for and what is wrong with it. Read only:
// the settings are changed in the file, and nothing here starts or stops anything.
import type { AutoStatus } from "../server";

const FILE_LABEL = { voice: "Voice", teaching: "Teaching", learned: "Learned" } as const;

export function AutoCard({ auto }: { auto: AutoStatus }) {
  // A file's problem line starts with its key; it shows under that file, the rest after the files.
  const of = (key: string) => auto.problems.filter((p) => p.startsWith(`${key} file `));
  const rest = auto.problems.filter((p) => !auto.files.some((f) => of(f.key).includes(p)));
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
        </>
      )}
    </section>
  );
}
