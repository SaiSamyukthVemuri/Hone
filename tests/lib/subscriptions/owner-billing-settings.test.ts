import Stripe from "stripe";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SubscriptionPage from "@/app/(app)/settings/subscription/page";
import { loadOlderInvoices, openOwnerBilling, payOutstandingInvoice, updateBillingCard } from "@/app/(app)/settings/subscription/actions";
import { SETTINGS_NAV } from "@/lib/settings/nav-registry";
import { resolveSettingsNavWithReachable } from "@/lib/settings/nav";
import type { Studio } from "@/lib/types/database";

const h = vi.hoisted(() => ({
  rpc: vi.fn(), impact: vi.fn(), actor: vi.fn(), portal: vi.fn(), invoice: vi.fn(),
  profile: vi.fn(), invoices: vi.fn(), taxEdit: vi.fn(), ids: vi.fn(), recovery: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: h.actor }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { getUser: async () => ({ data: { user: { id: "owner-1" } } }) },
  rpc: (fn: string, args: unknown) => fn === "my_hone_solo_impact" ? h.impact(args) : h.rpc(fn,args),
}) }));
// The raw Stripe ids come only from the server-side command, never from the signed-in status call.
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: (fn: string, args: unknown) => h.ids(fn, args) }) }));
vi.mock("@/lib/subscriptions/billing-client", () => ({
  createBillingStripeClient: () => ({ ownerPortal: h.portal, readNoticeInvoice: h.invoice, billingProfile: h.profile, billingInvoices: h.invoices, canEditTaxDetails: h.taxEdit, paymentRecovery: h.recovery }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error("redirect " + url); },
  notFound: () => { throw new Error("404"); },
}));

const studio = { id: "studio-1", name: "Example Studio", timezone: "America/Toronto" } as Studio;
const billing = {
  plan: "studio", customer: "cus_1", subscription: "sub_1",
  invoice: "in_1", status: "past_due", deadline: "2026-12-07T15:00:00Z",
};
const invoice = { live: false, id: "in_1", customer: "cus_1", subscription: "sub_1",
  status: "open", amountRemaining: 9900, hostedUrl: "https://invoice.stripe.com/i/example" };
const profile = { monthly: 9900, monthlyPlan: "studio", hasMethod: true, card: { brand: "visa", last4: "4242", expires: "12/2030" },
  taxIds: [], renews: 1798200000, ends: null };
const path = "/settings/subscription";
const page = async () => renderToStaticMarkup(await SubscriptionPage({ searchParams: Promise.resolve({}) }));
const nav = (role: "owner" | "practitioner") => resolveSettingsNavWithReachable(
  SETTINGS_NAV.filter(entry => entry.id === "subscription"), { studio, role },
);
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
  vi.stubEnv("HONE_BILLING_PORTAL_CONFIGURATION", "bpc_test");
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://hone.example.test");
  vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_fixture");
  h.actor.mockResolvedValue({ studio, practitioner: { role: "owner" } });
  h.rpc.mockResolvedValue({ data: { plan: billing.plan, overdue: true, status: billing.status, deadline: billing.deadline } });
  h.ids.mockResolvedValue({ data: { customer: billing.customer, subscription: billing.subscription, invoice: billing.invoice } });
  h.impact.mockResolvedValue({data:{owner:"Example owner",can_confirm:true,members:[{name:"Test staff",role:"practitioner"}],invitations:["pending@example.test"]}});
  h.portal.mockResolvedValue("https://billing.stripe.com/p/session/test");
  h.invoice.mockResolvedValue(invoice);
  h.profile.mockResolvedValue(profile);
  h.invoices.mockResolvedValue({ rows: [], next: null });
  h.taxEdit.mockResolvedValue(true);
  h.recovery.mockResolvedValue({ state: "due", amount: 9900, currency: "usd", nextAttempt: null });
});
afterEach(() => vi.unstubAllEnvs());

