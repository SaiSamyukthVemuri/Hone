import Stripe from "stripe";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/stripe/webhook/route";

const secret = "whsec_synthetic_faults";
const retrieve = vi.fn();
const connected = vi.fn();
const alerts = vi.fn();
const admin = vi.fn();

vi.mock("@/lib/stripe/server", () => ({
  getStripe: () => ({ webhooks: Stripe.webhooks, accounts: { retrieve } }),
  inferStripeLivemode: () => false,
}));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: (event: unknown) => connected(event) }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: (input: unknown) => alerts(input) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => admin() }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function scenario(seed: number) {
  vi.setSystemTime(Date.UTC(2026, 0, 1) + seed * 1000);
  const account = `acct_${seed}`;
  const studio = `studio_${seed}`;
  const event = (name: string, type: string, object: unknown) => ({
    id: `evt_${seed}_${name}`, type, object: "event", created: Date.now() / 1000,
    account, livemode: false, data: { object },
  });
  const deliver = async (e: ReturnType<typeof event>) => {
    const payload = JSON.stringify(e);
    const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret });
    return POST(new Request("https://example.test/api/stripe/webhook", {
      method: "POST", body: payload, headers: { "stripe-signature": signature },
    }));
  };

  const settings = { studio_id: studio, stripe_account_id: account, stripe_livemode: false,
    stripe_platform: "CA", stripe_onboarding_completed_at: null as string | null };
  const payment = { id: `attempt_${seed}`, ...settings, status: "succeeded", amount_cents: 1500, currency: "cad",
    stripe_payment_intent_id: `pi_${seed}`, stripe_charge_id: `ch_${seed}`, stripe_customer_id: `cus_${seed}` };
  const progress = new Map<string, "processing" | "processed">();
  const changes: string[] = [];
  const observations: Array<{ id: string; created: number; status: string }> = [];
  let refund: { status: string; created: number } | undefined;
  admin.mockReturnValue({
    from(table: string) {
      const row = table === "studio_payment_settings" ? settings : table === "payment_charge_attempts" ? payment : null;
      if (!row) throw new Error(table);
      let match = true;
      return {
        select() { return this; },
        eq(key: string, value: unknown) { match &&= Reflect.get(row, key) === value; return this; },
        async maybeSingle() { return { data: match ? { ...row } : null, error: null }; },
      };
    },
    async rpc(name: string, args: Record<string, unknown>) {
      const id = String(args.p_event_id);
      switch (name) {
        case "claim_stripe_event":
          if (progress.get(id) === "processed") return { data: [{ already_processed: true }] };
          if (progress.has(id)) return { data: [{ currently_processing_elsewhere: true }] };
          progress.set(id, "processing");
          return { data: [{ claimed_by_this_request: true, claim_token: id }] };
        case "mark_stripe_event_processed":
        case "release_stripe_event_claim_with_error":
          if (progress.get(id) !== "processing" || args.p_claim_token !== id) throw new Error("claim lost");
          if (name === "mark_stripe_event_processed") progress.set(id, "processed");
          else progress.delete(id);
          return { error: null };
        case "sync_studio_account_status": {
          const status = String(args.p_status);
          if (changes.at(-1) !== status) changes.push(status);
          if (typeof args.p_onboarding_completed_at === "string") settings.stripe_onboarding_completed_at = args.p_onboarding_completed_at;
          return { error: null };
        }
        case "record_stripe_account_jurisdiction":
          return { data: [{ out_result: "recorded", out_matches: true }] };
        case "reconcile_bound_payment_event": {
          const evidence = args.p_object as { refund_status: string; event_created: number };
          const next = { created: evidence.event_created, status: evidence.refund_status };
          observations.push({ id, ...next });
          // The locked refund command compares the original Stripe timestamps (migration 0240).
          if (refund && refund.created > next.created) return { data: [{ result: "stale_observation" }] };
          refund = next;
          changes.push(next.status);
          return { data: [{ result: next.status === "canceled" ? "refund_failed" : "refund_pending" }] };
        }
        default: throw new Error(name);
      }
    },
  });
  return { event, deliver, account, payment, progress, changes, observations, settings };
}

