import { defineConfig } from "vitest/config";
import { availableParallelism } from "node:os";
import path from "node:path";

const cpus = availableParallelism();

export default defineConfig({
  // The repo tsconfig sets `jsx: "preserve"` because the NEXT compiler owns the
  // JSX transform. Vitest reads that too, so importing a .tsx component into a
  // test fails to parse. Declaring the transform here (test harness only; the
  // Next build is untouched) lets a test render a component through
  // react-dom/server and assert on real OUTPUT instead of grepping its source.
  // Used by tests/app/reliability/authenticated-error-boundary.test.ts.
  //
  // `oxc`, not `esbuild`: Vite 8 transforms with oxc and IGNORES esbuild
  // options when both are present (it warns, then proceeds, so an esbuild entry
  // here would look configured while doing nothing).
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    exclude: ["node_modules/**", ".next/**", "tests/db/**"],
    pool: "forks",
    // Vitest already caps runs at four on up to five CPUs (CPUs minus one).
    // Respect watch mode's lower default of half the CPUs on six or seven.
    maxWorkers: process.env.CI || cpus <= 5 ? undefined : Math.min(4, Math.floor(cpus / 2)),
    // Each forked worker reuses the V8 bytecode earlier workers compiled for the
    // same dependency files (Node's compile cache), instead of compiling vitest,
    // react-dom, next, @sentry/nextjs and the rest again for every test file.
    // Pool, isolation and test selection are unchanged; see the preload's header.
    execArgv: ["--require", path.resolve(__dirname, "./tests/setup/node-compile-cache.cjs")],
    // CI also writes a JUnit report (per-test names and durations) for the timing record; which tests run is unchanged.
    reporters: process.env.CI ? ["default", "junit"] : "default",
    outputFile: { junit: "junit-results/vitest-unit.xml" },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./"),
      // Next's `server-only` marker is consumed at compile time by
      // the Next bundler. Vitest's Node loader doesn't ship it, so
      // we stub to a virtual empty module. The actual server-only
      // enforcement is provided by Next itself at build, NOT by
      // the test harness.
      "server-only": path.resolve(__dirname, "./tests/stubs/server-only.ts"),
    },
  },
});