it("lists Subscription for subscribed owners, including paused owners, and shows local deadlines", async () => {
  expect((await nav("owner")).items.map(i => i.label)).toEqual(["Subscription"]);
  const overdue = await page();
  for (const label of ["Studio plan", "$99 USD/month", "Payment overdue", "10:00", "EST", "Update card", "Pay outstanding invoice", "View invoices and receipts"]) {
    expect(overdue).toContain(label);
  }
  h.rpc.mockResolvedValue({ data: { ...billing, status: "paused" } });
  expect((await nav("owner")).items).toHaveLength(1);
  expect(await page()).toContain(">Paused<");
  h.rpc.mockResolvedValue({ data: { ...billing, plan: "solo", status: "active", deadline: null, invoice: null } });
  h.profile.mockResolvedValueOnce({ ...profile, monthly: 4900, monthlyPlan: "solo" });
  const active = await page();
  for (const label of ["Solo plan", "$49 USD/month", "Active", "no receptionist", "Update card"]) expect(active).toContain(label);
  expect(active).not.toContain("Pay outstanding invoice");
  expect(active).not.toContain("US$");
  h.rpc.mockResolvedValue({ data: { ...billing, status: "canceled", deadline: null, invoice: null } });
  expect(await page()).toContain("Restart Studio, $99 USD/month");
});

it("shows the continuing Solo rate in both places and the new price only for a restart or another tier", async () => {
  const solo = { ...billing, plan: "solo", status: "active", deadline: null, invoice: null };
  h.rpc.mockResolvedValue({ data: solo });
  h.profile.mockResolvedValue({ ...profile, monthly: 3900, monthlyPlan: "solo" });
  const active = await page();
  expect(active.match(/\$39 USD\/month/g)).toHaveLength(2);
  expect(active).not.toContain("$49 USD/month");
  expect(active).toContain("$99 USD/month");
  h.rpc.mockResolvedValue({ data: { ...solo, status: "canceled" } });
  const canceled = await page();
  expect(canceled).toContain("Previous rate: $39 USD/month");
  expect(canceled).toContain("Restart Solo, $49 USD/month");
  h.profile.mockResolvedValue({ ...profile, monthly: null });
  const unknown = await page();
  expect(unknown).toContain("Previous rate unavailable");
  expect(unknown).not.toContain("Previous rate: $49");
  expect(unknown).toContain("Restart Solo, $49 USD/month");
});

it.each([
  ["solo", "studio", null],
  ["studio", "solo", null],
  ["studio", "studio", "solo"],
  ["studio", undefined, null],
] as const)("shows no disputed current price for %s vs %s with %s pending", async (plan, monthlyPlan, pending) => {
  h.rpc.mockResolvedValue({ data: { ...billing, plan, pending, status: "active", deadline: null, invoice: null } });
  h.profile.mockResolvedValue({ ...profile, monthly: 7900, monthlyPlan });
  const html = await page();
  expect(html).toContain("Rate unavailable");
  expect(html).not.toContain("$79 USD/month");
  expect(html).toContain("View invoices and receipts");
  expect(html).toContain("4242");
  if (pending) expect(html).toContain("Your tier change is processing");
});

it.each(["no rate", "profile offline"])("keeps actions and proposed pricing available without inventing a current price (%s)", async problem => {
  h.rpc.mockResolvedValue({ data: { ...billing, plan: "solo", status: "active", deadline: null, invoice: null } });
  if (problem === "no rate") h.profile.mockResolvedValue({ ...profile, monthly: null });
  else h.profile.mockRejectedValue(new Error("synthetic read failure"));
  const html = await page();
  expect(html.match(/Rate unavailable/g)).toHaveLength(2);
  expect(html).not.toContain("$49 USD/month");
  expect(html).not.toContain("synthetic read failure");
  for (const label of ["$99 USD/month", "Change tier", "Cancel subscription", "Update card", "View invoices and receipts"]) {
    expect(html).toContain(label);
  }
  if (problem === "no rate") expect(html).toContain("Renews December");
});

it("never mistakes a failed ledger read for an active subscription", async () => {
  h.rpc.mockResolvedValue({ data: null, error: { code: "503" } });
  expect((await nav("owner")).items).toHaveLength(1);
  expect(await page()).toContain("couldn’t load your subscription");
  await expect(openOwnerBilling(studio.id)).rejects.toThrow(path + "?error=billing");
  expect(h.portal).not.toHaveBeenCalled();
});

