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
import { billingRuntimeEnabled, parsePlanKey, restartCheckoutAllowed } from "@/lib/subscriptions/plans";
import { matchesBillingMode } from "@/lib/subscriptions/billing-mode";
import { readNextChargeDate } from "@/lib/subscriptions/next-charge-date";
import {
  chargeConsentGiven, costsMore, planChangeConsentValue, recordCheckoutConsents, recordPlanChangeConsent,
} from "@/lib/subscriptions/charge-consent";
import { offerForRestart, sameAgreedPrice, termsOfCoupon } from "@/lib/subscriptions/agreed-price";
import { readStudioOffer, readStudioOfferStrictly } from "@/lib/subscriptions/studio-offer";
import { policyConsentGiven, policyInForce, PolicyVersionNotSaved } from "@/lib/subscriptions/policy-consent";

const billingPath = "/settings/subscription";

async function requireOwnerBilling(expectedStudio: string) {
  if (!billingRuntimeEnabled(process.env)) redirect("/settings");
  const { studio, practitioner } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner" || studio.id !== expectedStudio) redirect("/settings");
  const { billing, error } = await readOwnerBilling(studio.id);
  const ids = billing ? await readOwnerProviderIds(studio.id) : null;
  if (error || !billing || !ids) redirect(billingPath + "?error=billing");
  return { ...billing, ...ids, studio };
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
    if (matchesBillingMode(process.env, invoice.live) && invoice.id === billing.invoice &&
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
  const billing = await requireOwnerBilling(studioId);
  const target = form.get("target");
  const cancel = target === "cancel";
  const plan = parsePlanKey(target);
  if (cancel ? form.get("confirm") !== "cancel-at-period-end" : target !== "resume" && !plan)
    redirect(billingPath + "?error=change");
  const from = parsePlanKey(billing.plan);
  if (plan && !from) redirect(billingPath + "?error=change");
  if (plan && from && costsMore(from, plan) && !form.has("charge_consent")) redirect(billingPath + "?error=charge&plan=" + plan);
  const startsOn = plan && (await readNextChargeDate(billing, billing.studio));
  if (plan && !startsOn) redirect(billingPath + "?error=" + (billing.cancel_at ? "cancel_scheduled" : billing.overdue ? "overdue" : "change"));
  if (plan && startsOn && form.get("charge_consent") !== planChangeConsentValue(plan, startsOn)) redirect(billingPath + "?error=stale");
  const db = await createClient();
  const { data, error } = await db.rpc("request_hone_subscription_change", {
    p_studio: studioId, p_target: target, p_version: version, p_team_version: form.get("teamVersion") ?? null,
  });
  if (error || !data) redirect(billingPath + "?error=change");
  const { result, id } = data;
  if (["billing_owner", "team_changed", "stale", "overdue", "cancel_scheduled"].includes(result)) redirect(billingPath + "?error=" + result);
  let unsaved = false;
  if (result === "pending" && plan && from && startsOn) {
    const { data: { user } } = await db.auth.getUser();
    unsaved = !user || !(await recordPlanChangeConsent(createAdminClient(), { change: id, user: user.id, from, plan, startsOn }).then(() => true, () => false));
  }
  let outcome = result;
  if (result === "pending") {
    try { outcome = await processSubscriptionChange(id); } catch { outcome = "pending"; }
  }
  revalidatePath("/", "layout");
  if (unsaved && outcome !== "applied") redirect(billingPath + "?error=unsaved&to=" + plan);
  redirect(billingPath + (outcome === "refused" ? "?error=change" : "?notice=" + (cancel ? "cancel" : target === "resume" ? "resume" : "change")));
}

export async function restartSubscription(studioId: string, form: FormData) {
  const billing = await requireOwnerBilling(studioId);
  if (!restartCheckoutAllowed(process.env)) redirect(billingPath + "?error=restart");
  const plan = parsePlanKey(billing.plan);
  const offer = plan && offerForRestart(await readStudioOffer(studioId), plan, billing.canceled_at);
  if (!plan || !chargeConsentGiven(form.get("charge_consent"), plan, offer)) redirect(billingPath + "?error=charge");
  if (!policyConsentGiven(form.get("consent"))) redirect(billingPath + "?error=consent");
  if (!policyInForce(process.env)) redirect(billingPath + "?error=terms");
  const db = await createClient();
  const { data: { user } } = await db.auth.getUser();
  if (!user) redirect("/login");
  type Claim = { id: string; created: number; attempt: string; customer: string; plan: string };
  const admin = createAdminClient();
  async function claim(expired: string | null): Promise<Claim> {
    const { data, error } = await admin.rpc("claim_hone_restart", {
      p_studio: studioId, p_user: user!.id, p_expired: expired,
    });
    if (error || !data || data.plan !== plan) throw new Error("restart_unavailable");
    await recordCheckoutConsents(admin, { attempt: data.attempt, user: user!.id, restart: data.id, plan: plan!, offer });
    return data;
  }
  let destination = billingPath + "?error=restart";
  try {
    const client = createBillingStripeClient(process.env);
    const now = Date.now() / 1000;
    // Constraint: an offer accepted in another tab meanwhile closes this Checkout, so nobody pays the older price.
    const handOver = async (session: string, url: string) => {
      if (sameAgreedPrice(offer, offerForRestart(await readStudioOfferStrictly(studioId), plan, billing.canceled_at))) destination = url;
      else {
        await client.closeCheckout(session);
        destination = billingPath + "?error=charge";
      }
    };
    const create = async (fresh: Claim) => {
      if (now - fresh.created > 60) return;
      const result = await createSubscriptionCheckout({
        env: process.env, client, origin: getRequiredAppOrigin(), user,
        plan: fresh.plan, attemptId: fresh.attempt, nowSeconds: fresh.created,
        restart: { id: fresh.id, customer: fresh.customer }, offer, studio: studioId,
      });
      if (result.ok) await handOver(result.sessionId, result.url);
    };
    const intent = await claim(null);
    const age = now - intent.created;
    // Constraint: within a minute Stripe answers the same request with the same page, also when Hone closed that page.
    const session = age > 5 ? await client.findAttemptSession({ ...intent, session: null }) : null;
    if (age <= 60 && !session) {
      await create(intent);
    } else {
      if (session?.status === "complete" && !session.purchaseEnded) destination = billingPath + "?notice=restarting";
      else if (session?.status === "open") {
        const samePrice = sameAgreedPrice(termsOfCoupon(session.metadata?.hone_offer), offer);
        if (samePrice && session.url && (session.expires_at ?? 0) > now + 60) await handOver(session.id, session.url);
      } else if (age >= 120) {
        const fresh = await claim(intent.id);
        if (fresh.id !== intent.id) await create(fresh);
      } else destination = billingPath + "?error=restart-wait";
    }
  } catch (error) {
    if (error instanceof PolicyVersionNotSaved) destination = billingPath + "?error=terms";
  }
  redirect(destination);
}
