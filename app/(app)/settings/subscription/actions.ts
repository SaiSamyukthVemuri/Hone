"use server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createSubscriptionCheckout } from "@/lib/subscriptions/checkout-session";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { processSubscriptionChange } from "@/lib/subscriptions/subscription-change";
import { redirect } from "next/navigation";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { hostedInvoiceUrl } from "@/lib/subscriptions/hosted-invoice-url";
import { readOwnerBilling, readOwnerProviderIds } from "@/lib/subscriptions/owner-billing";
import { isSelfServeCheckoutEnabled, parsePlanKey } from "@/lib/subscriptions/plans";

const billingPath = "/settings/subscription";

async function requireOwnerBilling(expectedStudio: string) {
  if (!isSelfServeCheckoutEnabled(process.env)) redirect("/settings");
  const { studio, practitioner } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner" || studio.id !== expectedStudio) redirect("/settings");
  const { billing, error } = await readOwnerBilling(studio.id);
  const ids = billing ? await readOwnerProviderIds(studio.id) : null;
  if (error || !billing || !ids) redirect(billingPath + "?error=billing");
  return { ...billing, ...ids };
}

async function openPortal(billing: Awaited<ReturnType<typeof requireOwnerBilling>>, updateCard = false) {
  const config = process.env.HONE_BILLING_PORTAL_CONFIGURATION;
  if (!config) redirect(billingPath + "?error=portal");
  let url: string;
  try {
    url = await createBillingStripeClient(process.env).ownerPortal(
      billing.customer,
      getRequiredAppOrigin() + billingPath,
      config,
      updateCard ? { subscription: billing.subscription } : undefined,
    );
  } catch {
    redirect(billingPath + "?error=portal");
  }
  redirect(url);
}

export async function openOwnerBilling(studioId: string) {
  const billing = await requireOwnerBilling(studioId);
  return openPortal(billing);
}

export async function updateBillingCard(studioId: string) {
  const billing = await requireOwnerBilling(studioId);
  return openPortal(billing, true);
}

export async function payOutstandingInvoice(studioId: string) {
  const billing = await requireOwnerBilling(studioId);
  if (!billing.invoice) redirect(billingPath);
  let url: string | null = null;
  let alreadyPaid = false;
  try {
    const invoice = await createBillingStripeClient(process.env).readNoticeInvoice(billing.invoice);
    if (!invoice.live && invoice.id === billing.invoice &&
        invoice.customer === billing.customer && invoice.subscription === billing.subscription) {
      alreadyPaid = invoice.status === "paid" && invoice.amountRemaining === 0;
      if ((invoice.status === "open" || invoice.status === "uncollectible") && invoice.amountRemaining > 0) {
        url = hostedInvoiceUrl(invoice.hostedUrl);
      }
    }
  } catch {
    redirect(billingPath + "?error=invoice");
  }
  if (alreadyPaid) redirect(billingPath + "?notice=settling");
  redirect(url ?? billingPath + "?error=invoice");
}

export async function loadOlderInvoices(studioId: string, cursor: string) {
  const billing = await requireOwnerBilling(studioId);
  if (!/^in_[A-Za-z0-9_]{1,120}$/.test(cursor)) return null;
  try {
    return await createBillingStripeClient(process.env).billingInvoices(billing.customer, billing.subscription, cursor);
  } catch {
    return null;
  }
}

export async function changeSubscription(studioId: string, version: string | null, form: FormData) {
  await requireOwnerBilling(studioId);
  const target = form.get("target");
  // Sam (6 Dec, #1878): a cancellation takes effect at the END of the paid period (0430) and needs its explicit confirmation;
  // "resume" undoes it before that date. Nothing here cancels immediately.
  const cancel = target === "cancel";
  if (cancel ? form.get("confirm") !== "cancel-at-period-end" : target !== "resume" && !parsePlanKey(target))
    redirect(billingPath + "?error=change");
  const db = await createClient();
  const { data, error } = await db.rpc("request_hone_subscription_change", {
    p_studio: studioId, p_target: target, p_version: version, p_team_version: form.get("teamVersion") ?? null,
  });
  if (error || !data) redirect(billingPath + "?error=change");
  const { result, id } = data;
  if (["billing_owner", "team_changed", "stale", "overdue", "cancel_scheduled"].includes(result)) redirect(billingPath + "?error=" + result);
  let outcome = result;
  if (result === "pending") {
    // The request is recorded; the worker retries it if Stripe is temporarily offline. Access is unchanged either way.
    try { outcome = await processSubscriptionChange(id); } catch { outcome = "pending"; }
  }
  revalidatePath("/", "layout");
  redirect(billingPath + (outcome === "refused" ? "?error=change" : "?notice=" + (cancel ? "cancel" : target === "resume" ? "resume" : "change")));
}

export async function restartSubscription(studioId: string) {
  await requireOwnerBilling(studioId);
  const db = await createClient();
  const { data: { user } } = await db.auth.getUser();
  if (!user) redirect("/login");
  type Claim = { id: string; created: number; attempt: string; customer: string; plan: string };
  const admin = createAdminClient();
  async function claim(expired: string | null): Promise<Claim> {
    const { data, error } = await admin.rpc("claim_hone_restart", {
      p_studio: studioId, p_user: user!.id, p_expired: expired,
    });
    if (error || !data) throw new Error("restart_unavailable");
    return data;
  }
  let destination = billingPath + "?error=restart";
  try {
    const client = createBillingStripeClient(process.env);
    const now = Date.now() / 1000;
    const create = async (fresh: Claim) => {
      // The intent's claim time keys the Stripe request (expiry = claim + 31 minutes), so a retry of the SAME intent gets the
      // same session back from Stripe after a lost response. That expiry clears Stripe's 30-minute minimum only for a
      // minute after the claim; an older intent is never sent, it is looked up and replaced instead.
      if (now - fresh.created > 60) return;
      const result = await createSubscriptionCheckout({
        env: process.env, client, origin: getRequiredAppOrigin(), user,
        plan: fresh.plan, attemptId: fresh.attempt, nowSeconds: fresh.created,
        restart: { id: fresh.id, customer: fresh.customer },
      });
      if (result.ok) destination = result.url;
    };
    const intent = await claim(null);
    if (now - intent.created <= 60) {
      await create(intent);
    } else {
      // A failed lookup leaves the session's state unknown, so it fails closed (the catch below) rather than open another.
      const session = await client.findAttemptSession({ ...intent, session: null });
      if (session?.status === "complete") destination = billingPath + "?notice=restarting";
      else if (session?.status === "open") {
        // Hand over a session with time left; one about to expire can still be paid, so wait for it rather than open another.
        if (session.url && (session.expires_at ?? 0) > now + 60) destination = session.url;
      } else if (now - intent.created >= 120) {
        // Nothing payable at Stripe, and any request that claimed this intent has had two minutes to create its session:
        // replace the intent, so the retry gets a fresh claim time (and a fresh Stripe key) instead of a stale expiry.
        // Two overlapping retries replace it once; the second is handed the same fresh intent and the same Stripe key.
        const fresh = await claim(intent.id);
        if (fresh.id !== intent.id) await create(fresh);
      }
      // Otherwise (one to two minutes old, no session found yet) a create may still be in flight: the owner tries again.
    }
  } catch { /* The same intent can be retried after an interrupted request. */ }
  redirect(destination);
}
