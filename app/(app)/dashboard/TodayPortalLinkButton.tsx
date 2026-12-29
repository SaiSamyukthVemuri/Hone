"use client";

import { useSubmissionId } from "@/components/use-submission-id";

import { useState, useTransition } from "react";
import {
  sendPortalLinkAction,
  type SendPortalLinkResult,
} from "@/app/(app)/clients/[id]/portal-link-actions";

export type PortalSendHint =
  | { kind: "idle" }
  | { kind: "sent" }
  | { kind: "error"; message: string };

export function hintFromResult(result: SendPortalLinkResult): PortalSendHint {
  return result.ok ? { kind: "sent" } : { kind: "error", message: result.error };
}

export function PortalSendStatus({ hint }: { hint: PortalSendHint }) {
  return (
    <span aria-live="polite" className="text-right text-[11px]">
      {hint.kind === "sent" && (
        <span
          data-testid="today-portal-link-sent"
          className="text-emerald-700 dark:text-emerald-400"
        >
          Portal link sent.
        </span>
      )}
      {hint.kind === "error" && (
        <span
          data-testid="today-portal-link-error"
          className="text-rose-700 dark:text-rose-400"
        >
          {hint.message}
        </span>
      )}
    </span>
  );
}

export function TodayPortalLinkButton({
  clientId,
  clientHasEmail,
  portalEnabled = true,
}: {
  clientId: string;
  clientHasEmail: boolean;
  portalEnabled?: boolean;
}) {
  const beginSubmission = useSubmissionId();
  const [pending, startTransition] = useTransition();
  const [hint, setHint] = useState<PortalSendHint>({ kind: "idle" });

  if (!portalEnabled) {
    return (
      <span className="flex flex-col items-start">
        <button
          type="button"
          disabled
          data-testid="today-send-portal-link"
          className="-ml-3 inline-flex min-h-[44px] items-center rounded-md px-3 py-1.5 pointer-fine:min-h-8 text-xs font-medium text-neutral-400 opacity-60 dark:text-neutral-500"
        >
          Send portal link
        </button>
        <span
          data-testid="today-portal-off"
          className="text-right text-[11px] text-neutral-500 dark:text-neutral-400"
        >
          Client portal is off for your studio
        </span>
      </span>
    );
  }

  if (!clientHasEmail) {
    return (
      <span className="flex flex-col items-start">
        <button
          type="button"
          disabled
          data-testid="today-send-portal-link"
          className="-ml-3 inline-flex min-h-[44px] items-center rounded-md px-3 py-1.5 pointer-fine:min-h-8 text-xs font-medium text-neutral-400 opacity-60 dark:text-neutral-500"
        >
          Send portal link
        </button>
        <span className="text-right text-[11px] text-neutral-500 dark:text-neutral-400">
          No email on file
        </span>
      </span>
    );
  }

  function handleSend() {
    setHint({ kind: "idle" });
    const fd = new FormData();
    fd.set("client_id", clientId);
    const completeSubmission = beginSubmission(fd);
    startTransition(async () => {
      try {
        setHint(hintFromResult(await sendPortalLinkAction(fd)));
        completeSubmission();
      } catch {
        setHint({ kind: "error", message: "Could not send portal link. Please try again." });
      }
    });
  }

  return (
    <span className="flex flex-col items-start">
      <button
        type="button"
        onClick={handleSend}
        disabled={pending}
        data-testid="today-send-portal-link"
        className="-ml-3 inline-flex min-h-[44px] items-center rounded-md px-3 py-1.5 pointer-fine:min-h-8 text-xs font-medium text-neutral-600 underline-offset-2 hover:text-neutral-900 hover:underline disabled:opacity-60 dark:text-neutral-400 dark:hover:text-neutral-100"
      >
        {pending ? "Sending…" : "Send portal link"}
      </button>
      <PortalSendStatus hint={hint} />
    </span>
  );
}
