"use client";

import { useState, useTransition, type ReactNode } from "react";
import { OnlyOnceStarted } from "@/components/forms/only-once-started";
import { SaveStatus, useSaveFeedback } from "@/components/settings/save-status";
import { SwitchRow } from "@/components/ui/switch";
import { actionFailureMessage, type ActionResult } from "@/lib/actions/action-result";

export type NotificationChoice<Key extends string> = {
  key: Key;
  label: ReactNode;
  helper?: string;
  forceOff?: boolean;
};

export function NotificationSwitches<Key extends string>({
  initial, choices, saveAction, savedLabel,
}: {
  initial: Record<Key, boolean>;
  choices: readonly NotificationChoice<Key>[];
  saveAction: (form: FormData) => Promise<ActionResult>;
  savedLabel: string;
}) {
  const [values, setValues] = useState(initial);
  const [pending, startTransition] = useTransition();
  const [changing, setChanging] = useState<Key | null>(null);
  const feedback = useSaveFeedback();

  function toggle(key: Key) {
    const next = { ...values, [key]: !values[key] };
    setValues(next);
    setChanging(key);
    feedback.saving();
    const form = new FormData();
    for (const choice of choices) form.set(choice.key, !choice.forceOff && next[choice.key] ? "true" : "false");
    startTransition(async () => {
      try {
        const result = await saveAction(form);
        if (result.ok) return feedback.saved();
        setValues(values);
        feedback.failed(result.error);
      } catch (error) {
        setValues(values);
        feedback.failed(actionFailureMessage(error));
      }
    });
  }

  return (
    <>
      <OnlyOnceStarted>
        <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line">
          {choices.map(({ key, label, helper, forceOff }) => (
            <li key={key}>
              <SwitchRow
                label={label}
                description={helper}
                checked={!forceOff && values[key]}
                disabled={forceOff || (pending && changing !== key)}
                pending={pending && changing === key}
                onChange={() => toggle(key)}
                className="px-4 py-3"
              />
            </li>
          ))}
        </ul>
      </OnlyOnceStarted>
      <SaveStatus state={feedback.state} savedLabel={savedLabel} />
    </>
  );
}
