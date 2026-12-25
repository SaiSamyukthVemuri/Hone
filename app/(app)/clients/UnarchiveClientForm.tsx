"use client";

import { useRef, useState, useTransition } from "react";
import { PendingButton } from "@/components/pending-button";
import { actionFailureMessage, isActionFailure, type ActionResult } from "@/lib/actions/action-result";

export function UnarchiveClientForm({ action, clientId, variant, size, busyLabel, failureMessage, children }: {
  action: (formData: FormData) => Promise<ActionResult>;
  clientId: string;
  variant: "primary" | "secondary";
  size?: "sm";
  busyLabel?: string;
  failureMessage?: string;
  children: React.ReactNode;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const submitting = useRef(false);
  return (
    <form
      action={action as unknown as (formData: FormData) => Promise<void>}
      onSubmit={(event) => {
        event.preventDefault();
        if (submitting.current) return;
        submitting.current = true;
        const data = new FormData(event.currentTarget);
        setError(null);
        startTransition(async () => {
          try {
            const result = await action(data);
            if (isActionFailure(result)) startTransition(() => setError(result.error));
          } catch (err) {
            if (String((err as { digest?: unknown } | null)?.digest ?? "").startsWith("NEXT_REDIRECT")) throw err;
            startTransition(() => setError(actionFailureMessage(err, failureMessage ?? "Could not unarchive this client. Check your connection and try again.")));
          } finally {
            submitting.current = false;
          }
        });
      }}
    >
      <input type="hidden" name="client_id" value={clientId} />
      <PendingButton variant={variant} size={size} busyLabel={busyLabel} pending={pending}>
        {children}
      </PendingButton>
      {error ? <p role="alert" className="mt-1 text-xs text-danger-solid">{error}</p> : null}
    </form>
  );
}
