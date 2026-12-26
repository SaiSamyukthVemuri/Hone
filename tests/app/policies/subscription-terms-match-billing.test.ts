import { readFileSync, readdirSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import Stripe from "stripe";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ listActiveStudioMemberships: async () => [] }));
vi.mock("@/app/(auth)/no-access/actions", () => ({ signOutFromGate: async () => {} }));
import SubscriptionPausedPage from "@/app/(auth)/subscription-paused/page";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { createSubscriptionCheckout } from "@/lib/subscriptions/checkout-session";

const MIGRATIONS = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).sort()
  .map((f) => readFileSync("supabase/migrations/" + f, "utf8").replace(/--.*$/gm, ""));

const KEY = "sk_test_local";
const PRICES = { HONE_STRIPE_PRICE_SOLO: "price_solo", HONE_STRIPE_PRICE_STUDIO: "price_studio" };
const sdk = new Stripe(KEY);
const client = createBillingStripeClient({ HONE_BILLING_STRIPE_SECRET_KEY: KEY, ...PRICES });
const price = (id: string, unit_amount: number) => ({
  id, unit_amount, active: true, livemode: false, currency: "usd", type: "recurring", recurring: { interval: "month", interval_count: 1 },
  tax_behavior: "exclusive", product: { tax_code: "txcd_10103001" },
});
const metadata = { hone_user_id: "owner", hone_attempt_id: "purchase", hone_plan: "solo" };
const sub = {
  id: "sub_1", customer: "cus_1", livemode: false, status: "active", metadata, cancel_at: null, cancel_at_period_end: false,
  items: { data: [{ id: "si_1", quantity: 1, current_period_end: 1798200000, price: { id: "price_solo", livemode: false } }] },
};
const change = { id: "op_1", user: "owner", attempt: "purchase", plan: "solo", subscription: "sub_1", customer: "cus_1" } as const;

afterEach(() => vi.restoreAllMocks());

