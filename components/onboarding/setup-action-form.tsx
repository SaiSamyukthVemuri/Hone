"use client";

import { useActionState, type ReactNode } from "react";

import { continueSetupAction, finishSetupAction, type SetupActionState } from "@/app/(app)/getting-started/actions";
import { PendingButton } from "@/components/pending-button";
import type { ButtonVariant } from "@/components/ui/button";
import { isServerActionTransportFailure } from "@/lib/reliability/server-action-transport";
import type { SetupStepKey } from "@/lib/onboarding/setup-guide";

type Action = (previous: SetupActionState, form: FormData) => Promise<SetupActionState>;

const ACTIONS: Record<"continue" | "finish", Action> = { continue: continueSetupAction, finish: finishSetupAction };

const LOST_CONNECTION = "Could not reach Hone. Check your connection and try again.";

export function SetupActionForm({
  action = "continue",
  from,
  hold,
  variant = "primary",
  children,
}: {
  action?: "continue" | "finish";
  from?: { key: SetupStepKey; path: string };
  hold?: () => string | null;
  variant?: ButtonVariant;
  children: ReactNode;
}) {
  const [state, submit] = useActionState<SetupActionState, FormData>(async (previous, form) => {
    const held = hold?.();
    if (held) return { message: held };
    try {
      return await ACTIONS[action](previous, form);
    } catch (error) {
      if (!isServerActionTransportFailure(error)) throw error;
      return { message: LOST_CONNECTION };
    }
  }, null);

  return (
    <form action={submit} className="flex flex-col items-start gap-2">
      {from ? (
        <>
          <input type="hidden" name="from" value={from.key} />
          <input type="hidden" name="path" value={from.path} />
        </>
      ) : null}
      <PendingButton variant={variant}>{children}</PendingButton>
      <p role="status" className="text-sm text-warning-fg empty:hidden">
        {state?.message}
      </p>
    </form>
  );
}
