import { defineConfig, devices } from "@playwright/test";
import { GOOGLE_E2E_APP_ORIGIN, GOOGLE_WEB_SERVER_ENV } from "./e2e-google/helpers/google-env";

// Dedicated synthetic-Google browser E2E lane. Physically isolated from the
// ordinary browser-e2e lane (mirrors playwright.payment.config.ts):
//   * testDir ./e2e-google (the ordinary config's testDir ./e2e never matches
//     these specs, so the fake-Google env can only ever be present here),
//   * its own webServer started with the server-only fake-Google markers + FAKE
//     Google OAuth client,
//   * reuseExistingServer:false so it never attaches to a non-fake dev server.
//
// Runs against a LOCAL Next production build + LOCAL Supabase only
// (e2e/helpers/local-env.ts hard-fails on any hosted URL). The fake-Google guard
// is fail-closed, so no real Google request can leave this lane. PORT: 3111 in CI
// (pinned by HONE_E2E_PORT) on its OWN runner; locally a per-worktree derived
// port (TEST-PORT-01). reuseExistingServer:false is unchanged.
export default defineConfig({
  // E2E SCHEMA PREFLIGHT. Refuses to run when the local Supabase stack's applied
  // migrations do not match the migrations THIS checkout defines. Every browser
  // lane reaches the same stack (local-env's endpoints are literals), so a
  // reset from another worktree's branch would otherwise let this lane test its
  // application against that branch's schema and report green.
  // One shared module, deliberately: see e2e/global-setup.ts.
  globalSetup: "./e2e/global-setup",
  // Re-checks at the END that the database is still the one the preflight
  // verified. The preflight is a snapshot; the stack is shared, so a reset
  // landing mid-run would otherwise produce a green run against a schema
  // this lane never verified.
  globalTeardown: "./e2e/global-teardown",
  testDir: "./e2e-google",
  timeout: 180_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  // includeRetries: a test that passed on retry reports only its passing attempt's time (the lane time budget reads it).
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }], ["junit", { outputFile: `junit-results/playwright-${process.pid}.xml`, includeProjectInTestName: true, includeRetries: true }]] : "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: GOOGLE_E2E_APP_ORIGIN,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npm run e2e:google-server",
    url: GOOGLE_E2E_APP_ORIGIN,
    env: GOOGLE_WEB_SERVER_ENV,
    reuseExistingServer: false,
    timeout: 300_000,
  },
});
