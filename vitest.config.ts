import { defineConfig } from "vitest/config";
import path from "node:path";
import { SMS_HASH_TEST_ENV } from "./tests/stubs/sms-hash-test-env";

// Minimal Vitest config introduced in PR #149.
//
// This is the floor of an automated test harness for Hone, not a full
// suite. Tests live alongside the code they exercise (`tests/`
// directory at the repo root). The harness focuses on:
//
//   * Pure helpers that can be exercised without a database or
//     a browser (e.g. filterFutureSlots, the submitted-start guard
//     logic, the cancellation-reason allowlist).
//   * Action-layer protection invariants we never want to lose
//     (e.g. raw DB error text MUST NOT leak from the public
//     reschedule actions).
//
// What this is NOT
// ----------------
// * Not an end-to-end browser test. Playwright / Cypress are not set
//   up; manual smoke remains the way we exercise the live system.
// * Not a database harness. DB-touching tests live in tests/db/ and
//   run through vitest.db.config.ts (`npm run test:db`, PR #220)
//   against a LOCAL Supabase stack only; they are excluded here so
//   the unit lane stays fast and Docker-free.
// * Not a coverage gate. The PR template's review checklist is the
//   gate; tests added here are spot checks, not a comprehensive
//   harness.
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
    // Synthetic keyed-hash keys for the SMS ledger (HON-93): without them every send/STOP path fails closed, by design.
    env: SMS_HASH_TEST_ENV,
    include: ["tests/**/*.test.ts"],
    exclude: ["node_modules/**", ".next/**", "tests/db/**"],
    pool: "forks",
    // HON-93: opens the fail-closed SMS studio allowlist for every suite except its own (see the file).
    setupFiles: ["./tests/setup/sms-studio-allowlist-open.ts", "./tests/setup/sms-studio-pause-open.ts", "./tests/setup/sms-studio-country-canada.ts", "./tests/setup/sms-twilio-accounts.ts", "./tests/setup/sms-texting-limits-open.ts", "./tests/setup/sms-allowlist-alarm-off.ts"],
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
