"use client";

import { useRef, useState, useTransition } from "react";
import { PendingButton } from "@/components/pending-button";
import { actionFailureMessage } from "@/lib/actions/action-result";

type MarkAllResult = { ok: true; updated: number } | { ok: false; error: string };

export function MarkAllReadForm({ action, unreadCount }: { action: () => Promise<MarkAllResult>; unreadCount: number }) {
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const submitting = useRef(false);
  return (
    <>
      {unreadCount > 0 ? (
        <form
          action={action as unknown as (formData: FormData) => Promise<void>}
          onSubmit={(event) => {
            event.preventDefault();
            if (submitting.current) return;
            submitting.current = true;
            setMessage(null);
            startTransition(async () => {
              try {
                const result = await action();
                if (result.ok) {
                  const n = result.updated;
                  startTransition(() => setMessage({ kind: "ok", text: typeof n === "number" ? `Marked ${n} ${n === 1 ? "notification" : "notifications"} read.` : "Marked all notifications read." }));
                } else startTransition(() => setMessage({ kind: "error", text: result.error }));
              } catch (err) {
                if (String((err as { digest?: unknown } | null)?.digest ?? "").startsWith("NEXT_REDIRECT")) throw err;
                startTransition(() => setMessage({ kind: "error", text: actionFailureMessage(err, "Could not mark notifications read. Check your connection and try again.") }));
              } finally {
                submitting.current = false;
              }
            });
          }}
        >
          <PendingButton variant="secondary" pending={pending}>Mark all read</PendingButton>
        </form>
      ) : null}
      <p role={message?.kind === "error" ? "alert" : "status"} className="text-xs text-neutral-600 empty:hidden dark:text-neutral-400">{message?.text ?? ""}</p>
    </>
  );
}
