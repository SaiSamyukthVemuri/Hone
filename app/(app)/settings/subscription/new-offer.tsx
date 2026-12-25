"use client";

import { useActionState } from "react";
import { AgreementRows } from "@/components/agreement-rows";
import { PolicyConsentCheckbox } from "@/components/billing/policy-consent";
import { Button } from "@/components/ui/button";
import type { Statement } from "@/lib/commercial/statement";
import { acceptNewOfferAction } from "./offer-actions";

export function NewOffer({ studioId, offer, running }: { studioId: string; offer: { agreementId: string; statement: Statement; paid: boolean }; running: boolean }) {
  const [state, action, pending] = useActionState(acceptNewOfferAction.bind(null, studioId, offer.agreementId), null);
  const { statement } = offer;
  return (
    <section aria-labelledby="new-offer" className="max-w-3xl rounded-lg border border-line-strong p-4 sm:p-6">
      <h2 id="new-offer" className="text-lg font-semibold tracking-tight">A new offer from Hone</h2>
      <p className="mt-2 text-base font-medium">{statement.headline}</p>
      <div className="mt-4"><AgreementRows rows={statement.rows} /></div>
      <ul className="mt-4 flex flex-col gap-2 text-sm leading-relaxed text-fg-muted">{statement.sentences.map((sentence) => <li key={sentence}>{sentence}</li>)}</ul>
      <form action={action} className="mt-5 grid gap-4 border-t border-line pt-4">
        <p className="text-sm">Nothing changes until you accept. You can also leave it, and keep what you have now.</p>
        <PolicyConsentCheckbox />
        {state?.error ? <p role="alert" className="text-sm text-danger-fg">{state.error}</p> : null}
        <div><Button type="submit" variant="primary" pending={pending} busyLabel="Accepting">{offer.paid && !running ? "Accept and go to payment" : "Accept this offer"}</Button></div>
      </form>
    </section>
  );
}
