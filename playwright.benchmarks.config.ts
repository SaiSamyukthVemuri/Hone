import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";

const server = base.webServer;
if (!server || Array.isArray(server)) throw new Error("Expected Hone’s isolated local web server");

export default defineConfig({
  ...base,
  testMatch: /monthly-benchmarks\.acceptance\.ts$/,
  workers: 1,
  webServer: { ...server, env: { ...server.env, HONE_BENCHMARKS_ENABLED: "true" } },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
  ],
});
