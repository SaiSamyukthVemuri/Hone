"use client";

import { useRef, useState, useTransition } from "react";
import { PendingButton } from "@/components/pending-button";
import { actionFailureMessage, isActionFailure, type ActionResult } from "@/lib/actions/action-result";

// HON-124 item 20. Deactivate / Reactivate a front-desk member. The action's refusal is shown as a sentence; the confirmation names what
// happened and appears only after the server returned ok (the row's own "inactive" tag re-renders from the revalidated page).
export function ReceptionistActiveForm({ action, receptionistId, name, active }: {
  action: (formData: FormData) => Promise<ActionResult>;
  receptionistId: string;
  name: string;
  active: boolean;
}) {
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition(); // component-owned, so a redirect thrown from the action would reach Next's boundary
  const submitting = useRef(false);
  return (
    <form
      // The server action stays attached directly (the post still reaches it before hydration or without JS); with JS the handler prevents that post and reads the result.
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
            else startTransition(() => setMessage({ kind: "ok", text: active ? `Deactivated ${name}.` : `Reactivated ${name}.` }));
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
      <PendingButton variant="secondary" size="sm" pending={pending}>{active ? "Deactivate" : "Reactivate"}</PendingButton>
      <p role={message?.kind === "error" ? "alert" : "status"} className="mt-1 text-xs text-neutral-600 empty:hidden dark:text-neutral-400">{message?.text ?? ""}</p>
    </form>
  );
}
