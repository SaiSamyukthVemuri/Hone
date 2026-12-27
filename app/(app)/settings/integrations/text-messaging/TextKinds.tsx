"use client";

import { useActionState } from "react";
import { PendingButton } from "@/components/pending-button";
import { Card } from "@/components/ui/card";
import { TEXT_CHOICE_SHOWN, TEXT_KINDS, type TextChoice } from "@/lib/sms/text-kinds";
import { saveTextChoiceAction } from "./actions";

export function TextKindsFields({ choice }: { choice: TextChoice }) {
  return (
    <fieldset data-testid="text-kinds" className="flex flex-col">
      <legend className="text-sm font-medium">Texts your clients get</legend>
      <p className="text-sm text-fg-muted">These start once your number is approved and Hone has turned texts on, for clients who agreed to texts.</p>
      <input type="hidden" name={TEXT_CHOICE_SHOWN} value="yes" />
      {TEXT_KINDS.map(({ key, label }) => (
        <label key={key} className="flex min-h-[44px] items-center gap-3 text-sm">
          <input type="checkbox" name={key} value="yes" defaultChecked={choice[key]} className="size-4 shrink-0" />
          <span>{label}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function TextKindsCard({ choice }: { choice: TextChoice }) {
  const [answer, save] = useActionState(saveTextChoiceAction, { ok: true, message: null });
  return (
    <Card as="section" data-testid="text-kinds-card">
      <form action={save} className="flex flex-col gap-3">
        <TextKindsFields key={JSON.stringify(choice)} choice={choice} />
        <div className="flex flex-wrap items-center gap-3">
          <PendingButton busyLabel="Saving…">Save</PendingButton>
          {answer.message ? <p role={answer.ok ? "status" : "alert"} className="text-sm">{answer.message}</p> : null}
        </div>
      </form>
    </Card>
  );
}
