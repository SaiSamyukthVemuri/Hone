import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// Hone subscriptions are USD for Canadian and US studios alike, and every subscription price or invoice amount an
// owner sees says "USD". Prices come from planPriceLabel() and amounts from subscriptionMoney() in lib/subscriptions/plans.ts, so
// no owner-facing file builds a price inline, prefixes "US$" or formats currency with Intl on its own.
const ROOT = path.resolve(__dirname, "../..");

const DIRS = ["app/signup", "app/(auth)/no-access", "app/(app)/settings/subscription"];
const FILES = [
  "lib/subscriptions/notice-email.ts",
  "lib/subscriptions/paid-studio-alert.ts",
  "lib/email/templates/studio-welcome.ts",
  "components/billing/studio-country-choice.tsx",
  "components/billing/plan-choice.tsx",
  "components/billing/charge-consent.tsx",
  "lib/subscriptions/charge-consent.ts",
];
const listed = execFileSync("git", ["ls-files", ...DIRS], { cwd: ROOT, encoding: "utf8" })
  .split("\n")
  .filter((f) => /\.tsx?$/.test(f));
const scanned = [...listed, ...FILES];

const INLINE = [
  { name: "a US$ prefix", pattern: /US\$/ },
  { name: "a price built from unitAmount", pattern: /unitAmount\s*\/\s*100/ },
  { name: "its own Intl currency format", pattern: /style:\s*["']currency["']/ },
];

describe("owner-facing subscription prices say USD through one formatter", () => {
  it("scans every owner-facing subscription surface", () => {
    for (const dir of DIRS) expect(listed.some((f) => f.startsWith(dir + "/")), dir).toBe(true);
    for (const file of FILES) expect(existsSync(path.join(ROOT, file)), file).toBe(true);
  });

  for (const file of scanned) {
    it(`${file} builds no subscription price inline`, () => {
      const src = readFileSync(path.join(ROOT, file), "utf8");
      for (const { name, pattern } of INLINE) expect(src, `${file} uses ${name}`).not.toMatch(pattern);
    });
  }

  it("every surface that shows a plan price or invoice amount uses the shared formatter", () => {
    const uses: Record<string, string> = {
      "app/signup/SignupForm.tsx": "planPriceLabel(",
      "app/signup/ExistingStudioChoice.tsx": "planPriceLabel(",
      "components/billing/plan-choice.tsx": "planPriceLabel(",
      "lib/subscriptions/charge-consent.ts": "planAmountLabel(",
      "app/(app)/settings/subscription/page.tsx": "planPriceLabel(",
      "app/(app)/settings/subscription/subscription-controls.tsx": "planPriceLabel(",
      "app/(app)/settings/subscription/invoice-history.tsx": "subscriptionMoney(",
      "lib/subscriptions/notice-email.ts": "subscriptionMoney(",
      "lib/subscriptions/paid-studio-alert.ts": "subscriptionMoney(",
      "lib/email/templates/studio-welcome.ts": "planPriceLabel(",
    };
    for (const [file, call] of Object.entries(uses)) {
      expect(readFileSync(path.join(ROOT, file), "utf8"), file).toContain(call);
    }
  });
});