it("keeps unsubscribed studios and disabled or unauthorized sessions out", async () => {
  h.rpc.mockResolvedValue({ data: null });
  expect(await nav("owner")).toEqual({ items: [], reachable: [] });
  await expect(page()).rejects.toThrow("404");
  h.rpc.mockClear();
  for (const role of ["practitioner", "receptionist"]) {
    h.actor.mockResolvedValue({ studio, practitioner: { role } });
    expect(await page()).toContain("This page is for the studio owner");
    for (const action of [updateBillingCard, payOutstandingInvoice, openOwnerBilling]) {
      await expect(action(studio.id)).rejects.toThrow("redirect /settings");
    }
  }
  expect(await nav("practitioner")).toEqual({ items: [], reachable: [] });
  h.actor.mockResolvedValue({ studio, practitioner: { role: "owner" } });
  await expect(payOutstandingInvoice("stale-studio")).rejects.toThrow("redirect /settings");
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "false");
  expect(await nav("owner")).toEqual({ items: [], reachable: [] });
  await expect(page()).rejects.toThrow("404");
  await expect(updateBillingCard(studio.id)).rejects.toThrow("redirect /settings");
  // Only whether free access ends is read, and no billing record.
  expect(new Set(h.rpc.mock.calls.map(([fn]) => fn))).toEqual(new Set(["my_hone_agreement", "my_access_ending"]));
  expect(h.portal).not.toHaveBeenCalled();
  expect(h.invoice).not.toHaveBeenCalled();
});

it("opens the signed-in studio's Stripe card flow and invoice history separately", async () => {
  for (const [action, flow] of [[updateBillingCard, { subscription: billing.subscription }], [openOwnerBilling, undefined]] as const) {
    await expect(action(studio.id)).rejects.toThrow("redirect https://billing.stripe.com/");
    expect(h.portal).toHaveBeenLastCalledWith(billing.customer, "https://hone.example.test" + path, "bpc_test", flow);
  }
  expect(h.rpc).toHaveBeenCalledWith("my_hone_billing_status", { p_studio: studio.id });
});

it("opens the verified invoice, only while it has a payable balance", async () => {
  await expect(payOutstandingInvoice(studio.id)).rejects.toThrow("redirect " + invoice.hostedUrl);
  expect(h.invoice).toHaveBeenCalledWith(billing.invoice);
  for (const patch of [{ live: true }, { id: "in_other" }, { customer: "cus_other" },
    { subscription: "sub_other" }, { amountRemaining: 0 }, { status: "void" },
    { hostedUrl: "https://invoice.stripe.com.evil.test/" }, { hostedUrl: null }, { hostedUrl: "invalid" }]) {
    h.invoice.mockResolvedValue({ ...invoice, ...patch });
    await expect(payOutstandingInvoice(studio.id)).rejects.toThrow(path + "?error=invoice");
  }
  h.invoice.mockResolvedValue({ ...invoice, status: "paid", amountRemaining: 0 });
  await expect(payOutstandingInvoice(studio.id)).rejects.toThrow(path + "?notice=settling");
  h.invoice.mockRejectedValue(new Error("unavailable"));
  await expect(payOutstandingInvoice(studio.id)).rejects.toThrow(path + "?error=invoice");
  h.ids.mockResolvedValue({ data: { customer: billing.customer, subscription: billing.subscription, invoice: null } });
  h.invoice.mockClear();
  await expect(payOutstandingInvoice(studio.id)).rejects.toThrow("redirect " + path);
  expect(h.invoice).not.toHaveBeenCalled();
});

