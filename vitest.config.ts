import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// "@/..." is the plugin root, as in tsconfig.json; the page tests import ui/ components.
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  // Each test starts with nothing in localStorage (the remembered last page).
  test: { setupFiles: ["./test/helpers/clear-storage.ts"] },
});
