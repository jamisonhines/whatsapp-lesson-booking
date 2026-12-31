import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// "@/..." is the plugin root, as in tsconfig.json; the page tests import ui/ components.
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  // Each test starts with nothing in localStorage (the remembered last page).
  // Many files start git and Python: with a worker on every core they wait for each other and run into time limits.
  test: { setupFiles: ["./test/helpers/clear-storage.ts"], maxWorkers: "75%" },
});
