"use client";

import { useRef, useState, useTransition } from "react";
import { actionFailureMessage, isActionFailure, type ActionResult } from "@/lib/actions/action-result";

export function PortalReviewedForm({ action, messageId }: { action: (formData: FormData) => Promise<ActionResult>; messageId: string }) {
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
        className="inline-flex min-h-11 items-center justify-center rounded-full px-5 py-2 text-[14px] font-medium"
        style={{ backgroundColor: "#0A0A0A", color: "#FAFAF7" }}
      >
        Mark as reviewed
      </button>
      {error ? <p role="alert" className="mt-2 text-[13px]" style={{ color: "#8A2B1F" }}>{error}</p> : null}
    </form>
  );
}
