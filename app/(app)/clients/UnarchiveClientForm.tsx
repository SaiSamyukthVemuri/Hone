"use client";

import { useRef, useState, useTransition } from "react";
import { PendingButton } from "@/components/pending-button";
import { actionFailureMessage, isActionFailure, type ActionResult } from "@/lib/actions/action-result";

// HON-124 item 20. The unarchive form shared by the client list row and the edit page. The action redirects to the client on success (that is
// the confirmation, shown only after the write); a refusal comes back as a sentence and is shown here instead of a redacted thrown message.
export function UnarchiveClientForm({ action, clientId, variant, size, busyLabel, children }: {
  action: (formData: FormData) => Promise<ActionResult>;
  clientId: string;
  variant: "primary" | "secondary";
  size?: "sm";
  busyLabel?: string;
  children: React.ReactNode;
}) {
  const [error, setError] = useState<string | null>(null);
  // useTransition (the hook, not the bare import): the action runs inside a transition OWNED by this component, so a redirect thrown from it is rethrown
  // during render and reaches Next's RedirectBoundary, which performs the navigation. Thrown from a plain event handler it is only an unhandled rejection
  // and the page stays where it is (proved by e2e/ui04-unarchive-pending.spec.ts: the archived-list unarchive did not leave the list).
  const [pending, startTransition] = useTransition();
  const submitting = useRef(false);
  return (
    <form
      // The server action stays attached DIRECTLY, so before hydration or without JS the browser's own post still reaches it (a client function here
      // would not be a server-action reference). With JS the handler below prevents that post and runs the action itself.
      action={action as unknown as (formData: FormData) => Promise<void>}
      onSubmit={(event) => {
        event.preventDefault();
        if (submitting.current) return; // a ref: isPending flips asynchronously, so a fast second press would otherwise slip through
        submitting.current = true;
        const data = new FormData(event.currentTarget);
        setError(null);
        startTransition(async () => {
          try {
            const result = await action(data);
            if (isActionFailure(result)) startTransition(() => setError(result.error));
          } catch (err) {
            // A successful unarchive redirects; that is a redirect signal, not a failure. Rethrown inside the transition so the boundary navigates.
            if (String((err as { digest?: unknown } | null)?.digest ?? "").startsWith("NEXT_REDIRECT")) throw err;
            startTransition(() => setError(actionFailureMessage(err, "Could not unarchive this client. Check your connection and try again.")));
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
