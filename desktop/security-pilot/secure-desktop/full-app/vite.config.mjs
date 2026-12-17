import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { requireSharedUtilities } from "../requireSharedUtilities.mjs";
const local = name => fileURLToPath(new URL(name, import.meta.url));
export default defineConfig({
  root: local("."), base: "./", publicDir: false,
  plugins: [react(), tailwindcss(), {
    name: "encrypted-desktop-platform",
    enforce: "pre",
    resolveId(source, importer) {
      // Only replace the explicit application platform ports, never
      // genuine domain modules or native browser APIs at runtime.
      if (importer && /[\\/]src[\\/]/.test(importer)) {
        if (/(^|\/)workspaceRepository\.js$/.test(source)) return local("repository.js");
        if (/(^|\/)platform\/runtime\.js$/.test(source) || importer.replaceAll("\\","/").endsWith("/src/platform/runtime.js")) return local("runtime.js");
      }
    },
    generateBundle() {
      for (const id of this.getModuleIds()) {
        const path = id.replaceAll("\\","/");
        if (/\/src\/(db\.js|storage\.js|workspaceRepository\.js|platform\/runtime\.js)$/.test(path) || path.includes("/node_modules/idb/")) this.error("Browser persistence entered desktop bundle: " + id);
      }
    },
  }, requireSharedUtilities()],
  build: { outDir: "dist", emptyOutDir: true, modulePreload: { polyfill: false }, assetsInlineLimit: 0 },
});
