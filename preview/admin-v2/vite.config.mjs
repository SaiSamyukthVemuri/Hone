import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
export default defineConfig({
  root: here,
  base: "./",
  resolve: { alias: [
    { find: "next/navigation", replacement: path.join(here, "next-navigation.ts") },
    { find: "next/link", replacement: path.join(here, "next-link.tsx") },
    { find: "@", replacement: root },
  ] },
  oxc: { jsx: { runtime: "automatic" } },
  css: { postcss: path.join(root, "postcss.config.mjs") },
  define: { "process.env.NODE_ENV": JSON.stringify("production"), "process.env": "{}" },
  build: { emptyOutDir: true, cssCodeSplit: false, assetsInlineLimit: 100000000, modulePreload: false, rollupOptions: { output: { inlineDynamicImports: true } } },
});