it("creates the Stripe update-card deep link with a return to Hone and uses a normal portal for history", async () => {
  const { createBillingStripeClient } = await vi.importActual<typeof import("@/lib/subscriptions/billing-client")>(
    "@/lib/subscriptions/billing-client",
  );
  const key = "sk_test_local_fixture";
  const sdk = new Stripe(key);
  const create = vi.spyOn(Object.getPrototypeOf(sdk.billingPortal.sessions), "create")
    .mockResolvedValue({ url: "https://billing.stripe.com/p/session/test" });
  const sub = { id: "sub_1", customer: "cus_1", livemode: false };
  const retrieve = vi.spyOn(Object.getPrototypeOf(sdk.subscriptions), "retrieve")
    .mockResolvedValue(sub);
  const client = createBillingStripeClient({ HONE_BILLING_STRIPE_SECRET_KEY: key });
  const returnUrl = "https://hone.example.test" + path;
  const options = { customer: "cus_1", configuration: "bpc_test", return_url: returnUrl };
  try {
    await client.ownerPortal("cus_1", returnUrl, "bpc_test", { subscription: "sub_1" });
    expect(create).toHaveBeenLastCalledWith({
      ...options,
      flow_data: { type: "payment_method_update", after_completion: { type: "redirect", redirect: { return_url: returnUrl } } },
    });
    retrieve.mockResolvedValue({ ...sub, default_payment_method: "pm_existing" });
    await client.ownerPortal("cus_1", returnUrl, "bpc_test", { subscription: "sub_1" });
    expect(create).toHaveBeenLastCalledWith(options);
    retrieve.mockResolvedValue({ ...sub, customer: "cus_other" });
    await expect(client.ownerPortal("cus_1", returnUrl, "bpc_test", { subscription: "sub_1" }))
      .rejects.toThrow("Unexpected billing subscription");
    expect(create).toHaveBeenCalledTimes(2);
    retrieve.mockClear();
    await client.ownerPortal("cus_1", returnUrl, "bpc_test");
    expect(retrieve).not.toHaveBeenCalled();
    expect(create).toHaveBeenLastCalledWith(options);
  } finally {
    retrieve.mockRestore();
    create.mockRestore();
  }
});


it("shows the renewal, masked card, editable tax ID and real invoice links for an active studio", async () => {
  h.rpc.mockResolvedValue({ data: { ...billing, status: "active", invoice: null } });
  h.invoices.mockResolvedValue({ rows: [{ id: "in_paid", date: 1795600000, total: 9900, currency: "usd",
    status: "paid", pdf: "https://pay.stripe.com/invoice/example/pdf", hosted: null, payable: false, former: false }], next: "in_paid" });
  const html = await page();
  for (const label of ["Renews December", "4242", "12/2030", "Billing address and tax ID", "Your billing address decides the tax on your subscription.", "Update address or tax ID", "On Stripe’s page, open Wallet, then Edit profile.", "$99.00 USD", "Download PDF", "Load more", "Change tier", "Cancel at end of billing period", "Test staff", "pending@example.test", "Invitations Hone will revoke"]) expect(html).toContain(label);
  h.profile.mockResolvedValue({ hasMethod: false, taxIds: [], renews: null, ends: 1798200000 });
  h.taxEdit.mockResolvedValue(false);
  const ending = await page();
  expect(ending).toContain("Scheduled to end");
  expect(ending).toContain("Add card");
  expect(ending).toContain("Cancel at end of billing period");
  expect(ending).not.toContain("Change tier");
  expect(ending).not.toContain("Update address or tax ID");
  expect(ending).not.toContain("open Wallet");
});

it("keeps billing recovery reachable if Stripe's inline details fail independently", async () => {
  h.invoices.mockRejectedValue(new Error("unavailable"));
  const historyOffline = await page();
  expect(historyOffline).toContain("Invoice history is temporarily unavailable");
  expect(historyOffline).toContain("4242");
  h.profile.mockRejectedValue(new Error("unavailable"));
  const offline = await page();
  expect(offline).toContain("Card details are temporarily unavailable");
  expect(offline).toContain("Pay outstanding invoice");
  expect(offline).not.toContain("No payment method on file");
});

it("scopes each page of older invoices to the current studio owner and billing subscription", async () => {
  await loadOlderInvoices(studio.id, "in_last");
  expect(h.invoices).toHaveBeenCalledWith("cus_1", "sub_1", "in_last");
  h.invoices.mockClear();
  expect(await loadOlderInvoices(studio.id, "unrecognized")).toBeNull();
  await expect(loadOlderInvoices("other", "in_last")).rejects.toThrow("redirect /settings");
  h.actor.mockResolvedValue({ studio, practitioner: { role: "receptionist" } });
  await expect(loadOlderInvoices(studio.id, "in_last")).rejects.toThrow("redirect /settings");
  expect(h.invoices).not.toHaveBeenCalled();
});

