// Where the plugin's own folders are (template/, dispatch-workspace/), however it was installed.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * One of the plugin's folders, or null when it isn't there; `proof` is a file it must hold. This file
 * runs as src/plugin-folder.ts (a path install loads the TypeScript) or inside dist/server.js (an
 * install from a Git address, which bb checks out whole and then builds): the plugin's folder is one
 * up from either.
 */
export function pluginPart(folder: string, proof: string): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const base of [join(here, ".."), here]) {
    const d = join(base, folder);
    if (existsSync(join(d, proof))) return d;
  }
  return null;
}
