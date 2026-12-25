import type { ReactNode } from "react";
import { AddPricingForm } from "@/components/add-pricing-form";
import { CheckoutButton } from "@/components/checkout-button";
import { COLLECT_BALANCE_LABEL } from "@/lib/billing/part-paid";
import { PaymentMethodCard } from "@/components/payment-method-card";
import { PendingButton } from "@/components/pending-button";
import { PendingLink } from "@/components/pending-link";
import { ProfilePanel } from "@/components/profile-panel";
import { buttonClasses } from "@/components/ui/button";
import { cx, FOCUS_RING, TEXT_LINK_FEEDBACK } from "@/components/ui/control-base";
import type { checkConsentTemplatesForStudio, getLatestSignaturesForPractitionerView } from "@/lib/consent/queries";
import type { ActiveCardSummary } from "@/lib/payment-methods/queries";
import type { ClientPricing } from "@/lib/types/database";
import { STATEMENT_MONEY_LABELS } from "@/lib/billing/visit-money";
import type { BillingView } from "./billing-data";
import { EmptyState, SplitWide, TabContent, TabIcon, TabTop, Tag } from "./tab-layout";

type ConsentTemplate = Extract<Awaited<ReturnType<typeof checkConsentTemplatesForStudio>>, { status: "ok" }>["templates"][number];
type LatestSignature = Awaited<ReturnType<typeof getLatestSignaturesForPractitionerView>>[number];
type PricingAction = (formData: FormData) => void | Promise<void>;
type AddPricingAction = Parameters<typeof AddPricingForm>[0]["action"];

export type BillingTabProps = {
  clientId: string;
  clientName: string;
  billing: BillingView | null;
  receipts?: ReactNode;
  activeCard: ActiveCardSummary | null;
  consentTemplates: ConsentTemplate[];
  latestSignatures: LatestSignature[];
  cardSetupKeyOk: boolean;
  pricing: ClientPricing[];
  canEditPricing: boolean;
  deletePricingAction: PricingAction;
  addPricingAction: AddPricingAction;
};

