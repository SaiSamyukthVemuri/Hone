"use client";

import { useActionState } from "react";
import { useRouter } from "next/navigation";
import { PendingButton } from "@/components/pending-button";
import { Card } from "@/components/ui/card";
import { CANADIAN_ENROLLMENT, CANADIAN_OPENING } from "@/lib/sms/canadian-enrollment-copy";
import { TEXTING_HREF } from "@/lib/sms/texting-overview";
import type { CanadianOffer } from "./canadian-offer";
import { turnOnTextsAction } from "./turn-on-actions";

const SMS_TERMS = "SMS Terms";

// Constraint: every line comes from the constant the server records as the owner's agreement.
export function TurnOnTexts({ offer }: { offer: CanadianOffer }) {
  const router = useRouter();
  const [answer, turnOn] = useActionState(async () => {
    try {
      const result = await turnOnTextsAction(offer.proof);
      if (!result.message && offer.managed) router.push(TEXTING_HREF);
      return result;
    } catch {
      return { message: "We couldn’t confirm the change. Reload to check your text settings." };
    }
  }, { message: null });
  const terms = offer.managed ? CANADIAN_ENROLLMENT : CANADIAN_OPENING;
  const [before, after] = terms.agreement.split(SMS_TERMS);
  return (
    <Card as="section" aria-labelledby="turn-on-texts" data-testid="turn-on-texts" className="flex flex-col gap-4">
      <h2 id="turn-on-texts" className="text-base font-semibold">Text your clients</h2>
      <div className="flex flex-col gap-2 text-sm">
        <p className="font-medium">
          {offer.selected.length
            ? "Your current choices are " + offer.selected.join(", ") + "."
            : offer.managed ? "All text types are off. Choose them after you turn on texts." : "All text types are off."}
        </p>
        {terms.lines.map((line) => <p key={line}>{line}</p>)}
        <p className="text-fg-muted">
          {before}
          <a href="/sms-terms" target="_blank" rel="noreferrer" className="underline">{SMS_TERMS}</a>
          {after}
        </p>
      </div>
      <form action={turnOn} className="flex flex-col gap-2">
        <div><PendingButton variant="primary" busyLabel="Turning on…">Turn on texts</PendingButton></div>
        {answer.message ? <p role="alert" className="text-sm text-danger-fg">{answer.message}</p> : null}
      </form>
    </Card>
  );
}
