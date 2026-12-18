"use client";

import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import type { DeskResult } from "@/lib/desk/booking";
import { DESK_METHOD_LABEL, DESK_OWNER_SETTLED_TEXT, type DeskCheckout as DeskCheckoutState, type DeskPaymentMethod } from "@/lib/desk/checkout";
import { formatMoney } from "@/lib/billing/payment-jurisdiction";
import { getDeskCheckoutAction, recordDeskPaymentAction } from "./checkout-actions";

// Security: in-person payments at the quote only; refunds, waivers, prices, card and split stay owner-only.
export function DeskCheckout({ studioId, appointmentId }: { studioId: string; appointmentId: string }) {
  const [state, setState] = useState<DeskResult<{ checkout: DeskCheckoutState }> | null>(null);
  const [method, setMethod] = useState<DeskPaymentMethod | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const [pending, start] = useTransition();
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let current = true;
    getDeskCheckoutAction({ studioId, appointmentId })
      .then((r) => { if (current) setState(r); })
      .catch(() => { if (current) setState({ ok: false, error: "Checkout is unavailable for this appointment right now." }); });
    return () => { current = false; };
  }, [studioId, appointmentId, reload]);

  if (!state) return <p role="status" className="mt-4 text-sm">Loading checkout…</p>;
  if (!state.ok) return <p role="alert" className="mt-4 text-sm">{state.error}</p>;
  const c = state.checkout;
  const body = (() => {
    if (c.payment === "paid") return <p className="text-sm" data-testid="desk-checkout-paid">Paid · {DESK_METHOD_LABEL[c.settledMethod as DeskPaymentMethod] ?? "recorded by the studio"}</p>;
    if (c.payment === "partial" && c.remainingCents !== null) {
      return <p className="text-sm" data-testid="desk-checkout-partial">Part paid: {formatMoney(c.remainingCents, c.currency)} still owed. Ask the studio owner before taking the rest.</p>;
    }
    const ownerSettled = DESK_OWNER_SETTLED_TEXT[c.payment];
    if (ownerSettled) return <p className="text-sm" data-testid="desk-checkout-owner-settled">{ownerSettled}</p>;
    if (c.payment === "card") return <p className="text-sm">A card payment is in progress or taken for this visit. The studio owner handles it.</p>;
    if (c.payment === "billed") return <p className="text-sm">This visit uses split payments. The studio owner takes its payments.</p>;
    if (c.appointmentStatus !== "completed") return <p className="text-sm">Checkout opens once the visit is completed.</p>;
    if (c.amountCents === null) return <p className="text-sm">This visit has no price set. The studio owner must set it first.</p>;
    if (c.amountCents === 0) return <p className="text-sm">Nothing is due for this visit.</p>;
    const amount = c.amountCents;
    const due = formatMoney(amount, c.currency);
    return <>
      <p className="text-sm">Amount due <span className="font-semibold" data-testid="desk-checkout-amount">{due}</span></p>
      <fieldset className="mt-3" disabled={pending}>
        <legend className="text-sm text-fg-muted">How did the client pay?</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {c.methods.map((m) => (
            <label key={m} className="inline-flex min-h-11 items-center gap-2 rounded-md border border-line px-3 text-sm">
              <input type="radio" name="desk-pay-method" value={m} checked={method === m} onChange={() => { setMethod(m); setConfirming(false); setNotice(null); }} />
              {DESK_METHOD_LABEL[m]}
            </label>
          ))}
        </div>
      </fieldset>
      {!confirming ? (
        <Button type="button" className="mt-3" disabled={!method || pending} onClick={() => setConfirming(true)}>Record payment</Button>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button type="button" variant="primary" disabled={!method || pending} onClick={() => {
            if (!method) return;
            start(async () => {
              const r = await recordDeskPaymentAction({ studioId, appointmentId, method, amountCents: amount }).catch(() => ({ ok: false, code: "unavailable", message: "We couldn't confirm whether the payment was recorded. Reload the visit before trying again." }));
              setNotice({ ok: r.ok, message: r.message });
              setConfirming(false);
              setReload((n) => n + 1);
            });
          }}>{`Confirm ${method ? DESK_METHOD_LABEL[method] : ""} · ${due}`}</Button>
          <Button type="button" variant="quiet" disabled={pending} onClick={() => setConfirming(false)}>Back</Button>
        </div>
      )}
    </>;
  })();
  return <section aria-labelledby="desk-checkout-title" className="mt-5 border-t border-line pt-4" data-testid="desk-checkout">
    <h3 id="desk-checkout-title" className="text-base font-semibold">Checkout</h3>
    <div className="mt-2">{body}</div>
    {pending && <p role="status" className="mt-2 text-sm">Recording…</p>}
    {notice && <p role={notice.ok ? "status" : "alert"} className="mt-2 text-sm">{notice.message}</p>}
  </section>;
}
