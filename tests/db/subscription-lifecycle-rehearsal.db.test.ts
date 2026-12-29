// The subscription lifecycle rehearsal on the real database commands. The scenario table, the fake Stripe and the walk are
// shared with tests/lib/subscriptions/lifecycle-rehearsal.test.ts; here the purchase, renewals, emails and studio live in
// the local Postgres, so row locks, the event ledger and the new-work lock are the shipped ones. Two deliveries run here:
// "repeated" includes everything "in order" does, and "out of order" is the harder of the two late ones.

import { afterAll, afterEach, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { closePool } from "./helpers/harness";
import { databaseSavesPolicyOf } from "./helpers/launch-day-policy";
import { databaseStore as store, leaveNoFrontDeskListing, putOffOtherEmails } from "./helpers/rehearsal-store";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { expectNothingNew, expectOnce, expectOneStudioAfterStartingAgain, expectOneStudioAfterTheCorrection, loadShippedCode, Rehearsal } from "../lib/subscriptions/rehearsal/rehearsal";
import { PLANS, SCENARIOS } from "../lib/subscriptions/rehearsal/scenarios";

describe("subscription lifecycle rehearsal on the real database", () => {
  afterAll(closePool);
  databaseSavesPolicyOf();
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

  it.each(PLANS)("%s: a first payment that Hone refused, sent again from Stripe after the correction, opens exactly one studio", async (plan) => {
    await expectOneStudioAfterTheCorrection(new Rehearsal(store, plan, "repeated"), plan);
  });

  it.each(PLANS)("%s: a first payment that was refused, refunded and canceled in Stripe lets the same buyer start again, once", async (plan) => {
    await expectOneStudioAfterStartingAgain(new Rehearsal(store, plan, "repeated"), plan);
  });

  describe.each(SCENARIOS)("$name", (scenario) => {
    it.each(PLANS)("%s, events repeated, then every old event once more", async (plan) => {
      const rehearsal = new Rehearsal(store, plan, "repeated");
      const outcome = await rehearsal.run(scenario.steps);
      expectOnce(outcome, scenario, plan, "repeated");
      await rehearsal.send(rehearsal.history);
      expectNothingNew(await rehearsal.outcome(), outcome);
    });

    it.each(PLANS)("%s with 13%% tax, events out of order", async (plan) => {
      expectOnce(await new Rehearsal(store, plan, "out of order", "13% tax").run(scenario.steps), scenario, plan, "out of order", "13% tax");
    });
  });
});
