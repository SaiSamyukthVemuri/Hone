"use client";

import { createElement, type ReactElement } from "react";
import type { AppointmentStateActionResult } from "./actions";

export type PostcareSendOutcome =
  | { kind: "idle" }
  // Provider accepted AND the database recorded it. The only state that may
  // show the ordinary success confirmation.
  | { kind: "sent" }
  // PROVIDER TRUTH != PERSISTED TRUTH. The provider accepted the message; the
  // settlement did not commit, so there is no durable `postcare_email_sent_at`.
  // Neither "sent" nor "failed" is true. Its own state, deliberately.
  | { kind: "provider_unrecorded"; message: string }
  // An ordinary refusal or provider failure. Nothing was emailed.
  | { kind: "error"; message: string };

export const POSTCARE_SENT_NOTICE =
  "Postcare was sent to the email provider. This window will close automatically.";

export const POSTCARE_UNRECORDED_NOTICE =
  "The email provider accepted this postcare email, but Hone could not confirm and record its send status. " +
  "Do not send it again right now. That could deliver a second copy to the client. " +
  "Refresh this page to see the current state before taking any further action.";

export const POSTCARE_ERROR_PREFIX = "Could not send.";
export const POSTCARE_ERROR_SUFFIX =
  "Try again, or check the client’s email on their profile.";

export function classifyPostcareSendResult(
  r: AppointmentStateActionResult,
): PostcareSendOutcome {
  if (r.ok) return { kind: "sent" };
  if (r.code === "provider_sent_status_unrecorded") {
    return { kind: "provider_unrecorded", message: r.error };
  }
  return { kind: "error", message: r.error };
}

export function postcareConfirmAvailable(outcome: PostcareSendOutcome): boolean {
  return outcome.kind === "idle" || outcome.kind === "error";
}

export function postcareAutoCloses(outcome: PostcareSendOutcome): boolean {
  return outcome.kind === "sent";
}

export async function runPostcareSend(
  deps: {
    send: (formData: FormData) => Promise<AppointmentStateActionResult>;
    refresh: () => void;
  },
  formData: FormData,
): Promise<PostcareSendOutcome> {
  const outcome = classifyPostcareSendResult(await deps.send(formData));
  if (outcome.kind === "sent" || outcome.kind === "provider_unrecorded") {
    deps.refresh();
  }
  return outcome;
}

export function PostcareSendOutcomeNotice({
  outcome,
}: {
  outcome: PostcareSendOutcome;
}): ReactElement | null {
  if (outcome.kind === "sent") {
    return createElement(
      "div",
      {
        role: "status",
        "data-testid": "postcare-outcome-sent",
        className:
          "rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm font-medium text-emerald-900 dark:border-emerald-700/50 dark:bg-emerald-950/30 dark:text-emerald-100",
      },
      POSTCARE_SENT_NOTICE,
    );
  }
  if (outcome.kind === "provider_unrecorded") {
    return createElement(
      "div",
      {
        role: "alert",
        "data-testid": "postcare-outcome-provider-unrecorded",
        className:
          "rounded-md border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-100",
      },
      POSTCARE_UNRECORDED_NOTICE,
    );
  }
  if (outcome.kind === "error") {
    return createElement(
      "p",
      {
        "data-testid": "postcare-outcome-error",
        className: "text-sm text-red-700 dark:text-red-300",
      },
      `${POSTCARE_ERROR_PREFIX} ${outcome.message} ${POSTCARE_ERROR_SUFFIX}`,
    );
  }
  return null;
}

export function PostcareSendFooter({
  outcome,
  pending,
  canConfirm,
  isResend,
  onCancel,
  onConfirm,
}: {
  outcome: PostcareSendOutcome;
  pending: boolean;
  canConfirm: boolean;
  isResend: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}): ReactElement {
  const confirmAvailable = postcareConfirmAvailable(outcome);
  return createElement(
    "footer",
    { className: "flex flex-wrap items-center justify-end gap-2" },
    createElement(
      "button",
      {
        type: "button",
        onClick: onCancel,
        disabled: pending,
        "data-testid": "postcare-cancel",
        className:
          "rounded-md border border-neutral-300 px-3 py-2 text-sm font-medium disabled:opacity-50 dark:border-neutral-700",
      },
      confirmAvailable ? "Cancel" : "Close",
    ),
    confirmAvailable
      ? createElement(
          "button",
          {
            type: "button",
            onClick: onConfirm,
            disabled: !canConfirm,
            "data-testid": "postcare-confirm",
            className:
              "rounded-md bg-neutral-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-950",
          },
          pending ? "Sending..." : isResend ? "Confirm resend" : "Send postcare",
        )
      : null,
  );
}
