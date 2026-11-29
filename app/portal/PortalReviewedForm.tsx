"use client";

import { useRef, useState, useTransition } from "react";
import { actionFailureMessage, isActionFailure, type ActionResult } from "@/lib/actions/action-result";

// HON-124 item 20. "Mark as reviewed" on the client portal. The action used to return silently on any failure and leave an unchanged button.
// A refusal is now said; success re-renders the page with the "Reviewed" badge (revalidatePath in the action), which is the confirmation.
export function PortalReviewedForm({ action, messageId }: { action: (formData: FormData) => Promise<ActionResult>; messageId: string }) {
  const [error, setError] = useState<string | null>(null);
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
        setError(null);
        startTransition(async () => {
          try {
            const result = await action(data);
            if (isActionFailure(result)) startTransition(() => setError(result.error));
          } catch (err) {
            if (String((err as { digest?: unknown } | null)?.digest ?? "").startsWith("NEXT_REDIRECT")) throw err;
            startTransition(() => setError(actionFailureMessage(err, "Could not mark this message as reviewed. Check your connection and try again.")));
          } finally {
            submitting.current = false;
          }
        });
      }}
    >
      <input type="hidden" name="message_id" value={messageId} />
      <button
        type="submit"
        disabled={pending}
        aria-busy={pending || undefined}
        className="px-5 py-2 text-[12px] font-medium uppercase"
        style={{ backgroundColor: "#0A0A0A", color: "#FAFAF7", letterSpacing: "0.1em" }}
      >
        Mark as reviewed
      </button>
      {error ? <p role="alert" className="mt-2 text-[13px]" style={{ color: "#8A2B1F" }}>{error}</p> : null}
    </form>
  );
}
