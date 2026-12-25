"use client";

import { useActionState, useState } from "react";
import { AgreementRows } from "@/components/agreement-rows";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { Button } from "@/components/ui/button";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import type { OpenOffer } from "@/lib/commercial/owner-offers";
import { HONE_CONTACT } from "@/lib/commercial/statement";
import { acceptOfferAction } from "./actions";

export function OfferPanel({ offer, email }: { offer: OpenOffer; email: string }) {
  const [state, formAction, pending] = useActionState(acceptOfferAction, null);
  const [agreed, setAgreed] = useState(false);
  const { statement } = offer;
  const link = cx("rounded-sm underline underline-offset-2", FOCUS_RING);
  return (
    <>
      <p className="mt-2 text-sm leading-relaxed text-fg-muted">
        {offer.paid ? "Read your plan and agreement, then accept and add your card." : "Read your plan and agreement, then accept to open the studio."} You are signed in as <span className="break-all text-fg">{email}</span>.
      </p>
      <p className="mt-5 text-base font-medium">{statement.headline}</p>
      <div className="mt-4"><AgreementRows rows={statement.rows} /></div>
      <ul className="mt-4 flex flex-col gap-2 text-sm leading-relaxed text-fg-muted">
        {statement.sentences.map((sentence) => <li key={sentence}>{sentence}</li>)}
      </ul>
      <form action={formAction} className="mt-6 flex flex-col gap-4 border-t border-line pt-5">
        <input type="hidden" name="agreement_id" value={offer.agreementId} />
        <input type="hidden" name="studio" value={offer.studioId} />
        <label className="flex min-h-[44px] cursor-pointer items-start gap-3 text-sm">
          <input type="checkbox" name="consent" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} className={cx("mt-0.5 size-5 shrink-0 accent-accent", FOCUS_RING)} />
          <span>
            I accept this agreement, the <a href="/terms" className={link} target="_blank" rel="noreferrer">Terms of Service</a> and the{" "}
            <a href="/privacy" className={link} target="_blank" rel="noreferrer">Privacy Policy</a>.
          </span>
        </label>
        {state?.error ? <p role="alert" className="rounded-md bg-danger-surface px-3 py-2 text-sm text-danger-fg">{state.error}</p> : null}
        <Button type="submit" variant="primary" fullWidth disabled={!agreed} pending={pending} busyLabel="Opening your studio">{offer.paid ? "Accept and go to payment" : "Accept and open my studio"}</Button>
        <p className="text-xs text-fg-muted">
          You can accept until <FormattedDateTime iso={offer.expiresAt} />. Questions? Write to <a href={`mailto:${HONE_CONTACT}`} className={link}>{HONE_CONTACT}</a>.
        </p>
      </form>
    </>
  );
}
