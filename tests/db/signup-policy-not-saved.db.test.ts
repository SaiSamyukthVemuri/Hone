// Between the deployment with the new Terms and 0596 the database still names the earlier version. Then nobody can buy:
// no page opens at Stripe and nothing is charged. After 0596 the same buyer pays once.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POLICY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { closePool } from "./helpers/harness";
import { databaseSavesPolicyOf, setPolicyVersion } from "./helpers/launch-day-policy";
import { EARLIER } from "./helpers/policy-version-sql";
import { databaseStore, leaveNoFrontDeskListing, putOffOtherEmails } from "./helpers/rehearsal-store";
import { loadShippedCode, Rehearsal } from "../lib/subscriptions/rehearsal/rehearsal";

describe("a purchase while the database names the earlier Terms", () => {
  afterAll(closePool);
  databaseSavesPolicyOf(EARLIER);
  beforeAll(async () => {
    await putOffOtherEmails();
    await loadShippedCode();
  }, 60_000);
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", E2E_SUPABASE_URL);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", E2E_SERVICE_ROLE_KEY);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await leaveNoFrontDeskListing();
  });

  it.each(["solo", "studio"] as const)("%s: is refused and nothing is charged; after 0596 the same buyer pays once", async (plan) => {
    const r = new Rehearsal(databaseStore, plan, "in order");
    await r.meet();
    for (let press = 0; press < 2; press++) expect(await r.pressOnce()).toContain("checkout-terms");
    expect({ pages: r.stripe.sessions.size, subscriptions: r.stripe.subscriptions.size, charges: r.stripe.charges.length })
      .toEqual({ pages: 0, subscriptions: 0, charges: 0 });

    await setPolicyVersion(POLICY_PUBLISHED_ON);
    try {
      await r.payAndTell(await r.pressOnce());
      expect({ subscriptions: r.stripe.subscriptions.size, charges: r.stripe.charges.length }).toEqual({ subscriptions: 1, charges: 1 });
    } finally {
      await setPolicyVersion(EARLIER);
    }
  });
});
