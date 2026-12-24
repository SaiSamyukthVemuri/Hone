"use client";

import { useState, useTransition } from "react";
import { resendWelcomeEmailAction, sendNewOwnerInvitationAction, type RenewOwnerInvitationResult, type ResendWelcomeResult } from "./actions";

const NOT_SENT_NOW: Partial<Record<NonNullable<ResendWelcomeResult["status"]>, string>> = {
  recently_tried: "A welcome email was tried a few minutes ago and may still go out by itself. If it has not arrived in 15 minutes, press Resend.",
  not_checked: "Hone could not check if a welcome email is already on its way, so nothing was sent. Press Resend in a few minutes.",
};

function renewalMessage(res: RenewOwnerInvitationResult): string {
  if (!res.ok) return res.error ?? "The new invitation was not created. Please try again.";
  if (res.status === "sent") return "New invitation sent.";
  const later = res.status && NOT_SENT_NOW[res.status];
  if (later) return "The new invitation is ready. " + later;
  if (res.status === "not_configured") return "The new invitation is ready. Email is not configured in this environment (nothing sent).";
  return "The new invitation is ready, but the email was not sent. Resend the welcome email to try again.";
}

export function ResendWelcomeButton({ studioId, renew = false }: { studioId: string; renew?: boolean }) {
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [askSecondStudio, setAskSecondStudio] = useState(false);
  const [secondStudio, setSecondStudio] = useState(false);

  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setMsg(null);
            if (renew) {
              const renewed = await sendNewOwnerInvitationAction(studioId, secondStudio);
              setAskSecondStudio(renewed.needsConfirmation === true);
              setMsg(renewalMessage(renewed));
              return;
            }
            const res = await resendWelcomeEmailAction(studioId);
            if (!res.ok || res.status === "failed") {
              setMsg(res.error ?? "Send failed. Please try again.");
            } else if (res.status === "not_configured") {
              setMsg("Email is not configured in this environment (nothing sent).");
            } else if (res.status === "already_in_progress") {
              setMsg("A send is already in progress, nothing sent this time.");
            } else {
              setMsg((res.status && NOT_SENT_NOW[res.status]) ?? "Welcome email sent.");
            }
          })
        }
        className="inline-flex min-h-[40px] items-center justify-center rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-900"
      >
        {pending ? "Sending…" : renew ? "Send a new invitation" : "Resend welcome email"}
      </button>
      {renew && askSecondStudio && (
        <label className="flex min-h-[40px] items-center gap-2 text-sm">
          <input type="checkbox" checked={secondStudio} onChange={(e) => setSecondStudio(e.target.checked)} />
          Invite this owner to a second studio
        </label>
      )}
      {msg && (
        <span
          role="status"
          aria-live="polite"
          data-testid="welcome-resend-status"
          className="text-xs text-neutral-500 dark:text-neutral-400"
        >
          {msg}
        </span>
      )}
    </div>
  );
}
