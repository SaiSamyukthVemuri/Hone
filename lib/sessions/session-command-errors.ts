import "server-only";

import { dbErrorCode } from "@/lib/logging/error-class";

import { BILLING_LOCK_STAFF_MESSAGE, billingLockMessage, isBillingLockError } from "@/lib/subscriptions/lock-message";

export function billingLockRefusalMessage(error: RpcError | null | undefined, role: string | null | undefined): string | null {
  return isBillingLockError(error) ? billingLockMessage(role, error) : null;
}

export type RpcError = {
  message?: string | null;
  code?: string | null;
  details?: string | null;
  hint?: string | null;
};

export const GENERIC_SESSION_COMMAND_ERROR =
  "Something went wrong saving this session. Please reload and try again.";

const KNOWN: ReadonlyArray<{ raised: string; safe: string }> = [
  {
    raised: "An authenticated practitioner is required.",
    safe: "Please sign in again to continue.",
  },
  {
    raised: "No active practitioner found for the signed-in user.",
    safe: "No active practitioner found for the signed-in user.",
  },
  {
    raised: "Session not found or not writable by this practitioner.",
    safe: "Session not found.",
  },
  {
    raised: "Session does not belong to that client.",
    safe: "Session not found.",
  },
  { raised: "Session not found.", safe: "Session not found." },

  { raised: "Unsupported session modality.", safe: "Unsupported session modality." },
  { raised: "Client not found in this studio.", safe: "Client not found in this studio." },
  { raised: "Appointment is not in your studio.", safe: "Appointment is not in your studio." },
  {
    raised: "Appointment is for a different client.",
    safe: "Appointment is for a different client.",
  },
  {
    raised: "Appointment is assigned to a different practitioner.",
    safe: "Appointment is assigned to a different practitioner.",
  },

  {
    raised: "Price must be a non-negative number.",
    safe: "Price must be a non-negative number.",
  },
  {
    raised: "Practitioner not found in this studio.",
    safe: "Practitioner not found in this studio.",
  },
  {
    raised: "Session start cannot be after the session end time.",
    safe: "Session start cannot be after the session end time.",
  },
  {
    raised: "A session start time is required.",
    safe: "Enter a valid date and time.",
  },
  {
    raised: "Inactive practitioners cannot edit sessions.",
    safe: "Inactive practitioners cannot edit sessions.",
  },
  {
    raised: "Inactive practitioners cannot delete sessions.",
    safe: "Inactive practitioners cannot delete sessions.",
  },
  {
    raised: "Reason must be at least 10 characters.",
    safe: "Reason must be at least 10 characters.",
  },
  {
    raised: "This session has already been removed.",
    safe: "This session has already been removed.",
  },

  { raised: "Plan not found.", safe: "Plan not found." },
  { raised: "Cannot attach to a closed plan.", safe: "Cannot attach to a closed plan." },
  {
    raised: "Plan does not belong to this client.",
    safe: "Plan does not belong to this client.",
  },

  {
    raised: "An explicit aftercare value is required.",
    safe: "Something went wrong saving this session. Please reload and try again.",
  },

  { raised: "subscription_payment_required", safe: BILLING_LOCK_STAFF_MESSAGE },
  { raised: "subscription_canceled", safe: BILLING_LOCK_STAFF_MESSAGE },

  {
    raised: "finalized",
    safe: "This record is finalized and can no longer be edited.",
  },
];

export function mapSessionCommandError(
  error: RpcError | null | undefined,
  logUnknown: (code: string) => void = defaultLog,
): string {
  const raw = (error?.message ?? "").trim();
  if (!raw) {
    logUnknown("empty_rpc_error");
    return GENERIC_SESSION_COMMAND_ERROR;
  }

  for (const k of KNOWN) {
    if (raw.includes(k.raised)) return k.safe;
  }

  logUnknown(dbErrorCode(error));
  return GENERIC_SESSION_COMMAND_ERROR;
}

function defaultLog(code: string): void {
  console.error("[session-command] unmapped RPC failure:", code);
}
