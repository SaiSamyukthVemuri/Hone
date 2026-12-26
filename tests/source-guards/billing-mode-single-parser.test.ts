import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { billingMode } from "@/lib/subscriptions/billing-mode";

const ROOT = path.resolve(__dirname, "../..");
const SCOPE = ["lib/subscriptions", "app/api/billing", "app/(app)/settings/subscription", "app/signup", "app/pricing", "scripts/billing"];
const PARSER = "lib/subscriptions/billing-mode.ts";
const SCRIPT_COPY = "scripts/billing/resolve-held-signup.mjs";
const KEY_PREFIX = /\b(?:sk|rk)_(?:live|test)_|(?:sk\|rk|rk\|sk)\)_/;

function files(dir: string): string[] {
  const abs = path.join(ROOT, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs).flatMap((name) => {
    const rel = path.join(dir, name);
    return statSync(path.join(ROOT, rel)).isDirectory() ? files(rel) : /\.(ts|tsx|mjs|js)$/.test(name) ? [rel] : [];
  });
}

describe("HON-249: subscription billing reads the key's mode in one place", () => {
  it("no subscription-billing file parses a Stripe key prefix except billing-mode.ts and the held-purchase script's copy", () => {
    const offenders = SCOPE.flatMap(files).filter((f) => f !== PARSER && f !== SCRIPT_COPY && KEY_PREFIX.test(readFileSync(path.join(ROOT, f), "utf8")));
    expect(offenders).toEqual([]);
  });
  it("the guard sees a prefix literal when one is present", () => {
    expect(KEY_PREFIX.test('key.startsWith("sk_live_")')).toBe(true);
    expect(KEY_PREFIX.test("/^(sk|rk)_live_/")).toBe(true);
    expect(KEY_PREFIX.test("/^(?:sk|rk)_(test|live)_/")).toBe(true);
    expect(KEY_PREFIX.test("billingMode(env)")).toBe(false);
  });
  it.runIf(existsSync(path.join(ROOT, SCRIPT_COPY)))("the held-purchase script's copy decides exactly as billing-mode.ts", async () => {
    // @ts-expect-error plain .mjs utility without type declarations
    const { billingLivemodeFromKey } = await import("../../scripts/billing/resolve-held-signup.mjs");
    for (const key of ["sk_test_x", "sk_live_x", "rk_test_x", "rk_live_x", "pk_live_x", "sk_x", "", undefined, " sk_live_x", "SK_LIVE_x"]) {
      let app: boolean | "refused";
      try {
        app = billingMode({ HONE_BILLING_STRIPE_SECRET_KEY: key }) === "live";
      } catch {
        app = "refused";
      }
      let script: boolean | "refused";
      try {
        script = billingLivemodeFromKey(key);
      } catch {
        script = "refused";
      }
      expect(script, String(key)).toBe(app);
    }
  });
});
