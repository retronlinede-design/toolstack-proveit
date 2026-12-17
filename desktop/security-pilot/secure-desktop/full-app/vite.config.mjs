import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { requireSharedUtilities } from "../requireSharedUtilities.mjs";
import { desktopPlatform } from "./desktopPlatform.mjs";
const local = name => fileURLToPath(new URL(name, import.meta.url));
export default defineConfig({
  root: local("."), base: "./", publicDir: false,
  plugins: [react(), tailwindcss(), desktopPlatform({
    runtimePath:local("runtime.js"), repositoryPath:local("repository.js"), srcRoot:local("../../../../src/"),
  }), requireSharedUtilities()],
  build: { outDir: "dist", emptyOutDir: true, modulePreload: { polyfill: false }, assetsInlineLimit: 0 },
});
