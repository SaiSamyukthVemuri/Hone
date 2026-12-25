import { notFound } from "next/navigation";
import { OwnerOnlyNotice, SettingsViewHeading } from "@/components/settings/view-heading";
import { PendingButton } from "@/components/pending-button";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/ui/status-pill";
import { SubscriptionControls } from "./subscription-controls";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { readOwnerBilling, readOwnerProviderIds, readSoloImpact, type ProviderIds } from "@/lib/subscriptions/owner-billing";
import { billingRuntimeEnabled, parsePlanKey, planPriceLabel, PLANS, teamAllowance } from "@/lib/subscriptions/plans";
import { changeSubscription, openOwnerBilling, payOutstandingInvoice, restartSubscription, updateBillingCard } from "./actions";
import { agreedPriceLabel, offerForRestart } from "@/lib/subscriptions/agreed-price";
import { readStudioOffer } from "@/lib/subscriptions/studio-offer";
import { ChargeConsentCheckbox } from "@/components/billing/charge-consent";
import { PaymentConfirmation } from "@/components/billing/payment-confirmation";
import { PolicyConsentCheckbox } from "@/components/billing/policy-consent";
import { InvoiceHistory } from "./invoice-history";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { formatBillingDate } from "@/lib/subscriptions/billing-deadline";
import { CHARGE_CONSENT_REQUIRED } from "@/lib/subscriptions/charge-consent";
import { RECORDS_KEPT } from "@/lib/subscriptions/lock-message";
import { POLICY_CONSENT_REQUIRED, POLICY_NOT_IN_FORCE } from "@/lib/subscriptions/policy-consent";
import { PaymentRecoveryPanel } from "./payment-recovery";
import { ownerCanChoosePlan, readFreeAccessNotice, readOwnerAgreement } from "@/lib/commercial/owner-agreement";
import { readNewOffer } from "@/lib/commercial/new-offer";
import { NewOffer } from "./new-offer";
import { StudioPlanChoice } from "./studio-plan-choice";

export const maxDuration = 45;

const states = {
  canceling: { label: "Cancellation scheduled", tone: "warning" },
  canceled: { label: "Canceled", tone: "neutral" },
  active: { label: "Active", tone: "success" },
  past_due: { label: "Payment overdue", tone: "warning" },
  paused: { label: "Paused", tone: "danger" },
} as const;
const split = "flex flex-wrap items-center justify-between gap-x-5 gap-y-3";
const section = "space-y-4 border-t border-line py-6";
const sectionTitle = "text-base font-semibold tracking-tight";
const secondary = "text-sm text-fg-muted";
const unavailable = { profile: null, invoices: null, editTax: false, recovery: null, invoice: null };
async function stripeOverview({ customer, subscription, invoice }: ProviderIds) {
  try {
    const stripe = createBillingStripeClient(process.env);
    const config = process.env.HONE_BILLING_PORTAL_CONFIGURATION;
    const [profile, invoices, editTax, recovery] = await Promise.all([
      stripe.billingProfile(customer, subscription).catch(() => null),
      stripe.billingInvoices(customer, subscription).catch(() => null),
      config ? stripe.canEditTaxDetails(config).catch(() => false) : false,
      invoice ? stripe.paymentRecovery(customer, subscription, invoice).catch(() => null) : null,
    ]);
    return { profile, invoices, editTax, recovery, invoice };
  } catch {
    return unavailable;
  }
}

async function ownerOverview(studioId: string, owed: boolean) {
  const ids = await readOwnerProviderIds(studioId);
  return ids ? stripeOverview({ ...ids, invoice: owed ? ids.invoice : null }) : unavailable;
}

