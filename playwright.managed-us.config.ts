import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

// Constraint: use a fresh disposable stack because the shared decision journal is append-only.
const projects = base.projects?.filter((project) => project.name === "chromium");
if (projects?.length !== 1) throw new Error("Missing the guarded Chromium project");

export default defineConfig({
  ...base,
  projects,
  testMatch: /managed-us-texting\.scenario\.ts$/,
  workers: 1,
  retries: 0,
});
