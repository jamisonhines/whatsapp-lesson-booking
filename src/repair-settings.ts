// settings.md's `repair.on`, read by the watchdog itself while the plugin is down. Node-only, so not the plugin's own
// reader (src/settings.ts, which needs a YAML package); a test keeps the two equal. It reads the plain forms of the
// block; null is "can't tell", and the last config the plugin wrote counts then.
import { readFile } from "node:fs/promises";

type Value = { kind: "none" } | { kind: "bare" | "quoted"; text: string } | { kind: "unknown" };

/** What stands after a key's colon: nothing, words, words in quotes, or a form this does not read. */
function value(raw: string): Value {
  const text = raw.trim();
  const quoted = /^(?:"([^"\\]*)"|'([^']*)')(?:\s+#.*)?$/.exec(text);
  if (quoted !== null) return { kind: "quoted", text: quoted[1] ?? quoted[2] };
  const bare = text.replace(/(^|\s)#.*$/, "").trim();
  if (/^(|~|null|Null|NULL)$/.test(bare)) return { kind: "none" };
  return /^["'&*!|>[{%@`]/.test(bare) ? { kind: "unknown" } : { kind: "bare", text: bare };
}

const path = (v: Value) => v.kind !== "unknown" && v.kind !== "none" && /^(~\/|\/)/.test(v.text.trim()) && !/["'`$\\\r\n]/.test(v.text);
/** What each setting may be; one that is something else turns repair off (src/settings.ts). */
const GOOD: Record<string, (v: Value) => boolean> = {
  repo: path,
  scan: path,
  per_day: (v) => v.kind === "bare" && /^[123]$/.test(v.text),
  tell: (v) => (v.kind === "bare" || v.kind === "quoted") && (v.text === "push" || v.text === "notices"),
};

/** `key: value` lines of one block, or null when one of them is in another form. */
function fields(lines: string[]): [string, Value][] | null {
  const out: [string, Value][] = [];
  const indent = /^ */.exec(lines[0] ?? "")![0];
  let plain = true;
  for (const line of lines) {
    const m = /^( *)([A-Za-z_]+)\s*:(?:\s+(.*))?$/.exec(line);
    if (m === null || m[1] !== indent) plain = false;
    else out.push([m[2], value(m[3] ?? "")]);
  }
  // Its own `on` still says off, whatever the rest of it is.
  return plain ? out : out.some(([key, v]) => key === "on" && !isTrue(v) && v.kind !== "unknown") ? [["on", { kind: "none" }]] : null;
}
const isTrue = (v: Value) => v.kind === "bare" && /^(true|True|TRUE)$/.test(v.text);

/** Whether settings.md turns repair on, as src/settings.ts reads it; null when this can't tell. */
export function repairOn(md: string): boolean | null {
  const text = md.replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) return false;
  const front = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)?.[1];
  if (front === undefined) return null;
  const all = front.split("\n").filter((l) => !/^\s*(#.*)?$/.test(l));
  const at = all.findIndex((l) => /^repair\s*:/.test(l));
  if (at === -1) return /^["']repair["']\s*:/m.test(front) ? null : false;
  const rest = all.slice(at + 1);
  const next = rest.findIndex((l) => !l.startsWith(" "));
  const inside = next === -1 ? rest : rest.slice(0, next);
  const head = all[at].replace(/^repair\s*:/, "").trim();
  const flow = /^\{([^{}[\]"']*)\}(?:\s+#.*)?$/.exec(head);
  const own = value(head);
  if (flow === null && own.kind === "unknown") return null;
  // A word where the block should be, a list, or nothing at all.
  if (flow === null && own.kind !== "none") return false;
  if (flow === null && (inside.length === 0 || /^ *- /.test(inside[0]))) return false;
  const found = fields(flow === null ? inside : flow[1].split(",").map((part) => part.trim()));
  if (found === null) return null;
  const names = found.map(([key]) => key);
  if (new Set(names).size < names.length) return false;
  const got = new Map(found);
  const on = got.get("on");
  if (on?.kind === "unknown") return null;
  if (on === undefined || !isTrue(on) || (got.get("repo") ?? { kind: "none" }).kind === "none") return false;
  let known = true;
  for (const [key, v] of found) {
    if (v.kind === "none" || !Object.hasOwn(GOOD, key)) continue;
    if (v.kind === "unknown") known = false;
    else if (!GOOD[key](v)) return false;
  }
  return known ? true : null;
}

/** The same from the file; null when it can't be read. */
export async function readRepairOn(file: string | null): Promise<boolean | null> {
  if (file === null) return null;
  try {
    return repairOn(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}