it("replaces the single Stripe item at renewal pricing, scoped to its owner and customer", async () => {
  const { createBillingStripeClient } = await vi.importActual<typeof import("@/lib/subscriptions/billing-client")>("@/lib/subscriptions/billing-client");
  const key = "sk_test_local";
  const sdk = new Stripe(key);
  const client = createBillingStripeClient({HONE_BILLING_STRIPE_SECRET_KEY:key, HONE_STRIPE_PRICE_SOLO:"price_solo", HONE_STRIPE_PRICE_STUDIO:"price_studio"});
  const change = {id:"op_1", user:"owner", attempt:"purchase", plan:"solo", target:"studio", subscription:"sub_1", customer:"cus_1"} as const;
  const metadata = {hone_user_id:"owner",hone_attempt_id:"purchase",hone_plan:"solo"};
  const sub = {id:"sub_1",customer:"cus_1",livemode:false,status:"active",metadata,items:{data:[{id:"si_1",quantity:1,price:{id:"price_solo",livemode:false}}]}};
  const retrieve = vi.spyOn(Object.getPrototypeOf(sdk.subscriptions),"retrieve").mockResolvedValue(sub);
  const cancelNow = vi.spyOn(Object.getPrototypeOf(sdk.subscriptions),"cancel");
  const update = vi.spyOn(Object.getPrototypeOf(sdk.subscriptions),"update").mockResolvedValue({...sub,metadata:{...metadata,hone_plan:"studio"},items:{data:[{price:{id:"price_studio"}}]}});
  const price = vi.spyOn(Object.getPrototypeOf(sdk.prices),"retrieve").mockResolvedValue({id:"price_studio",livemode:false,active:true,currency:"usd",type:"recurring",unit_amount:9900,recurring:{interval:"month",interval_count:1},tax_behavior:"exclusive",product:{tax_code:"txcd_10103001"}});
  try {
    expect(await client.applyOwnerChange(change)).toBe("applied");
    expect(update).toHaveBeenCalledWith("sub_1",{items:[{id:"si_1",quantity:1,price:"price_studio"}],metadata:{hone_plan:"studio"},proration_behavior:"none",payment_behavior:"error_if_incomplete"},{idempotencyKey:"hone-tier-op_1"});
    retrieve.mockResolvedValue({...sub,customer:"cus_other"});
    await expect(client.applyOwnerChange(change)).rejects.toThrow("Unexpected billing subscription");
    // Sam (6 Dec): nothing in Hone cancels a subscription immediately any more.
    expect(cancelNow).not.toHaveBeenCalled();
  } finally { retrieve.mockRestore(); cancelNow.mockRestore(); update.mockRestore(); price.mockRestore(); }
});

