"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import { HELD_CHOICES, HELD_REASON_MAX, heldAnswerText, needsRecording, type HeldAnswer, type HeldChoice } from "@/lib/admin/held-choices";
import { recordHeldAgainAction, settleHeldAction } from "./actions";

export function HeldRecord({ attempt, first = null }: { attempt: string; first?: HeldAnswer | null }) {
  const router = useRouter();
  const [answer, setAnswer] = useState(first);
  const [pending, start] = useTransition();
  const again = () => start(async () => setAnswer(await recordHeldAgainAction(attempt).catch((): HeldAnswer => ({ status: "unread" }))));
  const done = answer !== null && "recorded" in answer && !needsRecording(answer);
  return (
    <div className="flex basis-full flex-wrap items-center gap-3">
      {answer ? <p role="status" className="basis-full">{heldAnswerText(answer)}</p> : null}
      {done ? <Button onClick={() => router.refresh()}>Update the list</Button> : <Button variant="primary" pending={pending} onClick={again}>Try again</Button>}
    </div>
  );
}

export function HeldSettle({ attempt, studios, existing }: { attempt: string; studios: { id: string; name: string }[]; existing: boolean }) {
  const [choice, setChoice] = useState<HeldChoice | null>(null);
  const [studio, setStudio] = useState(studios.length === 1 ? studios[0].id : "");
  const [reason, setReason] = useState("");
  const [answer, setAnswer] = useState<HeldAnswer | null>(null);
  const [pending, start] = useTransition();
  const choices = (Object.keys(HELD_CHOICES) as HeldChoice[]).filter((key) => key === "link" ? studios.length > 0 : key === "new" ? !existing : true);
  const run = (work: () => Promise<HeldAnswer>) => start(async () => setAnswer(await work().catch((): HeldAnswer => ({ status: "unread" }))));
  if (answer && "recorded" in answer) return <HeldRecord attempt={attempt} first={answer} />;
  return (
    <details className="basis-full">
      <summary className="flex min-h-11 w-fit cursor-pointer items-center font-medium underline underline-offset-4">Settle this payment</summary>
      <form className="mt-2 flex max-w-prose flex-col gap-4" onSubmit={(event) => { event.preventDefault(); if (choice) run(() => settleHeldAction({ attempt, choice, studio: choice === "link" ? studio : null, reason })); }}>
        <fieldset className="flex flex-col gap-1">
          <legend className="sr-only">What to do</legend>
          {choices.map((key) => (
            <label key={key} className="flex min-h-11 cursor-pointer items-start gap-3 py-1.5">
              <input type="radio" name={"held-" + attempt} required checked={choice === key} onChange={() => { setChoice(key); setAnswer(null); }} className="mt-0.5 size-4 shrink-0" />
              <span><span className="block">{HELD_CHOICES[key].label}</span><span className="block text-xs text-fg-muted">{HELD_CHOICES[key].hint}</span></span>
            </label>
          ))}
        </fieldset>
        {choice === "link" ? (
          <label className="flex flex-col gap-1.5 font-medium">
            Studio
            <select required value={studio} onChange={(event) => setStudio(event.target.value)} className={fieldControlClass()}>
              {studios.length > 1 ? <option value="">Choose a studio</option> : null}
              {studios.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}
            </select>
          </label>
        ) : null}
        <label className="flex flex-col gap-1.5 font-medium">
          Why
          <input required value={reason} onChange={(event) => setReason(event.target.value)} maxLength={HELD_REASON_MAX} className={fieldControlClass()} />
          <span className="text-xs font-normal text-fg-muted">For example what the buyer answered. It is kept in the audit list.</span>
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" pending={pending}>Settle payment</Button>
          <span className="text-fg-muted">This cannot be undone here.</span>
        </div>
        {answer ? <p role="alert" className="text-danger-fg">{heldAnswerText(answer)}</p> : null}
      </form>
    </details>
  );
}
