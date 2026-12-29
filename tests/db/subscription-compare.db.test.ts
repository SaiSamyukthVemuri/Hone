// The daily comparison on the real alert table and the real operator read. Stripe's side is made up; only this file's own studios are looked at.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { readSubscriptions } from "@/lib/admin/console-reads";
import type { BillingSubscription } from "@/lib/subscriptions/billing-client";
import { findDifferences } from "@/lib/subscriptions/compare";
import { alertDifferences } from "@/lib/subscriptions/compare-alert";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { ENV_ON, subscription } from "../lib/subscriptions/helpers/fake-billing-client";
import { adminQuery, closePool, verifyAuthUser } from "./helpers/harness";

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") (globalThis as { WebSocket?: unknown }).WebSocket = class {};
beforeAll(() => { vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", E2E_SUPABASE_URL); vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", E2E_SERVICE_ROLE_KEY); vi.stubEnv("OPS_ALERT_EMAILS", ""); });
afterAll(async () => { vi.useRealTimers(); vi.unstubAllEnvs(); await closePool(); });

async function paidStudio() {
  const user = randomUUID();
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
  await verifyAuthUser(user);
  const attempt = (await adminQuery("select public.claim_hone_signup($1,'solo','Paid studio','Test owner','CA') as a", [user])).rows[0].a.id as string;
  // Constraint: the alert store hides an id with dashes, and Stripe's own have none.
  const own = randomUUID().replaceAll("-", "");
  const [customer, id] = ["cus_" + own, "sub_" + own];
  await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,'initial_paid',now())", ["evt_" + own, attempt, user, customer, id, "in_" + own]);
  return { attempt, customer, id };
}
type Paid = Awaited<ReturnType<typeof paidStudio>>;

async function compare(studios: Paid[], stripe: BillingSubscription[]) {
  const ids = new Set(studios.map((s) => s.id));
  const found = await findDifferences({
    env: ENV_ON, listStripe: async () => stripe, readStripe: async () => null,
    readHone: async () => (await readSubscriptions(createAdminClient()))?.filter((row) => ids.has(row.subscription)) ?? null,
  }, async () => undefined);
  return { kinds: found.map((d) => d.kind), saved: await alertDifferences(found) };
}
const alerts = async (id: string) => (await adminQuery("select safe_details->>'kind' as kind, studio_id from public.ops_alerts where event='subscription_differs_from_stripe' and safe_details->>'subscription_id'=$1 order by created_at", [id])).rows;
const kept = async (studios: Paid[]) => (await adminQuery("select to_jsonb(a) as a from public.hone_signup_attempts a where a.id = any($1) order by a.id", [studios.map((s) => s.attempt)])).rows;

describe("the daily comparison with Stripe", () => {
  it("one alert for a subscription that ended only at Stripe, none again, and Hone corrects nothing", async () => {
    const [same, ended, other] = [await paidStudio(), await paidStudio(), await paidStudio()];
    const all = [same, ended, other];
    const at = (s: Paid, status = "active") => subscription({ id: s.id, customer: s.customer, status });
    const before = await kept(all);
    expect(await compare(all, all.map((s) => at(s)))).toEqual({ kinds: [], saved: true });
    const stripe = [at(same), at(ended, "canceled"), at(other)];
    expect(await compare(all, stripe)).toEqual({ kinds: ["ended"], saved: true });
    expect(await alerts(ended.id)).toEqual([{ kind: "ended", studio_id: null }]);
    expect(await compare(all, stripe)).toEqual({ kinds: ["ended"], saved: true });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 86_400_000 });
    expect(await compare(all, stripe)).toEqual({ kinds: ["ended"], saved: true });
    vi.useRealTimers();
    expect(await alerts(ended.id)).toHaveLength(1);
    expect([await alerts(same.id), await alerts(other.id)]).toEqual([[], []]);
    expect(await kept(all)).toEqual(before);
  });
});
