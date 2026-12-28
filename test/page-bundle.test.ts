// The page (app.tsx) is bundled for the browser, where Node built-ins (node:path, fs, os ...)
// do not exist: `bb plugin build` fails on the first one the page reaches. This bundles app.tsx
// the same way (platform browser, unused and type-only imports dropped) with rolldown, which vite
// already brings, and fails with the import chain of every Node built-in the page reaches.
// Packages (react, yaml, the bb SDK ...) are left out: bb provides or bundles them itself.
import { builtinModules } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown, type Plugin } from "rolldown";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BUILTINS = new Set(builtinModules);
const isBuiltin = (id: string) => id.startsWith("node:") || BUILTINS.has(id.split("/")[0]);
const isPackage = (id: string) => !id.startsWith(".") && !id.startsWith("/") && !id.startsWith("@/") && !id.startsWith("\0");

const ENTRY = join(ROOT, "app.tsx");

/** Every Node built-in app.tsx reaches, each as the chain of files from app.tsx to it, and the page's own files. */
async function nodeImportsOfPage(): Promise<{ found: string[]; files: string[] }> {
  const parent = new Map<string, string>();
  const found: string[] = [];
  const chain = (file: string): string[] => {
    const out = [relative(ROOT, file)];
    for (let at = parent.get(file); at !== undefined; at = parent.get(at)) out.unshift(relative(ROOT, at));
    return out;
  };
  const watch: Plugin = {
    name: "page-node-imports",
    async resolveId(source, importer) {
      if (importer === undefined) return null;
      if (isBuiltin(source)) {
        found.push([...chain(importer), source].join(" > "));
        return { id: source, external: true };
      }
      if (isPackage(source)) return { id: source, external: true };
      const asked = source.startsWith("@/") ? join(ROOT, source.slice(2)) : source;
      const resolved = await this.resolve(asked, importer, { skipSelf: true });
      if (resolved !== null && resolved.id !== ENTRY && !parent.has(resolved.id)) parent.set(resolved.id, importer);
      return resolved;
    },
  };
  const bundle = await rolldown({ input: ENTRY, cwd: ROOT, platform: "browser", plugins: [watch], logLevel: "silent" });
  await bundle.generate({ format: "esm" });
  await bundle.close();
  return { found, files: [...parent.keys()].map((file) => relative(ROOT, file)) };
}

describe("the page bundle", () => {
  it("reaches no Node built-in from app.tsx", async () => {
    const { found, files } = await nodeImportsOfPage();
    // The walk really reached the page's files (a bundler that never resolves would pass with none).
    expect(files).toContain(join("ui", "Overview.tsx"));
    expect(found).toEqual([]);
  }, 30_000);
});