// Sam (6 Dec, #1878): cancel takes effect at the END of the paid period (Stripe cancel_at_period_end) and can be undone before it.
// Idempotent per request (the change id keys the Stripe call), scoped to the owner's own subscription, never an immediate cancel.
it("schedules a cancellation for the period end and undoes it, idempotently, never canceling immediately", async () => {
  const { createBillingStripeClient } = await vi.importActual<typeof import("@/lib/subscriptions/billing-client")>("@/lib/subscriptions/billing-client");
  const key = "sk_test_local";
  const sdk = new Stripe(key);
  const client = createBillingStripeClient({HONE_BILLING_STRIPE_SECRET_KEY:key, HONE_STRIPE_PRICE_SOLO:"price_solo", HONE_STRIPE_PRICE_STUDIO:"price_studio"});
  const change = {id:"op_2", user:"owner", attempt:"purchase", plan:"solo", target:"cancel", subscription:"sub_1", customer:"cus_1"} as const;
  const metadata = {hone_user_id:"owner",hone_attempt_id:"purchase",hone_plan:"solo"};
  const end = 1798200000;
  const sub = {id:"sub_1",customer:"cus_1",livemode:false,status:"active",metadata,cancel_at:null,cancel_at_period_end:false,
    items:{data:[{id:"si_1",quantity:1,current_period_end:end,price:{id:"price_solo",livemode:false}}]}};
  const retrieve = vi.spyOn(Object.getPrototypeOf(sdk.subscriptions),"retrieve").mockResolvedValue(sub);
  const cancelNow = vi.spyOn(Object.getPrototypeOf(sdk.subscriptions),"cancel");
  const update = vi.spyOn(Object.getPrototypeOf(sdk.subscriptions),"update").mockResolvedValue({...sub,cancel_at:end,cancel_at_period_end:true});
  try {
    expect(await client.applyCancelSchedule(change)).toEqual({ outcome: "scheduled", cancelAt: end });
    expect(update).toHaveBeenCalledWith("sub_1",{cancel_at_period_end:true},{idempotencyKey:"hone-cancel-op_2"});
    // Already scheduled at Stripe (a retry after a lost reply): nothing is sent again.
    retrieve.mockResolvedValue({...sub,cancel_at:end,cancel_at_period_end:true});
    expect(await client.applyCancelSchedule(change)).toEqual({ outcome: "scheduled", cancelAt: end });
    expect(update).toHaveBeenCalledTimes(1);
    // Undo.
    update.mockResolvedValue({...sub,cancel_at:null,cancel_at_period_end:false});
    expect(await client.applyCancelSchedule({...change,id:"op_3",target:"resume"})).toEqual({ outcome: "resumed", cancelAt: null });
    expect(update).toHaveBeenLastCalledWith("sub_1",{cancel_at_period_end:false},{idempotencyKey:"hone-resume-op_3"});
    // A specific end date set in Stripe itself is cleared the same way.
    retrieve.mockResolvedValue({...sub,cancel_at:end,cancel_at_period_end:false});
    expect(await client.applyCancelSchedule({...change,id:"op_4",target:"resume"})).toEqual({ outcome: "resumed", cancelAt: null });
    expect(update).toHaveBeenLastCalledWith("sub_1",{cancel_at:""},{idempotencyKey:"hone-resume-op_4"});
    // Nothing scheduled: undo has nothing to send.
    retrieve.mockResolvedValue(sub);
    update.mockClear();
    expect(await client.applyCancelSchedule({...change,id:"op_5",target:"resume"})).toEqual({ outcome: "resumed", cancelAt: null });
    expect(update).not.toHaveBeenCalled();
    // An unconfirmed schedule is never reported as done.
    update.mockResolvedValue({...sub,cancel_at:null,cancel_at_period_end:false});
    await expect(client.applyCancelSchedule({...change,id:"op_6"})).rejects.toThrow("Cancellation unconfirmed");
    // The subscription already ended.
    retrieve.mockResolvedValue({...sub,status:"canceled"});
    expect(await client.applyCancelSchedule(change)).toEqual({ outcome: "canceled", cancelAt: null });
    // Someone else's subscription.
    retrieve.mockResolvedValue({...sub,customer:"cus_other"});
    await expect(client.applyCancelSchedule(change)).rejects.toThrow("Unexpected billing subscription");
    expect(cancelNow).not.toHaveBeenCalled();
  } finally { retrieve.mockRestore(); cancelNow.mockRestore(); update.mockRestore(); }
});

// Codex P2 (0389 record_hone_subscription_canceled, raised on #1820): Stripe accepted a tier change, Hone's settlement failed, then the
// subscription was cancelled outside Hone. The retry worker must settle the tier from what Stripe holds, never report "canceled" and drop it.
it("settles a pending tier change on a canceled subscription from what Stripe accepted, never re-sending it", async () => {
  const { createBillingStripeClient } = await vi.importActual<typeof import("@/lib/subscriptions/billing-client")>("@/lib/subscriptions/billing-client");
  const key = "sk_test_local";
  const sdk = new Stripe(key);
  const client = createBillingStripeClient({HONE_BILLING_STRIPE_SECRET_KEY:key, HONE_STRIPE_PRICE_SOLO:"price_solo", HONE_STRIPE_PRICE_STUDIO:"price_studio"});
  const change = {id:"op_2", user:"owner", attempt:"purchase", plan:"studio", target:"solo", subscription:"sub_1", customer:"cus_1"} as const;
  const canceled = (plan: string, price: string) => ({id:"sub_1",customer:"cus_1",livemode:false,status:"canceled",
    metadata:{hone_user_id:"owner",hone_attempt_id:"purchase",hone_plan:plan},items:{data:[{id:"si_1",quantity:1,price:{id:price,livemode:false}}]}});
  const retrieve = vi.spyOn(Object.getPrototypeOf(sdk.subscriptions),"retrieve").mockResolvedValue(canceled("solo","price_solo"));
  const update = vi.spyOn(Object.getPrototypeOf(sdk.subscriptions),"update");
  const cancelNow = vi.spyOn(Object.getPrototypeOf(sdk.subscriptions),"cancel");
  try {
    // Stripe holds the target tier: the change was accepted before the cancellation.
    expect(await client.applyOwnerChange(change)).toBe("applied");
    // Stripe still holds the former tier: the change never took effect.
    retrieve.mockResolvedValue(canceled("studio","price_studio"));
    expect(await client.applyOwnerChange(change)).toBe("refused");
    // A tier label that disagrees with the item's price is not proof of either.
    retrieve.mockResolvedValue(canceled("solo","price_studio"));
    expect(await client.applyOwnerChange(change)).toBe("refused");
    // A cancellation request on a canceled subscription is still simply canceled.
    expect(await client.applyCancelSchedule({...change,target:"cancel"})).toEqual({ outcome: "canceled", cancelAt: null });
    expect(update).not.toHaveBeenCalled();
    expect(cancelNow).not.toHaveBeenCalled();
  } finally { retrieve.mockRestore(); update.mockRestore(); cancelNow.mockRestore(); }
});