function formatPrice(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function cardAuthorizationState(consentTemplates: ConsentTemplate[], latestSignatures: LatestSignature[]) {
  const cardAuthTemplate = consentTemplates.find(
    (t) => t.is_live === true && t.status === "active" && t.form_type === "card_authorization",
  );
  const matchingSignature = cardAuthTemplate
    ? latestSignatures.find((s) => s.template_id === cardAuthTemplate.id)
    : null;
  return {
    cardAuthorizationTemplateExists: cardAuthTemplate != null,
    cardAuthorizationSigned: matchingSignature != null,
    cardAuthorizationOutOfDate:
      cardAuthTemplate != null &&
      matchingSignature != null &&
      matchingSignature.template_version !== cardAuthTemplate.version,
    authorizationSignedAt: matchingSignature ? matchingSignature.signed_at : null,
  };
}

const STATEMENT_HREF = (clientId: string) => `/financials/statements/${encodeURIComponent(clientId)}?view=history`;

function MetricBar({ billing }: { billing: Extract<BillingView, { ok: true }> }) {
  const cells: Array<[string, string, string, string | null]> = [
    ["billing-net-collected", STATEMENT_MONEY_LABELS.net, billing.netCollected, `${STATEMENT_MONEY_LABELS.collected} ${billing.grossCollected} · ${STATEMENT_MONEY_LABELS.refunded} ${billing.refunded}`],
    ["billing-outstanding", "Outstanding", billing.outstanding, billing.outstandingTax],
    ["billing-payments-recorded", "Payments recorded", String(billing.paymentsRecorded), null],
  ];
  return (
    <div data-testid="billing-metrics" className="grid grid-cols-3 overflow-hidden rounded-lg border border-line bg-surface">
      {cells.map(([id, label, value, detail]) => (
        <div key={id} data-testid={id} className="min-w-0 border-r border-line p-3 last:border-r-0 md:p-[17px]">
          <span className="block text-[10px] font-semibold uppercase leading-normal tracking-[0.075em] text-fg-muted">{label}</span>
          <strong className="mt-1 block text-[17px] font-semibold tabular-nums tracking-[-0.8px] text-fg [overflow-wrap:anywhere] min-[391px]:text-xl md:text-2xl">
            {value}
          </strong>
          {detail ? <span data-testid={id === "billing-outstanding" ? "billing-outstanding-tax" : "billing-collected-breakdown"} className="mt-1 block text-xs tabular-nums text-fg-muted [overflow-wrap:anywhere]">{detail}</span> : null}
        </div>
      ))}
    </div>
  );
}

function PaymentHistory({ clientId, billing }: { clientId: string; billing: BillingView }) {
  if (!billing.ok) {
    return (
      <ProfilePanel title="Payment history" description="Recorded payments and outstanding balances" testId="billing-payment-history">
        <p role="alert" className="text-sm text-fg">{billing.message}</p>
      </ProfilePanel>
    );
  }
  return (
    <ProfilePanel title="Payment history" description="Recorded payments and outstanding balances" testId="billing-payment-history">
      {billing.rows.length === 0 ? (
        <EmptyState icon={<TabIcon name="credit" className="size-5" />} title={billing.offDocumentNotice ? "No completed visit has a payment yet" : "No payments recorded"}>
          Payments will appear after a session is checked out.
        </EmptyState>
      ) : (
        <div className="-mx-1 overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs md:text-[13px]">
            <thead>
              <tr className="bg-surface-sunken text-xs text-fg-muted">
                <th scope="col" className="border-b border-line px-[5px] py-2.5 font-medium md:px-[9px] md:py-3">Date / treatment</th>
                <th scope="col" className="border-b border-line px-[5px] py-2.5 font-medium md:px-[9px] md:py-3">Method</th>
                <th scope="col" className="border-b border-line px-[5px] py-2.5 font-medium md:px-[9px] md:py-3">Status</th>
                <th scope="col" className="border-b border-line px-[5px] py-2.5 text-right font-medium md:px-[9px] md:py-3">Amount</th>
              </tr>
            </thead>
            <tbody>
              {billing.rows.map((r) => (
                <tr key={r.key} data-testid="billing-row">
                  <td className="border-b border-line px-[5px] py-2.5 align-middle md:px-[9px] md:py-3">
                    <strong className="font-semibold text-fg">{r.title}</strong>
                    <div className="text-[11px] text-fg-muted">
                      <time dateTime={r.localDate}>{r.dateLabel}</time>
                    </div>
                    {r.balance && <div data-testid="billing-row-balance" className="text-xs tabular-nums text-fg">{r.balance}</div>}
                    {r.balance && <CheckoutButton appointmentId={r.appointmentId} status="completed" label={COLLECT_BALANCE_LABEL} variant="compact" />}
                  </td>
                  <td className="border-b border-line px-[5px] py-2.5 align-middle md:px-[9px] md:py-3">{r.method}</td>
                  <td className="border-b border-line px-[5px] py-2.5 align-middle md:px-[9px] md:py-3">
                    <Tag tone={r.tone} className="whitespace-normal">{r.status}</Tag>
                  </td>
                  <td className="border-b border-line px-[5px] py-2.5 text-right align-middle md:px-[9px] md:py-3">
                    <div className="tabular-nums text-fg">
                      {r.amount ?? <span className="text-fg-muted">None</span>}
                    </div>
                    <PendingLink
                      href={STATEMENT_HREF(clientId)}
                      pendingLabel="Opening the statement…"
                      aria-label={`View ${r.title} on ${r.dateLabel} in the statement`}
                      className={cx("inline-flex min-h-[44px] min-w-[44px] items-center justify-end text-xs font-medium text-fg", TEXT_LINK_FEEDBACK)}
                    >
                      View
                    </PendingLink>
                    {(billing.receiptLinks?.get(r.appointmentId) ?? []).map((link) => (
                      <PendingLink
                        key={link.key}
                        href={link.href}
                        pendingLabel="Opening the receipt…"
                        aria-label={`${link.label}, ${r.title} on ${r.dateLabel}`}
                        data-testid="billing-row-receipt"
                        className={cx("flex min-h-[44px] items-center justify-end text-xs font-medium text-fg", TEXT_LINK_FEEDBACK)}
                      >
                        Receipt
                      </PendingLink>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ProfilePanel>
  );
}

export function BillingTab({
  clientId,
  clientName,
  billing,
  receipts,
  activeCard,
  consentTemplates,
  latestSignatures,
  cardSetupKeyOk,
  pricing,
  canEditPricing,
  deletePricingAction,
  addPricingAction,
}: BillingTabProps) {
  const auth = cardAuthorizationState(consentTemplates, latestSignatures);
  return (
    <TabContent testId="profile-billing-tab">
      <TabTop
        title="Billing"
        description="Client payments, pricing and statements."
        action={
          <PendingLink
            href={STATEMENT_HREF(clientId)}
            pendingLabel="Opening the statement…"
            className={buttonClasses({ variant: "primary" })}
          >
            View statement
          </PendingLink>
        }
      />
      {billing?.ok && <MetricBar billing={billing} />}
      {billing?.ok && billing.offDocumentNotice && (
        <p role="status" data-testid="billing-off-document-notice" className="text-[13px] text-fg-muted">
          {billing.offDocumentNotice}
        </p>
      )}
      <SplitWide
        asideLabel="Payment method and pricing"
        main={
          <>
            {billing && <PaymentHistory clientId={clientId} billing={billing} />}
            {receipts}
          </>
        }
        aside={
          <>
            <PaymentMethodCard
              clientName={clientName}
              activeCard={activeCard}
              authorizationSignedAt={auth.authorizationSignedAt}
              cardAuthorizationTemplateExists={auth.cardAuthorizationTemplateExists}
              cardAuthorizationSigned={auth.cardAuthorizationSigned}
              cardAuthorizationOutOfDate={auth.cardAuthorizationOutOfDate}
              cardSetupBlockedByEnvironment={!cardSetupKeyOk}
            />
            <ProfilePanel side title="Pricing" description="Client-specific service pricing" testId="billing-pricing">
              {pricing.length === 0 ? (
                <p className="text-xs text-fg-muted">No custom pricing. Studio defaults apply.</p>
              ) : (
                <ul className="flex flex-col">
                  {pricing.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-2.5 border-t border-line py-2.5 text-[13px] first:border-t-0 first:pt-0">
                      <div className="min-w-0 flex-1">
                        <div className="[overflow-wrap:anywhere]">{p.service_name}</div>
                        {p.notes && <div className="text-[11px] text-fg-muted">{p.notes}</div>}
                      </div>
                      <strong className="tabular-nums">{formatPrice(p.price_cents)}</strong>
                      {canEditPricing && (
                        <form action={deletePricingAction}>
                          <input type="hidden" name="id" value={p.id} />
                          <input type="hidden" name="client_id" value={clientId} />
                          <PendingButton variant="secondary" size="sm" aria-label={`Delete ${p.service_name} pricing`}>
                            ✕
                          </PendingButton>
                        </form>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {canEditPricing && (
                <details className="group mt-3">
                  <summary
                    className={cx(
                      buttonClasses({ variant: "secondary", size: "sm" }),
                      "w-fit cursor-pointer list-none [&::-webkit-details-marker]:hidden",
                      FOCUS_RING,
                    )}
                  >
                    Add pricing
                  </summary>
                  <div className="mt-3">
                    <AddPricingForm clientId={clientId} action={addPricingAction} />
                  </div>
                </details>
              )}
            </ProfilePanel>
          </>
        }
      />
    </TabContent>
  );
}