describe("the published subscription terms match what the code does", () => {
  const subscriptions = Object.getPrototypeOf(sdk.subscriptions);

  it("a plan change is never prorated, so there is no immediate charge or credit and the billing date stays", async () => {
    vi.spyOn(subscriptions, "retrieve").mockResolvedValue(sub);
    vi.spyOn(Object.getPrototypeOf(sdk.prices), "retrieve").mockResolvedValue(price("price_studio", 9900));
    const update = vi.spyOn(subscriptions, "update").mockResolvedValue({
      ...sub, metadata: { ...metadata, hone_plan: "studio" }, items: { data: [{ price: { id: "price_studio" } }] },
    });
    expect(await client.applyOwnerChange({ ...change, target: "studio" })).toBe("applied");
    const [, params] = update.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(params.proration_behavior).toBe("none");
    expect(params).not.toHaveProperty("billing_cycle_anchor");
  });

  it("the plan switches as soon as Stripe accepts it; Solo ends other members' access and pending invitations and deletes nothing", () => {
    const source = MIGRATIONS.filter((sql) => sql.includes("function public.finish_hone_subscription_change(")).at(-1)!;
    const at = source.indexOf("function public.finish_hone_subscription_change(");
    const body = source.slice(at, source.indexOf("end $$;", at)).replace(/\s+/g, " ");
    expect(body).toContain("update public.pending_invitations set status='revoked'");
    expect(body).toContain("public.set_studio_receptionist_active(a.studio_id,keeper,desk.id,false)");
    expect(body).toContain("update public.practitioners set active=false");
    expect(body).toContain("plan=case when p_applied and change_target in ('solo','studio') then change_target");
    expect(body).not.toMatch(/\bdelete\b/);
  });

  it("cancelling ends the subscription at the end of the paid period, and nothing in billing sends a refund", async () => {
    vi.spyOn(subscriptions, "retrieve").mockResolvedValue(sub);
    const cancelNow = vi.spyOn(subscriptions, "cancel");
    const update = vi.spyOn(subscriptions, "update").mockResolvedValue({ ...sub, cancel_at: 1798200000, cancel_at_period_end: true });
    await client.applyCancelSchedule({ ...change, target: "cancel" });
    expect(update).toHaveBeenCalledWith("sub_1", { cancel_at_period_end: true }, expect.anything());
    expect(cancelNow).not.toHaveBeenCalled();
    for (const f of readdirSync("lib/subscriptions")) {
      if (/\.tsx?$/.test(f)) expect(readFileSync("lib/subscriptions/" + f, "utf8"), f).not.toMatch(/refunds\.create|creditNotes\.create/);
    }
  });

  it("the grace period is seven days everywhere a renewal deadline is computed", () => {
    const deadlines = MIGRATIONS.flatMap((sql) => sql.match(/failed_at\s*\+\s*interval\s*'[^']+'/g) ?? []);
    expect(deadlines.length).toBeGreaterThan(0);
    expect(new Set(deadlines.map((d) => d.replace(/.*'([^']+)'/, "$1")))).toEqual(new Set(["168 hours"]));
  });

  it("an unpaid subscription can end at Stripe, and the owner is told and can restart it", () => {
    expect(MIGRATIONS.some((sql) => /check \(kind in \([^)]*'payment_canceled'/.test(sql))).toBe(true);
    expect(readFileSync("app/(app)/settings/subscription/page.tsx", "utf8")).toContain("restartSubscription.bind(null, studio.id)");
  });

  async function checkoutParams() {
    vi.spyOn(Object.getPrototypeOf(sdk.prices), "retrieve").mockResolvedValue(price("price_studio", 9900));
    const create = vi.spyOn(Object.getPrototypeOf(sdk.checkout.sessions), "create")
      .mockResolvedValue({ id: "cs_1", url: "https://checkout.stripe.com/c/pay/cs_1" });
    const result = await createSubscriptionCheckout({
      client, env: { HONE_SELF_SERVE_CHECKOUT_ENABLED: "true", HONE_BILLING_STRIPE_SECRET_KEY: KEY, HONE_BILLING_WEBHOOK_SECRET: "whsec_unit", ...PRICES },
      plan: "studio", user: { id: "user-1", email: "owner@example.test" }, origin: "https://app.example.test",
      attemptId: "attempt-1", generation: 1, country: "CA",
    });
    expect(result).toMatchObject({ ok: true });
    return create.mock.calls[0][0] as unknown as Record<string, unknown> & { subscription_data: unknown };
  }

  it("Stripe is sent the account email, the plan, the studio country and internal identifiers, and nothing else about the owner", async () => {
    const params = await checkoutParams();
    const sent = { hone_user_id: "user-1", hone_plan: "studio", hone_attempt_id: "attempt-1", hone_payment_country: "CA" };
    expect(params.customer_email).toBe("owner@example.test");
    expect(params.client_reference_id).toBe("user-1");
    expect(params.metadata).toEqual(sent);
    expect(params.subscription_data).toEqual({ metadata: sent });
    expect(Object.keys(params).sort()).toEqual([
      "adaptive_pricing", "automatic_tax", "billing_address_collection", "cancel_url", "client_reference_id", "customer_email", "expires_at",
      "line_items", "metadata", "mode", "payment_method_types", "subscription_data", "success_url", "tax_id_collection", "wallet_options",
    ]);
  });

  it("Stripe works out any tax from the billing address and shows it with the total before the owner pays", async () => {
    const params = await checkoutParams();
    expect(params.automatic_tax).toEqual({ enabled: true });
    expect(params.billing_address_collection).toBe("required");
    expect(params.tax_id_collection).toEqual({ enabled: true });
  });

  it("Hone keeps the billing details section 3 of the policy lists, and no card details", () => {
    const columns = (table: string) => {
      const found: string[] = [];
      for (const sql of MIGRATIONS) {
        const created = new RegExp("create table public\\." + table + "\\s*\\(([\\s\\S]*?)\\);").exec(sql)?.[1] ?? "";
        found.push(...[...created.matchAll(/(?:^|,)\s*([a-z_]+)\s+(?:uuid|text|timestamptz|integer|boolean|jsonb|date|bigint)\b/g)].map((m) => m[1]));
        for (const alter of sql.matchAll(new RegExp("alter table public\\." + table + "\\b([^;]*);", "g"))) {
          found.push(...[...alter[1].matchAll(/add column (?:if not exists )?([a-z_]+)/g)].map((m) => m[1]));
        }
      }
      return found;
    };
    const purchase = columns("hone_signup_attempts");
    expect(purchase).toEqual(expect.arrayContaining([
      "owner_name", "owner_email", "studio_name", "plan", "payment_country", "state", "created_at", "cancel_at", "canceled_at",
      "terms_accepted_at", "privacy_accepted_at", "customer_id", "subscription_id",
    ]));
    expect(columns("hone_renewal_invoices")).toEqual(expect.arrayContaining(["invoice_id", "paid", "failed_at", "settled_at"]));
    expect(columns("hone_subscription_notices")).toEqual(expect.arrayContaining(["kind", "sent_at"]));
    const all = ["hone_signup_attempts", "hone_renewal_invoices", "hone_subscription_notices", "hone_billing_events"].flatMap(columns);
    expect(all.filter((c) => /card|last4|brand|expir|cvc|tax|address|phone|amount|total/.test(c))).toEqual([]);
  });

  it("a pause refuses only new bookings and new charts, and the team page says exactly that", async () => {
    const guarded = MIGRATIONS.flatMap((sql) =>
      [...sql.matchAll(/create trigger \w+ before (\w+) on public\.(\w+)\s+for each row execute function public\.check_hone_new_work_allowed\(\)/g)].map((m) => m[1] + " " + m[2]),
    );
    expect(guarded.sort()).toEqual(["insert appointments", "insert sessions"]);
    const html = renderToStaticMarkup(await SubscriptionPausedPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("New bookings and chart entries are paused");
    expect(html).toContain("Your studio can still view its records. Contact your owner about restarting it.");
    expect(html).not.toMatch(/access is paused|about access/i);
  });
});
