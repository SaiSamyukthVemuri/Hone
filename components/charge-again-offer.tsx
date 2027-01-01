"use client";

import { useState } from "react";
import { CheckoutFeeFields, splitBillFeeFields, useCheckoutFeeDraft } from "@/components/checkout-fee-fields";
import type { PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { startSplitBillAction, type SplitState } from "@/app/(app)/visit-payment-actions";

export function ChargeAgainOffer({ appointmentId, quotedCents, currency, onStarted }: {
  appointmentId: string;
  quotedCents: number;
  currency: PaymentCurrency | null;
  onStarted: (state: SplitState) => void;
}) {
  const [draft, setDraft] = useCheckoutFeeDraft(quotedCents);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!draft) return null;

  async function start() {
    const fee = splitBillFeeFields(draft, quotedCents, "charging again");
    if (!fee.ok) { setNote(fee.message); return; }
    const f = new FormData();
    f.set("appointment_id", appointmentId);
    for (const [k, v] of Object.entries(fee.fields)) f.set(k, v);
    setBusy(true);
    try {
      const r = await startSplitBillAction(f);
      setNote(r.ok ? null : r.note.message);
      if (r.state) onStarted(r.state);
    } catch {
      setNote("That did not go through and nothing was charged. Reload the page and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 flex flex-col gap-3 border-t border-neutral-200 pt-3 dark:border-neutral-800" data-testid="charge-again-offer">
      <p className="text-sm text-neutral-700 dark:text-neutral-300">
        The card payment for this visit was refunded in full. You can charge the client again as a new payment. The refunded payment stays in this visit&apos;s history.
      </p>
      <CheckoutFeeFields draft={draft} onChange={setDraft} currency={currency} showReceived={false} showDue={false} disabled={busy} />
      <button
        type="button"
        data-testid="charge-again-start"
        disabled={busy}
        onClick={() => void start()}
        className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-neutral-300 px-4 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
      >
        Charge again
      </button>
      {note && <p role="alert" data-testid="charge-again-note" className="text-sm text-red-700 dark:text-red-400">{note}</p>}
    </div>
  );
}
