import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

// Constraint: use a fresh disposable stack because the shared decision journal is append-only.
const projects = base.projects?.filter((project) => project.name === "chromium");
if (projects?.length !== 1) throw new Error("Missing the guarded Chromium project");

if (!base.webServer || Array.isArray(base.webServer) || base.webServer.reuseExistingServer !== false) {
  throw new Error("Missing isolated local server");
}

export default defineConfig({
  ...base,
  webServer: {
    ...base.webServer,
    env: { ...base.webServer.env, HONE_E2E_US_SPONSORED_BOOKING: "synthetic" },
  },
  projects,
  testMatch: /us-sms-booking\.scenario\.ts$/,
  workers: 1,
  retries: 0,
});
