"use client";

import { useRef, useState, useTransition } from "react";
import { PendingButton } from "@/components/pending-button";
import { actionFailureMessage, isActionFailure, type ActionResult } from "@/lib/actions/action-result";

export function ReceptionistActiveForm({ action, receptionistId, name, active, announceId, disabled }: {
  action: (formData: FormData) => Promise<ActionResult>;
  receptionistId: string;
  name: string;
  active: boolean;
  announceId?: string;
  disabled?: boolean;
}) {
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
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
        setMessage(null);
        startTransition(async () => {
          try {
            const result = await action(data);
            if (isActionFailure(result)) startTransition(() => setMessage({ kind: "error", text: result.error }));
            else {
              const text = active ? `Deactivated ${name}.` : `Reactivated ${name}.`;
              const live = announceId ? document.getElementById(announceId) : null;
              if (live) live.textContent = text;
              else startTransition(() => setMessage({ kind: "ok", text }));
            }
          } catch (err) {
            if (String((err as { digest?: unknown } | null)?.digest ?? "").startsWith("NEXT_REDIRECT")) throw err;
            startTransition(() => setMessage({ kind: "error", text: actionFailureMessage(err, "Could not update this front-desk member. Check your connection and try again.") }));
          } finally {
            submitting.current = false;
          }
        });
      }}
    >
      <input type="hidden" name="id" value={receptionistId} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
      <PendingButton variant="secondary" size="sm" pending={pending} disabled={disabled}>{active ? "Deactivate" : "Reactivate"}</PendingButton>
      <p role={message?.kind === "error" ? "alert" : "status"} className="mt-1 text-xs text-neutral-600 empty:hidden dark:text-neutral-400">{message?.text ?? ""}</p>
    </form>
  );
}
