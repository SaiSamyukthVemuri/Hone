import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const fake = (name) => path.join(here, "fakes", name);

const FAKES = {
  "server-only": fake("empty.ts"),
  "next/link": fake("next-link.tsx"),
  "next/navigation": fake("next-navigation.ts"),
  "next/dynamic": fake("next-dynamic.tsx"),
  "next/server": fake("next-server.ts"),
  "next/cache": fake("next-server.ts"),
  "next/headers": fake("next-server.ts"),
  "@sentry/nextjs": fake("empty.ts"),
};

const DATA_MODULES = [
  "lib/supabase/queries.ts",
  "lib/booking/queries.ts",
  "lib/supabase/server.ts",
  "lib/calendar/rebook-source.ts",
  "lib/observability/perf-timing.ts",
  "lib/appointments/review-link.ts",
  "lib/calendar/change-fingerprint.ts",
  "app/(app)/calendar/load-dashboard-rebook.ts",
].map((name) => path.join(root, name));

function previewStandIns() {
  return {
    name: "preview-stand-ins",
    enforce: "pre",
    resolveId(source) {
      return FAKES[source] ?? null;
    },
    load(id) {
      const file = id.split("?")[0];
      if (!file.startsWith(root) || file.includes("node_modules") || !/\.tsx?$/.test(file)) return null;
      if (DATA_MODULES.includes(file)) return `export * from ${JSON.stringify(fake("data.ts"))};`;
      const code = readFileSync(file, "utf8");
      if (!/^\s*(?:\/\/[^\n]*\n\s*)*["']use server["']/.test(code)) return null;
      const names = [...code.matchAll(/^export\s+(?:async\s+)?(?:function|const)\s+(\w+)/gm)].map((m) => m[1]);
      return names.map((n) => `export const ${n} = (...a) => globalThis.__previewAction("${n}", a);`).join("\n");
    },
  };
}

export default defineConfig({
  root: here,
  base: "./",
  plugins: [previewStandIns()],
  resolve: { alias: { "@": root } },
  oxc: { jsx: { runtime: "automatic" } },
  css: { postcss: path.join(root, "postcss.config.mjs") },
  define: { "process.env.NODE_ENV": JSON.stringify("production"), "process.env": "{}" },
  build: { outDir: path.join(here, "dist"), emptyOutDir: true, cssCodeSplit: false, assetsInlineLimit: 100000000, modulePreload: false, rollupOptions: { output: { inlineDynamicImports: true } } },
});
