import { defineConfig, devices } from "@playwright/test";

import base from "./playwright.config";

// Constraint: local-only lane needing the proposed Books SQL; .local.ts keeps it out of browser-e2e.
export default defineConfig({
  ...base,
  testMatch: /books-acceptance\.local\.ts$/,
  projects: [
    { name: "books-desktop-chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "books-desktop-firefox", use: { ...devices["Desktop Firefox"], viewport: { width: 1280, height: 800 } } },
    { name: "books-ipad-webkit", use: { ...devices["iPad (gen 7)"], bypassCSP: true } },
    { name: "books-iphone-webkit", use: { ...devices["iPhone 13"], bypassCSP: true } },
  ],
});
