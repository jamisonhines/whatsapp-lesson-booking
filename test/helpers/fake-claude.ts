// A stand-in for the claude command: on its nth call (from 0) it prints outputs[n] and keeps what it
// was given on stdin as stdin-<n> beside it. A call with no output left exits 1, like a model error.
// `delays[n]`: seconds the nth call thinks before it answers.
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The path of the script, in a new folder under `root`. */
export function fakeClaude(root: string, outputs: string[], delays: number[] = []): string {
  const dir = mkdtempSync(join(root, "fake-claude-"));
  mkdirSync(dir, { recursive: true });
  outputs.forEach((out, n) => writeFileSync(join(dir, `out-${n}`), out));
  delays.forEach((seconds, n) => writeFileSync(join(dir, `delay-${n}`), String(seconds)));
  const bin = join(dir, "claude");
  writeFileSync(
    bin,
    `#!/bin/sh
dir='${dir}'
n=$(cat "$dir/count" 2>/dev/null || echo 0)
echo $((n + 1)) > "$dir/count"
cat > "$dir/stdin-$n"
[ -f "$dir/delay-$n" ] && sleep "$(cat "$dir/delay-$n")"
[ -f "$dir/out-$n" ] || exit 1
cat "$dir/out-$n"
`,
  );
  chmodSync(bin, 0o755);
  return bin;
}
