"use client";

import { forwardRef, useImperativeHandle, useMemo, useRef, useState } from "react";
import { CardElement, Elements, useElements, useStripe } from "@stripe/react-stripe-js";
import { loadStripe } from "@stripe/stripe-js";
import type { FirstVisitCardFieldHandle, FirstVisitCardFieldProps } from "@/lib/booking/card-slot-contract";
import { beginFirstVisitCard, checkFirstVisitCard } from "@/app/book/[slug]/first-visit-card-actions";
import { pollForCardPersistence } from "@/lib/payments/card-finalization";

type Outcome = Awaited<ReturnType<FirstVisitCardFieldHandle["confirm"]>>;
const fail = (message: string): Outcome => ({ ok: false, message });
const pending = "Your card is still being verified. Try again to check its status. Your appointment isn’t confirmed yet.";

const CardField = forwardRef<FirstVisitCardFieldHandle, FirstVisitCardFieldProps>(function CardField(props, ref) {
  const elements = useElements();
  const stripe = useStripe();
  const [optedIn, setOptedIn] = useState(false);
  const selected = props.policy === "required" || optedIn;
  const [error, setError] = useState("");
  const [started, setStarted] = useState(false);
  const running = useRef<Promise<Outcome> | null>(null);
  const lastHold = useRef<string | null>(null);
  const waiting = useRef<string | null>(null);

  async function save(holdId: string): Promise<Outcome> {
    if (!selected) return { ok: true };
    const field = elements?.getElement(CardElement);
    if (!stripe || !field) return fail("Card entry is loading. Try again in a moment.");
    if (holdId !== lastHold.current) {
      waiting.current = null;
      lastHold.current = holdId;
    }
    setStarted(true);
    if (!waiting.current) {
      const setup = await beginFirstVisitCard(holdId);
      if (setup.kind === "not_required") return { ok: true };
      if (setup.kind === "error") return fail(setup.message);
      if (setup.kind === "ready") {
        if (setup.stripeAccountId !== props.stripeAccountId) return fail("The studio’s payment settings changed. Reload this page.");
        const result = setup.resume
          ? await stripe.confirmCardSetup(setup.clientSecret)
          : await stripe.confirmCardSetup(setup.clientSecret, { payment_method: { card: field } });
        if (result.error || result.setupIntent?.id !== setup.setupIntentId) {
          return fail("Your card wasn’t verified. Check your details and complete any bank authentication, then try again.");
        }
      }
      waiting.current = setup.setupIntentId;
    }
    const result = await pollForCardPersistence({
      setupIntentId: waiting.current,
      confirm: async (id) => ({ ok: true as const, state: await checkFirstVisitCard(id, holdId) }),
    });
    if (result.outcome === "saved" || result.outcome === "not_required") return { ok: true };
    if (result.outcome === "pending") waiting.current = null;
    return fail(result.outcome === "pending" ? pending : "Your reservation or authorization changed. Please start again.");
  }

  useImperativeHandle(ref, () => ({
    confirm(holdId) {
      if (!running.current) {
        running.current = save(holdId).catch(() => fail(pending)).finally(() => { running.current = null; });
      }
      return running.current;
    },
  }));

  return (
    <section className="space-y-3" aria-label="Card on file">
      {props.policy === "optional" ? (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={selected} disabled={props.disabled || started} onChange={(event) => {
            setOptedIn(event.target.checked);
            props.onChange({ selected: event.target.checked, complete: !event.target.checked });
          }} />
          Save a card for this visit (optional)
        </label>
      ) : <h3 className="font-medium">Card on file required</h3>}
      {selected && <>
        <p>Stripe securely saves your card. You won’t be charged when you book.</p>
        <div className="rounded-lg border p-4">
          <CardElement options={{ disabled: props.disabled }} onChange={(event) => {
            setError(event.error?.message ?? "");
            props.onChange({ selected: true, complete: event.complete });
          }} />
        </div>
        {error && <p role="alert">{error}</p>}
      </>}
    </section>
  );
});

const FirstVisitCardField = forwardRef<FirstVisitCardFieldHandle, FirstVisitCardFieldProps>(function FirstVisitCardField(props, ref) {
  const stripe = useMemo(() => loadStripe(props.publishableKey, { stripeAccount: props.stripeAccountId }),
    [props.publishableKey, props.stripeAccountId]);
  return <Elements stripe={stripe} key={props.stripeAccountId}><CardField {...props} ref={ref} /></Elements>;
});
export default FirstVisitCardField;
