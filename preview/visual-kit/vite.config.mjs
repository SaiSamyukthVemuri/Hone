import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");

export default defineConfig({
  root: here,
  base: "./",
  resolve: { alias: { "@": root } },
  oxc: { jsx: { runtime: "automatic" } },
  css: { postcss: path.join(root, "postcss.config.mjs") },
  define: { "process.env.NODE_ENV": JSON.stringify("production"), "process.env": "{}" },
  build: { outDir: path.join(here, "dist"), emptyOutDir: true, cssCodeSplit: false, assetsInlineLimit: 100000000, modulePreload: false, rollupOptions: { output: { inlineDynamicImports: true } } },
});