export default async function SubscriptionPage({ searchParams }: {
  searchParams: Promise<{ error?: string; notice?: string; plan?: string; to?: string; reason?: string }>;
}) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  const runtime = billingRuntimeEnabled(process.env);
  if (!runtime && practitioner.role !== "owner") notFound();
  if (practitioner.role !== "owner") return <OwnerOnlyNotice>Only studio owners can manage billing.</OwnerOnlyNotice>;
  const { billing, error } = runtime ? await readOwnerBilling(studio.id) : { billing: null, error: false };
  const waiting = await readNewOffer(studio.id).catch(() => null);
  const newOffer = waiting?.offer ? <NewOffer key={waiting.offer.agreementId} studioId={studio.id} offer={waiting.offer} running={waiting.running} /> : null;
  if (!error && !billing) {
    const open = await ownerCanChoosePlan();
    if (!open && !newOffer && !(await readFreeAccessNotice(studio.id))) notFound();
    const country = open ? await getStudioPaymentJurisdiction(studio.id) : null;
    return <div className="grid gap-8">{newOffer}<StudioPlanChoice studio={studio} open={open} askCountry={country?.ok === false && country.reason === "missing"} query={await searchParams} agreed={waiting?.agreed ?? null} offer={open ? await readStudioOffer(studio.id) : null} /></div>;
  }
  const heading = <SettingsViewHeading title="Subscription">Your Hone subscription for {studio.name}.</SettingsViewHeading>;
  if (error || !billing || !states[billing.status] || !PLANS[billing.plan]) {
    return <section className="space-y-4">{heading}<p role="alert">We couldn’t load your subscription. Refresh this page to try again.</p></section>;
  }
  const owed = billing.status === "past_due" || billing.status === "paused";
  const [{ profile, invoices, editTax, recovery, invoice }, soloImpact] = await Promise.all([
    ownerOverview(studio.id, owed), billing.plan === "studio" && billing.status === "active" ? readSoloImpact(studio.id).catch(() => null) : null,
  ]);
  const shownInvoice = recovery?.state === "void" ? recovery.newer?.id : invoice;
  const terminal = billing.status === "canceled";
  const freeAgain = terminal && (await readOwnerAgreement(studio.id).catch(() => null)) !== null;
  const freeNotice = freeAgain ? await readFreeAccessNotice(studio.id) : null;
  const controls = { studioId: studio.id, studioName: studio.name, current: billing.plan, version: billing.change_id ?? null,
    soloImpact };
  const plan = PLANS[billing.plan];
  const restartOffer = terminal ? offerForRestart(await readStudioOffer(studio.id), plan.key, billing.canceled_at) : null;
  const agreed = !terminal && profile?.agreed?.plan === plan.key ? profile.agreed : null;
  const state = states[billing.status];
  const query = await searchParams;
  const unsaved = query.error === "unsaved";
  const tz = studio.timezone || "UTC";
  const formatDate = (seconds: number) => formatBillingDate(seconds, tz);
  const periodEnd = profile?.renews ? formatDate(profile.renews) : null;
  const cancelAt = !terminal && billing.cancel_at ? new Date(billing.cancel_at) : null;
  const endsOn = cancelAt ? formatDate(cancelAt.getTime() / 1000) : null;
  const canUndo = cancelAt !== null && !billing.pending && cancelAt.getTime() > Date.now();
  const undo = changeSubscription.bind(null, studio.id, billing.change_id ?? null);
  const portal = openOwnerBilling.bind(null, studio.id);
  const pay = payOutstandingInvoice.bind(null, studio.id);
  return <section className="mx-auto w-full max-w-4xl">
    <div>{heading}</div>
    {newOffer && <div className="my-4">{newOffer}</div>}
    {query.notice === "offer" && <p role="status" className="my-4 text-sm">You accepted the new offer. The new price applies from your next renewal.</p>}
    {query.notice === "offer-waiting" && <p role="status" className="my-4 text-sm">You accepted the new offer. Hone is still setting the new price at Stripe and checks it before your next renewal.</p>}
    {query.error && !(unsaved && query.to === billing.plan) && <p role="alert" className="my-4 text-sm text-danger-fg">{query.error === "invoice"
      ? "We couldn’t open that invoice for payment. Check your invoice history or try again."
      : query.error === "restart" ? "We couldn’t open a restart checkout. Sign in as the subscribing owner and try again."
      : query.error === "restart-wait" ? "Another payment page for this studio was opened a moment ago. Please wait two minutes and try again. You were not charged."
      : query.error === "charge" ? CHARGE_CONSENT_REQUIRED
      : query.error === "consent" ? POLICY_CONSENT_REQUIRED
      : query.error === "terms" ? POLICY_NOT_IN_FORCE
      : query.error === "team_changed" ? "Your team changed. Open Change tier to review who will lose access."
      : query.error === "billing_owner" ? "Only the subscription owner can switch this studio to Solo."
      : query.error === "stale" ? "Your subscription changed. Review the current details before trying again."
      : query.error === "overdue" ? "Pay outstanding invoices before changing tiers."
      : query.error === "cancel_scheduled" ? "Undo the scheduled cancellation before changing tiers."
      : unsaved ? "We couldn’t save your confirmation, so your plan was not changed. Please try again."
      : query.error === "change" ? "We couldn’t complete that change. Review your billing details and try again."
      : "We couldn’t open billing. Please try again."}</p>}
    {query.notice === "restarting" && billing.status === "active" && <p role="status" className="my-4">Your studio is open. <a href="/dashboard" className="underline">Open dashboard</a></p>}
    {query.notice === "settling" && billing.overdue && recovery?.state !== "settled" && <p role="status" className="my-4 text-sm">Check your invoice history for the latest payment.</p>}
    {owed && <PaymentRecoveryPanel billing={billing} recovery={recovery} timezone={tz} formatDate={formatDate} pay={pay}
      moreUnpaid={Boolean(shownInvoice && invoices?.rows.some(row => row.payable && !row.former && row.id !== shownInvoice))} />}
    <section aria-label="Current plan" className="py-6">
      <div className={split}>
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent text-xl font-semibold text-on-accent" aria-hidden="true">H</span>
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2"><h3 className="text-xl font-semibold tracking-tight">{terminal ? "Former " : ""}{plan.label} plan</h3><StatusPill tone={state.tone}>{state.label}</StatusPill></div>
            <p className="text-sm font-medium">{terminal ? "Standard price: " + planPriceLabel(plan.key) : !agreed ? planPriceLabel(plan.key)
              : agreedPriceLabel({ plan: plan.key, months: null }) + (agreed.until ? " until " + formatDate(agreed.until) + ", then " + planPriceLabel(plan.key) : "")}</p>
            {!terminal && waiting?.agreed?.plan === plan.key && <p className={secondary}>Your agreement: {waiting.agreed.headline}</p>}
            {endsOn ? null : !terminal && profile?.ends ? <p className={secondary}>Scheduled to end {formatDate(profile.ends)}.</p>
              : billing.status === "active" && profile?.renews ? <p className={secondary}>Renews {formatDate(profile.renews)}.</p> : null}
          </div>
        </div>
        {billing.status === "active" && !billing.pending && !profile?.ends && <SubscriptionControls kind="tier" {...controls} periodEnd={periodEnd} agreed={agreed !== null} proposed={parsePlanKey(query.plan)} />}
      </div>
      {billing.pending && !terminal && !(unsaved && query.to === billing.pending) && <p role="status" className="mt-4 text-sm">{billing.pending === "cancel"
        ? "We’re scheduling your cancellation with Stripe. Refresh this page to check its status."
        : billing.pending === "resume" ? "We’re undoing your cancellation with Stripe. Refresh this page to check its status."
        : "Your tier change is processing. Refresh this page to check its status. If this message goes away and your plan is the same, the change was not made and you can try again."}</p>}
      {!terminal && <p className="mt-5 text-sm text-fg-muted">{teamAllowance(billing.plan)}. The owner uses one practitioner seat.</p>}
      {(terminal || endsOn) && <div className="mt-4 space-y-3 rounded-lg border border-line bg-surface-sunken p-4 text-sm">
        {terminal && <p role="status">Your subscription is canceled. {freeAgain ? freeNotice ?? "Your studio stays open, because Hone gave you free access." : <>New bookings and chart entries are paused. {RECORDS_KEPT}</>}</p>}
        {endsOn && <p role="status">Your subscription ends on {endsOn}.{!owed && " Your whole team keeps access until then."}</p>}
        {canUndo && <form action={undo}><input type="hidden" name="target" value="resume"/><Button type="submit">Undo cancellation</Button></form>}
        {billing.status === "canceled" && (query.notice === "restarting"
          ? <div><p>Waiting for payment confirmation to reopen {studio.name}.</p><PaymentConfirmation /></div>
          : <form action={restartSubscription.bind(null, studio.id)} className="grid max-w-prose gap-3"><ChargeConsentCheckbox plan={plan.key} offer={restartOffer} /><PolicyConsentCheckbox /><PendingButton variant="primary" busyLabel="Opening checkout…">{"Restart " + plan.label + ", " + (restartOffer ? agreedPriceLabel(restartOffer) : planPriceLabel(plan.key))}</PendingButton></form>)}
        {terminal && billing.overdue && <div className="space-y-2 border-t border-line pt-3"><p>Paying an old invoice does not reopen the studio. Restarting does.</p>
          <form action={pay}><PendingButton busyLabel="Opening invoice…">Pay outstanding invoice</PendingButton></form></div>}
      </div>}
    </section>
    <section aria-labelledby="billing-payment" className={section}>
      <h3 id="billing-payment" className={sectionTitle + " scroll-mt-32"}>Payment method</h3>
      <div className={split}>
        <div className="flex items-center gap-3">
          <span className="grid h-9 w-12 shrink-0 place-items-center rounded-lg border border-line" aria-hidden="true"><span className="h-4 w-6 rounded border border-current bg-[linear-gradient(transparent_25%,currentColor_25%,currentColor_44%,transparent_44%)]" /></span>
          <div>{profile?.card ? <>
            <div className="flex flex-wrap items-center gap-2"><span className="text-sm font-medium"><span className="capitalize">{profile.card.brand}</span> •••• {profile.card.last4}</span><StatusPill>Default</StatusPill></div>
            <p className={secondary}>Expires {profile.card.expires}</p></> :
            <p className={secondary}>{!profile ? "Card details are temporarily unavailable." : profile.hasMethod ? "Payment method on file with Stripe." : "No payment method on file."}</p>}
          </div>
        </div>
        <form action={updateBillingCard.bind(null, studio.id)}><PendingButton size="sm" busyLabel="Opening Stripe…">{profile && !profile.hasMethod ? "Add card" : "Update card"}</PendingButton></form>
      </div>
      {owed && <p className={secondary}>Stripe opens. Add the new card to your Hone plan there. If the button says Pay and save, it pays the open invoice at once. Then come back here.</p>}
    </section>
    <section aria-labelledby="billing-tax" className={section}>
      <div className={split}><div className="space-y-1"><h3 id="billing-tax" className={sectionTitle}>Billing address and tax ID</h3>
        <p className={secondary}>Your billing address decides the tax on your subscription.</p>
        {profile?.taxIds ? profile.taxIds.length ? profile.taxIds.map((tax, i) => <p key={i} className={secondary}>{tax.type} ending in {tax.last4}</p>) : <p className={secondary}>No tax ID on file.</p>
          : <p className={secondary}>Tax ID details are temporarily unavailable.</p>}</div>
        {editTax && <form action={portal}><Button size="sm" type="submit">Update address or tax ID</Button></form>}
      </div>
    </section>
    <section aria-labelledby="billing-invoices" className={section}>
      <div className={split}><h3 id="billing-invoices" className={sectionTitle}>Invoices</h3>
        <form action={portal}><Button size="sm" variant="quiet" type="submit">View invoices and receipts</Button></form>
      </div>
      {invoices ? <InvoiceHistory key={studio.id + ":" + (invoices.next ?? "")} initial={invoices} studioId={studio.id} timezone={tz}/>
        : <p className={secondary}>Invoice history is temporarily unavailable here. You can still open it in Stripe.</p>}
    </section>
    {!terminal && !cancelAt && billing.pending !== "cancel" && <section aria-labelledby="billing-cancel" className={section}>
      <div className={split}><div className="space-y-1"><h3 id="billing-cancel" className={sectionTitle}>Cancellation</h3>
        <p className={secondary}>Cancel to stop future renewals. {owed ? "You can undo it until the end of the current billing period."
          : "Your whole team keeps access until the end of the current billing period, and you can undo it until then."}</p></div>
        <SubscriptionControls kind="cancel" {...controls} owed={owed} periodEnd={periodEnd}/></div>
    </section>}
  </section>;
}
