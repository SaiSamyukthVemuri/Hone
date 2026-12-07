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

export const TERMINAL_PROVIDER_REFUSALS: ReadonlySet<string> = new Set([
  "validation_error",
  "invalid_to_address",
  "missing_required_field",
  "invalid_idempotency_key",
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

export function outcomeFromProviderResult(result: ProviderResult): KeyedSendOutcome {
  if (!result) return { status: "ambiguous", reason: "no_message_id" };
  if (result.error) {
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
