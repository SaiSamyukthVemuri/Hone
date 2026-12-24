"use client";

import { useRef, useState, useTransition } from "react";
import { useNotificationsLive } from "@/app/(app)/NotificationsProvider";
import { PendingButton } from "@/components/pending-button";
import { SuccessCheck } from "@/components/ui/success-check";
import { actionFailureMessage } from "@/lib/actions/action-result";

type MarkAllResult = { ok: true; updated: number } | { ok: false; error: string };

export function MarkAllReadForm({ action, unreadCount, shownIds = [] }: { action: () => Promise<MarkAllResult>; unreadCount: number; shownIds?: readonly string[] }) {
  const live = useNotificationsLive();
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
                const result = await (live ? live.saveRead({ ids: shownIds, all: true, save: action }) : action());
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
          <PendingButton variant="secondary" pending={pending}>Mark all as read</PendingButton>
        </form>
      ) : null}
      <p role={message?.kind === "error" ? "alert" : "status"} className={`flex items-center gap-1.5 text-xs empty:hidden ${message?.kind === "error" ? "text-danger-fg" : "text-fg-muted"}`}>{message?.kind === "ok" ? <SuccessCheck /> : null}{message?.text ?? ""}</p>
    </>
  );
}
