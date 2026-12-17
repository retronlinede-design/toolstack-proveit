import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  plugins: [react(), tailwindcss(), {
    name: "no-browser-persistence",
    generateBundle() {
      for (const id of this.getModuleIds()) {
        if (/[\\/]src[\\/](App\.jsx|db\.js|storage\.js|workspaceRepository\.js|.*rescueSnapshot.*\.js)$/.test(id)) this.error("Desktop case view must not include browser persistence: " + id);
      }
    },
  }],
  build: { outDir: "dist", emptyOutDir: true, modulePreload: { polyfill: false }, assetsInlineLimit: 0 },
});
