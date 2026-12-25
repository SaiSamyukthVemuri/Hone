import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
// A server action has no server here, so each one becomes a function that does nothing.
const noActions = { name: "no-server-actions", enforce: "pre", transform(code) {
  if (!/^\s*"use server"/.test(code)) return null;
  return [...code.matchAll(/export async function (\w+)/g)].map(([, name]) => `export async function ${name}() { return null; }`).join("\n");
} };
export default defineConfig({
  root: here,
  plugins: [noActions],
  base: "./",
  resolve: { alias: [
    { find: "next/navigation", replacement: path.join(here, "next-navigation.ts") },
    { find: "next/link", replacement: path.join(here, "next-link.tsx") },
    { find: "node:crypto", replacement: path.join(here, "node-crypto.ts") },
    { find: "@", replacement: root },
  ] },
  oxc: { jsx: { runtime: "automatic" } },
  css: { postcss: path.join(root, "postcss.config.mjs") },
  define: { "process.env.NODE_ENV": JSON.stringify("production"), "process.env": "{}" },
  build: { emptyOutDir: true, cssCodeSplit: false, assetsInlineLimit: 100000000, modulePreload: false, rollupOptions: { output: { inlineDynamicImports: true } } },
});
