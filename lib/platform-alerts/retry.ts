// ===========================================================================
// HON-84: bounded in-call retry for an operator alert email
// ===========================================================================
//
// For a sender with NO durable retry state of its own (the critical ops email, lib/ops/alert-email.ts). The lead alert keeps its
// durable 0213 schedule (lib/platform-leads/alert-delivery.ts) and does not use this.
//
// * ONE KEY: the caller sends the same bytes under the same idempotency key on every attempt, so the provider answers a repeat of an
//   accepted request with its original result instead of mailing twice.
// * BOUNDED: at most OPS_ALERT_EMAIL_RETRY.maxAttempts attempts, all inside budgetMs. The critical email is awaited inline by
//   recordOpsAlert, including from webhook routes, so the whole call has a hard ceiling. No attempt starts with less than
//   minAttemptMs left, and an attempt still unanswered at the ceiling is abandoned as ambiguous (it may still be accepted).
// * WHAT IS RETRIED: an ambiguous answer (timeout, throw, the SDK's returned application_error, no id, a concurrent request under the key) and a provider refusal that may
//   pass (rate limit, an unrecognised error). NOT retried: a refusal the same request would meet again, and a local refusal (no
//   request was made, and configuration does not change mid-call).
// * TRUTHFUL: once any attempt was ambiguous, the only results are accepted or may_have_been_sent. A later refusal is a fact about
//   the later attempt, not about the first, which was never cancelled.
//
// Pure apart from timers: no I/O of its own, no import of lib/ops/alerts.ts.
// ===========================================================================

import { normalizeProviderRefusalCode, type RefusalCode } from "@/lib/email/send-refusals";

export const OPS_ALERT_EMAIL_RETRY = {
  maxAttempts: 3,
  backoffMs: [250, 1_000],
  budgetMs: 6_000,
  minAttemptMs: 500,
} as const;

export type RetryPolicy = {
  maxAttempts: number;
  backoffMs: readonly number[];
  budgetMs: number;
  minAttemptMs: number;
};

/** Provider refusals that the same request would meet again: final. */
export const TERMINAL_PROVIDER_REFUSALS: ReadonlySet<string> = new Set([
  "validation_error",
  "invalid_to_address",
  "missing_required_field",
  "invalid_idempotency_key",
  // The same key with a different payload. Every sender here freezes its bytes per key, so this is not expected; a lead alert's
  // operator retry starts a new key.
  "invalid_idempotent_request",
]);

const LOCAL_REFUSALS: ReadonlySet<string> = new Set([
  "not_configured",
  "invalid_recipient",
  "missing_tenant_scope",
  "missing_event_scope",
]);

export type KeyedSendOutcome =
  | { status: "accepted"; messageId: string }
  | { status: "rejected"; code: RefusalCode | null }
  | { status: "ambiguous"; reason: "timeout" | "concurrent" | "no_message_id" | "transport" };

export type BoundedSendResult =
  | { status: "accepted"; messageId: string; attempts: number }
  | { status: "refused"; code: string | null; attempts: number }
  | { status: "may_have_been_sent"; attempts: number };

type ProviderResult =
  | { data?: { id?: string } | null; error: { name?: string; statusCode?: number | null } | null }
  | null
  | undefined;

/** A raw provider answer as an outcome. The provider's error name is collapsed to the closed refusal set here and nowhere else. */
export function outcomeFromProviderResult(result: ProviderResult): KeyedSendOutcome {
  if (!result) return { status: "ambiguous", reason: "no_message_id" };
  if (result.error) {
    // "application_error" is the SDK's own name, never the API's: resend's fetchRequest RETURNS it (rather than throwing) when fetch
    // fails (statusCode null) or an error response cannot be read (its HTTP status). The request may have been accepted either way,
    // so it is a transport failure, ambiguous, and must be decided BEFORE the name collapses to unrecognized_provider_error, which
    // reads as a refusal (Codex P2 on #1948).
    if (result.error.name === "application_error") return { status: "ambiguous", reason: "transport" };
    const code = normalizeProviderRefusalCode(result.error.name);
    if (code === "concurrent_idempotent_requests") return { status: "ambiguous", reason: "concurrent" };
    return { status: "rejected", code };
  }
  const id = typeof result.data?.id === "string" ? result.data.id.trim() : "";
  return id.length > 0 ? { status: "accepted", messageId: id } : { status: "ambiguous", reason: "no_message_id" };
}

export function attemptVerdict(outcome: KeyedSendOutcome): "accepted" | "retry" | "final" {
  if (outcome.status === "accepted") return "accepted";
  if (outcome.status === "ambiguous") return "retry";
  if (outcome.code !== null && (TERMINAL_PROVIDER_REFUSALS.has(outcome.code) || LOCAL_REFUSALS.has(outcome.code))) return "final";
  return "retry";
}

const CUT = Symbol("cut");

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Run `send` until accepted, final, out of attempts or out of budget. Never throws. */
export async function sendWithBoundedRetry(
  send: (attempt: number) => Promise<KeyedSendOutcome>,
  policy: RetryPolicy = OPS_ALERT_EMAIL_RETRY,
): Promise<BoundedSendResult> {
  const deadline = Date.now() + policy.budgetMs;
  let attempts = 0;
  let wasAmbiguous = false;
  let last: KeyedSendOutcome = { status: "ambiguous", reason: "timeout" };

  while (attempts < policy.maxAttempts) {
    if (attempts > 0) {
      const backoff = policy.backoffMs[Math.min(attempts - 1, policy.backoffMs.length - 1)] ?? 0;
      if (Date.now() + backoff + policy.minAttemptMs > deadline) break;
      await wait(backoff);
    }
    const remaining = deadline - Date.now();
    if (remaining < policy.minAttemptMs) break;
    attempts += 1;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const cut = new Promise<typeof CUT>((resolve) => {
        timer = setTimeout(() => resolve(CUT), remaining);
      });
      const raced = await Promise.race([send(attempts), cut]);
      last = raced === CUT ? { status: "ambiguous", reason: "timeout" } : raced;
    } catch {
      last = { status: "ambiguous", reason: "timeout" };
    } finally {
      if (timer) clearTimeout(timer);
    }

    const verdict = attemptVerdict(last);
    if (verdict === "accepted" && last.status === "accepted") return { status: "accepted", messageId: last.messageId, attempts };
    if (last.status === "ambiguous") wasAmbiguous = true;
    if (verdict === "final") break;
  }

  if (wasAmbiguous) return { status: "may_have_been_sent", attempts };
  return { status: "refused", code: last.status === "rejected" ? last.code : null, attempts };
}
