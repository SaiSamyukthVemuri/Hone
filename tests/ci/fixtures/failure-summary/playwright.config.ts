import { defineConfig } from "@playwright/test";
import { withFailureSummary } from "../../../../e2e/reporters/with-failure-summary";

// No browser, app server or database: these cases only prove the summary against the real test runner.
export default withFailureSummary(defineConfig({
  testDir: ".",
  retries: 0,
  workers: 1,
  reporter: "list",
  projects: [{ name: "no-browser", use: { viewport: { width: 390, height: 844 } } }],
}));
