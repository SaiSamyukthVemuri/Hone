import { FormattedDateTime } from "@/components/formatted-date-time";
import { ErrorState } from "@/components/ui/feedback-state";
import { readSubscriptions } from "@/lib/admin/console-reads";
import { readStripeBilling } from "@/lib/admin/renewals";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { PLANS, planPriceLabel, subscriptionMoney } from "@/lib/subscriptions/plans";
import type { InvoiceRow } from "@/lib/subscriptions/billing-overview";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { LIST } from "../../studio-parts";
import { NextDate, StripeLink, SubscriptionStatus } from "../../subscription-parts";

const INVOICE: Record<InvoiceRow["status"], string> = { paid: "Paid", open: "Not paid yet", uncollectible: "Given up by Stripe", void: "Voided" };
const PENDING = { cancel: "The owner asked to cancel", resume: "The owner asked to keep it" } as const;

export async function SubscriptionSection({ studioId }: { studioId: string }) {
  await requirePlatformAdmin();
  const rows = await readSubscriptions(createAdminClient(), studioId);
  const heading = <h2 className="mb-3 text-lg font-semibold tracking-tight">Subscription</h2>;
  if (!rows) return <section>{heading}<ErrorState title="The subscription could not be read" description="Reload the page before you decide anything." /></section>;
  const sub = rows[0];
  if (!sub) return null;
  const stripe = await readStripeBilling(sub);
  const billing = stripe?.answer ?? null;
  const live = stripe?.live ?? false;
  return (
    <section data-testid="admin-subscription">
      {heading}
      <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4 text-sm">
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="font-medium">{PLANS[sub.plan].label}, {planPriceLabel(sub.plan)}</span>
          <SubscriptionStatus status={sub.status} />
          <span className="text-fg-muted"><NextDate subscription={sub} renewsAt={billing?.renewsAt} /></span>
        </p>
        {sub.pending === "cancel" || sub.pending === "resume" ? <p>{PENDING[sub.pending]}. Stripe has not confirmed it yet.</p> : sub.pending ? <p>The owner asked to change to {PLANS[sub.pending].label}. Stripe has not confirmed it yet.</p> : null}
        {billing ? <p>{billing.hasCard ? "A card is on file." : "No card is on file."}</p> : <p className="text-fg-muted">{stripe ? "Stripe did not answer, so the card and the invoices are unknown." : "Hone has no Stripe key for its subscriptions here, so the card and the invoices are unknown."}</p>}
        <p className="text-fg-muted">Only the owner can change or cancel the plan, in Settings, Subscription.</p>
        {stripe ? (
          <p className="flex flex-wrap gap-2">
            <StripeLink live={live} kind="subscriptions" id={sub.subscription}>Subscription in Stripe</StripeLink>
            <StripeLink live={live} kind="customers" id={sub.customer}>Customer in Stripe</StripeLink>
          </p>
        ) : null}
      </div>
      {billing && billing.invoices.length > 0 ? (
        <>
          <h3 className="mb-2 mt-4 text-sm font-medium">Latest invoices</h3>
          <ul className={LIST}>
            {billing.invoices.map((invoice) => (
              <li key={invoice.id} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2 text-sm">
                <span className="w-28"><FormattedDateTime iso={new Date(invoice.date * 1000).toISOString()} format="date" /></span>
                <span className="w-24 tabular-nums">{subscriptionMoney(invoice.total, invoice.currency)}</span>
                <span className="flex-1 text-fg-muted">{INVOICE[invoice.status]}</span>
                <StripeLink live={live} kind="invoices" id={invoice.id}>Stripe</StripeLink>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
