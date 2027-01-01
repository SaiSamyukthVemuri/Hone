type StripeRenewalInvoice = {
  id: string;
  live: boolean;
  status: string | null;
  customer: string | null;
  subscription: string | null;
  reason: string | null;
  created: number;
};

export type WrittenOffRenewalAlert = {
  event: "renewal_written_off_still_locked";
  stripeEventId: string;
  details: { attempt_id: string; subscription_id: string; invoice_id: string };
};

export type RenewalRow = { invoice_id: string; paid: boolean };

export type RenewalVoidDeps = {
  readRenewals(attempt: string): Promise<RenewalRow[]>;
  readInvoice(id: string): Promise<StripeRenewalInvoice>;
  recordVoided(command: { p_attempt: string; p_invoice: string; p_paid_invoice: string; p_event: string }): Promise<string>;
  recordWrittenOff(command: { p_attempt: string; p_invoice: string }): Promise<string>;
  alert(alert: WrittenOffRenewalAlert): Promise<boolean>;
};

export type RenewalVoidScope = {
  live: boolean;
  attempt: string;
  subscription: string;
  customer: string;
  eventId: string;
};

function ownRenewal(invoice: StripeRenewalInvoice | undefined, id: string, scope: RenewalVoidScope): invoice is StripeRenewalInvoice {
  return Boolean(invoice) && invoice!.id === id && invoice!.live === scope.live && invoice!.customer === scope.customer &&
    invoice!.subscription === scope.subscription && invoice!.reason === "subscription_cycle";
}

// Constraint: a void counts only against a renewal Stripe created later and shows paid; uncollectible stays owed.
export async function reconcileVoidedRenewals(scope: RenewalVoidScope, deps: RenewalVoidDeps): Promise<void> {
  const rows = await deps.readRenewals(scope.attempt);
  const paidIds = rows.filter((row) => row.paid).map((row) => row.invoice_id);
  const read = new Map<string, Promise<StripeRenewalInvoice>>();
  const fromStripe = (id: string) => {
    if (!read.has(id)) read.set(id, deps.readInvoice(id));
    return read.get(id)!;
  };
  const newestPaidAfter = async (invoice: StripeRenewalInvoice) => {
    let later: StripeRenewalInvoice | null = null;
    for (const paidId of paidIds) {
      const candidate = await fromStripe(paidId);
      if (ownRenewal(candidate, paidId, scope) && candidate.status === "paid" && candidate.created > invoice.created &&
          (!later || candidate.created > later.created)) later = candidate;
    }
    return later;
  };
  for (const { invoice_id: invoiceId } of rows.filter((row) => !row.paid)) {
    const invoice = await fromStripe(invoiceId);
    if (!ownRenewal(invoice, invoiceId, scope)) continue;
    if (invoice.status === "void") {
      const later = await newestPaidAfter(invoice);
      if (later) {
        await deps.recordVoided({ p_attempt: scope.attempt, p_invoice: invoiceId, p_paid_invoice: later.id, p_event: scope.eventId });
      }
    } else if (invoice.status === "uncollectible") {
      await deps.recordWrittenOff({ p_attempt: scope.attempt, p_invoice: invoiceId });
      if (!(await newestPaidAfter(invoice))) continue;
      const stored = await deps.alert({
        event: "renewal_written_off_still_locked",
        stripeEventId: scope.eventId,
        details: { attempt_id: scope.attempt, subscription_id: scope.subscription, invoice_id: invoiceId },
      });
      if (!stored) throw new Error("billing_alert_unavailable");
    }
  }
}
