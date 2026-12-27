// The days saved with a purchase, a restart and a plan change, through the shipped code, its own client and PostgREST. The database keeps
// the functions of 0596 and 0664 here: no helper sets a day, so a fault in the header rule shows as a purchase that is refused.

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { CURRENT_POLICY_HEADERS } from "@/lib/legal/policy-acceptance";
import { POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { CHARGE_CONSENT_VERSION, PLAN_CHANGE_CONSENT_VERSION, recordCheckoutConsents } from "@/lib/subscriptions/charge-consent";
import type { ConsentRows } from "@/lib/subscriptions/policy-consent";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { adminQuery, closePool, verifyAuthUser } from "./helpers/harness";
import { databaseStore, leaveNoFrontDeskListing, putOffOtherEmails } from "./helpers/rehearsal-store";
import { loadShippedCode, Rehearsal } from "../lib/subscriptions/rehearsal/rehearsal";

let buyer = "";
const store = { ...databaseStore, newOwner: async () => { const owner = await databaseStore.newOwner(); buyer = owner.id; return owner; } };
const saved = async (user: string) => (await adminQuery(
  "select kind, text_version, request_id is not null as later from public.hone_checkout_consents where user_id=$1 order by later, kind, text_version", [user])).rows;
const agreed = (later: boolean) => [
  { kind: "privacy", text_version: PRIVACY_PUBLISHED_ON, later },
  { kind: "recurring_charge", text_version: CHARGE_CONSENT_VERSION, later },
  { kind: "terms", text_version: POLICY_PUBLISHED_ON, later },
];

describe("the policy days the application saves", () => {
  afterAll(closePool);
  beforeAll(async () => {
    await putOffOtherEmails();
    await loadShippedCode();
  }, 60_000);
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", E2E_SUPABASE_URL);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", E2E_SERVICE_ROLE_KEY);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await leaveNoFrontDeskListing();
  });

  it("a first purchase saves the day of each page", async () => {
    const outcome = await new Rehearsal(store, "solo", "in order").run(["signs up and pays"]);
    expect(outcome.ending).toMatchObject({ plan: "solo", status: "active" });
    expect(await saved(buyer)).toEqual(agreed(false));
  });

  it("a restart saves them again beside the first ones", async () => {
    const outcome = await new Rehearsal(store, "solo", "in order").run(["signs up and pays", "cancels", "paid period ends", "comes back and pays"]);
    expect(outcome.ending).toMatchObject({ plan: "solo", status: "active" });
    expect(await saved(buyer)).toEqual([...agreed(false), ...agreed(true)]);
  });

  it("a plan change goes through and saves its own charge consent", async () => {
    const outcome = await new Rehearsal(store, "solo", "in order").run(["signs up and pays", "changes plan", "renews"]);
    expect(outcome.ending).toMatchObject({ plan: "studio", status: "active" });
    expect(await saved(buyer)).toEqual([...agreed(false), { kind: "recurring_charge", text_version: PLAN_CHANGE_CONSENT_VERSION, later: true }]);
  });

  it("the version before, without the header, saves the day of the Terms, and this version then adds its own for the same buyer", async () => {
    const user = randomUUID();
    await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
    await verifyAuthUser(user);
    const attempt = (await adminQuery("select public.claim_hone_signup($1,'solo','Example studio','Test owner','US') as a", [user])).rows[0].a.id as string;
    const before = createAdminClient(), now = createAdminClient(CURRENT_POLICY_HEADERS);
    const { data, error } = await before.rpc("record_hone_checkout_consents", {
      p_attempt: attempt, p_user: user, p_restart: null, p_plan: "solo", p_price_minor: 4900, p_price_currency: "usd", p_charge_version: CHARGE_CONSENT_VERSION, p_charge_text: "words",
    });
    expect({ data, error }).toEqual({ data: true, error: null });
    const earlier = { kind: "privacy", text_version: POLICY_PUBLISHED_ON, later: false };
    const [, charge, terms] = agreed(false);
    expect(await saved(user)).toEqual([earlier, charge, terms]);
    await recordCheckoutConsents(now as unknown as Parameters<typeof recordCheckoutConsents>[0] & ConsentRows, { attempt, user, plan: "solo" });
    expect(await saved(user)).toEqual([earlier, ...agreed(false)]);
  });
});
