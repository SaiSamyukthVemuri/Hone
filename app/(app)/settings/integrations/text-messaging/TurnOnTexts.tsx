"use client";

import { useActionState } from "react";
import { PendingButton } from "@/components/pending-button";
import { Card } from "@/components/ui/card";
import { TURN_ON_TEXTS } from "@/lib/sms/shared-texting";
import { turnOnTextsAction } from "./turn-on-actions";

const SMS_TERMS = "SMS Terms";

// Constraint: every line comes from the constant the server records as the owner's agreement.
export function TurnOnTexts() {
  const [answer, turnOn] = useActionState(turnOnTextsAction, { message: null });
  const [before, after] = TURN_ON_TEXTS.agreement.split(SMS_TERMS);
  return (
    <Card as="section" aria-labelledby="turn-on-texts" data-testid="turn-on-texts" className="flex flex-col gap-4">
      <h2 id="turn-on-texts" className="text-base font-semibold">Text your clients</h2>
      <div className="flex flex-col gap-2 text-sm">
        {TURN_ON_TEXTS.lines.map((line) => <p key={line}>{line}</p>)}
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