it("a canceled subscription does not claim a pause once Hone gave free access again", async () => {
  h.rpc.mockImplementation(async (fn: string) => ({data: fn === "my_access_ending" ? null : fn === "my_hone_agreement"
    ? { plan: "studio", practitioner_limit: 3, practitioner_used: 1, receptionist_limit: 1, receptionist_used: 0, free_through: null, free_ends_at: null, new_work_stops_at: null }
    : {...billing,status:"canceled",invoice:null}}));
  const html = await page();
  expect(html).toContain("Your subscription is canceled. Your studio stays open, because Hone gave you free access.");
  expect(html).not.toContain("New bookings and chart entries are paused");
});

it("retains billing and invoice history after voluntary cancellation", async () => {
  h.rpc.mockImplementation(async (fn: string) => ({data: fn === "my_hone_agreement" ? null : {...billing,status:"canceled",invoice:null}}));
  const html = await page();
  expect(html).toContain("Your subscription is canceled. New bookings and chart entries are paused. You can still view, edit and export your records, and chart visits booked before the pause.");
  expect(html).toContain("View invoices and receipts");
  for (const text of ["Renews December", "Change tier", "Cancel at end of billing period"]) expect(html).not.toContain(text);
});

// Controlled live acceptance: a buyer list keeps owner billing working with public signup off; unsetting it turns it off.
it("works with public signup off and a buyer list set, and the kill switch turns it off again", async () => {
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "false");
  vi.stubEnv("HONE_BILLING_ACCEPTANCE_EMAILS", "buyer+acceptance@example.test");
  expect((await nav("owner")).items.map(i => i.label)).toEqual(["Subscription"]);
  expect(await page()).toContain("Payment overdue");
  await expect(openOwnerBilling(studio.id)).rejects.toThrow("redirect https://billing.stripe.com/");
  for (const list of ["", "buyer+acceptance@example.test,*"]) {
    h.portal.mockClear();
    vi.stubEnv("HONE_BILLING_ACCEPTANCE_EMAILS", list);
    expect(await nav("owner")).toEqual({ items: [], reachable: [] });
    await expect(page()).rejects.toThrow("404");
    await expect(openOwnerBilling(studio.id)).rejects.toThrow("redirect /settings");
    expect(h.portal).not.toHaveBeenCalled();
  }
});

it("keeps working for a paid studio after the list is unset while the billing runtime flag stays on", async () => {
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "false");
  vi.stubEnv("HONE_BILLING_ACCEPTANCE_EMAILS", "");
  vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
  expect((await nav("owner")).items.map(i => i.label)).toEqual(["Subscription"]);
  expect(await page()).toContain("Payment overdue");
  await expect(openOwnerBilling(studio.id)).rejects.toThrow("redirect https://billing.stripe.com/");
  vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "");
  h.portal.mockClear();
  expect(await nav("owner")).toEqual({ items: [], reachable: [] });
  await expect(page()).rejects.toThrow("404");
  await expect(openOwnerBilling(studio.id)).rejects.toThrow("redirect /settings");
  expect(h.portal).not.toHaveBeenCalled();
});
