import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { clientRecordedReceiptsEnabled } from "@/lib/billing/recorded-receipts-gate";

const SWITCH = "HONE_CLIENT_RECORDED_RECEIPTS_ENABLED";
afterEach(() => vi.unstubAllEnvs());

describe("clients get cash, e-transfer, other and waiver receipts only once an operator turns them on", () => {
  it.each([undefined, "", "false", "1", "on", "TRUE", " true"])("is off for %j, whatever the Stripe mode", (value) => {
    for (const key of ["sk_test_synthetic", "sk_live_synthetic", ""]) {
      vi.stubEnv("STRIPE_SECRET_KEY", key);
      vi.stubEnv(SWITCH, value);
      expect(clientRecordedReceiptsEnabled()).toBe(false);
    }
  });

  it("is on only for the exact value true", () => {
    vi.stubEnv(SWITCH, "true");
    expect(clientRecordedReceiptsEnabled()).toBe(true);
  });

  it("is listed as off by default in the environment reference", () => {
    const row = readFileSync("docs/10_DEPLOYMENT_AND_ENV.md", "utf8").split("\n").find((line) => line.startsWith(`| \`${SWITCH}\``));
    expect(row).toContain("**OFF by default (unset)**");
  });
});