const accountObject = (id: string, enabled: boolean) => ({
  id, object: "account", country: "CA", charges_enabled: enabled, payouts_enabled: enabled,
  requirements: { currently_due: enabled ? [] : ["verification"] },
});

it("[seed 1101] an hour-late enable event cannot reopen a disabled account", async () => {
  const { event, deliver, account, progress, changes, settings } = scenario(1101);
  const lost = event("enabled", "account.updated", accountObject(account, true));
  vi.setSystemTime(Date.now() + 3_600_000);
  retrieve.mockResolvedValue(accountObject(account, false));
  expect(progress.size).toBe(0);
  expect((await deliver(lost)).status).toBe(200);
  expect(await (await deliver(lost)).json()).toMatchObject({ alreadyProcessed: true });
  expect(changes).toEqual(["restricted"]);
  expect(settings.stripe_onboarding_completed_at).toBeNull();
  expect(progress).toEqual(new Map([[lost.id, "processed"]]));
  expect(connected).not.toHaveBeenCalled();
  expect(alerts).not.toHaveBeenCalled();
});

it("[seed 1102] cancellation arriving before refund.created stays terminal after redelivery", async () => {
  const { event, deliver, payment, progress, changes, observations } = scenario(1102);
  const refund = { id: "re_1102", object: "refund", charge: payment.stripe_charge_id,
    payment_intent: payment.stripe_payment_intent_id, amount: payment.amount_cents, currency: payment.currency };
  const created = event("created", "refund.created", { ...refund, status: "pending" });
  vi.setSystemTime(Date.now() + 5000);
  const canceled = event("canceled", "refund.updated", { ...refund, status: "canceled" });
  for (const e of [canceled, created, canceled, created]) expect((await deliver(e)).status).toBe(200);
  expect(observations).toEqual([
    { id: canceled.id, created: canceled.created, status: "canceled" },
    { id: created.id, created: created.created, status: "pending" },
  ]);
  expect(changes).toEqual(["canceled"]);
  expect(progress).toEqual(new Map([[canceled.id, "processed"], [created.id, "processed"]]));
  expect(alerts).not.toHaveBeenCalled();
});

it("[seed 1103] an older account snapshot cannot undo activation or repeat the connected event", async () => {
  const { event, deliver, account, progress, changes, settings } = scenario(1103);
  const old = event("old", "account.updated", accountObject(account, false));
  vi.setSystemTime(Date.now() + 5000);
  const current = event("current", "account.updated", accountObject(account, true));
  retrieve.mockResolvedValue(current.data.object);
  expect((await deliver(current)).status).toBe(200);
  const activated = new Date().toISOString();
  vi.setSystemTime(Date.now() + 3_600_000);
  expect((await deliver(old)).status).toBe(200);
  expect(changes).toEqual(["enabled"]);
  expect(settings.stripe_onboarding_completed_at).toBe(activated);
  expect(progress).toEqual(new Map([[current.id, "processed"], [old.id, "processed"]]));
  expect(connected).not.toHaveBeenCalled();
  expect(alerts).not.toHaveBeenCalled();
});

it("[seed 1104] an unavailable account read releases the claim and lets a retry converge", async () => {
  const { event, deliver, account, progress, changes } = scenario(1104);
  const old = event("old", "account.updated", accountObject(account, true));
  retrieve.mockRejectedValueOnce(new Error("synthetic outage")).mockResolvedValue(accountObject(account, false));
  expect((await deliver(old)).status).toBe(500);
  expect(progress.size).toBe(0);
  expect(changes).toEqual([]);
  vi.setSystemTime(Date.now() + 3_600_000);
  expect((await deliver(old)).status).toBe(200);
  expect(await (await deliver(old)).json()).toMatchObject({ alreadyProcessed: true });
  expect(changes).toEqual(["restricted"]);
  expect(progress).toEqual(new Map([[old.id, "processed"]]));
  expect(connected).not.toHaveBeenCalled();
  expect(alerts).toHaveBeenCalledOnce();
});
