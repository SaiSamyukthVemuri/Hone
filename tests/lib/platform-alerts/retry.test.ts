import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OPS_ALERT_EMAIL_RETRY,
  attemptVerdict,
  outcomeFromProviderResult,
  sendWithBoundedRetry,
  type KeyedSendOutcome,
} from "@/lib/platform-alerts/retry";

// HON-84: bounded in-call retry for an operator alert email. Fake timers only; nothing is sent anywhere.

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-04T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

const ok = (id = "msg_1"): KeyedSendOutcome => ({ status: "accepted", messageId: id });
const refused = (code: string | null): KeyedSendOutcome => ({ status: "rejected", code } as KeyedSendOutcome);
const unsure: KeyedSendOutcome = { status: "ambiguous", reason: "timeout" };

/** Answers in order; records the virtual time each attempt started. */
function scripted(answers: Array<KeyedSendOutcome | "hang">) {
  const startedAt: number[] = [];
  const send = vi.fn(async () => {
    startedAt.push(Date.now());
    const next = answers[startedAt.length - 1] ?? "hang";
    if (next === "hang") return new Promise<KeyedSendOutcome>(() => {});
    return next;
  });
  return { send, startedAt };
}

async function run(answers: Array<KeyedSendOutcome | "hang">) {
  const s = scripted(answers);
  const t0 = Date.now();
  const pending = sendWithBoundedRetry(s.send);
  await vi.runAllTimersAsync();
  const result = await pending;
  return { result, offsets: s.startedAt.map((t) => t - t0), calls: s.send.mock.calls.length };
}

describe("the policy is bounded and fits its budget", () => {
  it("at most three attempts, backoff inside the whole-call budget, budget under ten seconds", () => {
    const p = OPS_ALERT_EMAIL_RETRY;
    expect(p.maxAttempts).toBe(3);
    expect(p.backoffMs).toHaveLength(p.maxAttempts - 1);
    expect(p.backoffMs.reduce((a, b) => a + b, 0) + p.maxAttempts * p.minAttemptMs).toBeLessThanOrEqual(p.budgetMs);
    expect(p.budgetMs).toBeLessThan(10_000);
  });
});

describe("what is retried", () => {
  it("accepted on the first attempt: one send, no wait", async () => {
    const r = await run([ok()]);
    expect(r.result).toEqual({ status: "accepted", messageId: "msg_1", attempts: 1 });
    expect(r.offsets).toEqual([0]);
  });

  it("ambiguous, then accepted: retried after the first backoff", async () => {
    const r = await run([unsure, ok("msg_2")]);
    expect(r.result).toEqual({ status: "accepted", messageId: "msg_2", attempts: 2 });
    expect(r.offsets).toEqual([0, OPS_ALERT_EMAIL_RETRY.backoffMs[0]]);
  });

  it("a rate limit every time: three attempts on the backoff schedule, then refused", async () => {
    const r = await run([refused("rate_limit_exceeded"), refused("rate_limit_exceeded"), refused("rate_limit_exceeded"), ok()]);
    const [b1, b2] = OPS_ALERT_EMAIL_RETRY.backoffMs;
    expect(r.offsets).toEqual([0, b1, b1 + b2]);
    expect(r.result).toEqual({ status: "refused", code: "rate_limit_exceeded", attempts: 3 });
  });

  it.each(["validation_error", "invalid_to_address", "missing_required_field", "invalid_idempotency_key", "invalid_idempotent_request"])(
    "a final provider refusal (%s) is not retried",
    async (code) => {
      const r = await run([refused(code), ok()]);
      expect(r.calls).toBe(1);
      expect(r.result).toEqual({ status: "refused", code, attempts: 1 });
    },
  );

  it.each(["not_configured", "invalid_recipient"])("a local refusal (%s) made no request and is not retried", async (code) => {
    const r = await run([refused(code), ok()]);
    expect(r.calls).toBe(1);
    expect(r.result).toEqual({ status: "refused", code, attempts: 1 });
  });
});

describe("the status stays truthful", () => {
  it("once an attempt was ambiguous, a later refusal reads as may-have-been-sent, never refused", async () => {
    const r = await run([unsure, refused("validation_error")]);
    expect(r.result).toEqual({ status: "may_have_been_sent", attempts: 2 });
  });

  it("ambiguous every time: may-have-been-sent after three attempts", async () => {
    const r = await run([unsure, unsure, unsure, ok()]);
    expect(r.result).toEqual({ status: "may_have_been_sent", attempts: 3 });
  });

  it("a request that never answers is cut at the budget and counts as may-have-been-sent", async () => {
    const t0 = Date.now();
    const r = await run(["hang"]);
    expect(r.result).toEqual({ status: "may_have_been_sent", attempts: 1 });
    expect(Date.now() - t0).toBeLessThanOrEqual(OPS_ALERT_EMAIL_RETRY.budgetMs);
  });

  it("no attempt starts without its minimum window left in the budget", async () => {
    const t0 = Date.now();
    const r = await run([unsure, "hang"]);
    expect(r.calls).toBe(2);
    expect(r.result.status).toBe("may_have_been_sent");
    expect(Date.now() - t0).toBeLessThanOrEqual(OPS_ALERT_EMAIL_RETRY.budgetMs);
  });

  it("a send that throws is ambiguous, not a crash", async () => {
    const send = vi.fn(async (): Promise<KeyedSendOutcome> => {
      throw new Error("socket hang up");
    });
    const pending = sendWithBoundedRetry(send);
    await vi.runAllTimersAsync();
    expect(await pending).toEqual({ status: "may_have_been_sent", attempts: 3 });
  });
});

describe("reading the provider's answer", () => {
  it("an id is accepted; no id is ambiguous; a concurrent request under the key is ambiguous", () => {
    expect(outcomeFromProviderResult({ data: { id: " re_1 " }, error: null })).toEqual({ status: "accepted", messageId: "re_1" });
    expect(outcomeFromProviderResult({ data: {}, error: null })).toEqual({ status: "ambiguous", reason: "no_message_id" });
    expect(outcomeFromProviderResult(undefined)).toEqual({ status: "ambiguous", reason: "no_message_id" });
    expect(outcomeFromProviderResult({ data: null, error: { name: "concurrent_idempotent_requests" } })).toEqual({
      status: "ambiguous",
      reason: "concurrent",
    });
  });

  it("an error name outside the closed set becomes unrecognized_provider_error, which is retried", () => {
    const o = outcomeFromProviderResult({ data: null, error: { name: "internal_server_error <x@hone.test>" } });
    expect(o).toEqual({ status: "rejected", code: "unrecognized_provider_error" });
    expect(attemptVerdict(o)).toBe("retry");
  });
});

describe("an SDK-level transport failure is ambiguous, never a refusal (Codex P2 on #1948)", () => {
  // resend's fetchRequest RETURNS (does not throw) { name: "application_error", statusCode: null } when fetch itself fails, and an
  // application_error with the HTTP status when the response body cannot be read. Either way the request may have been accepted.
  const fetchFailed = { data: null, error: { name: "application_error", statusCode: null, message: "Unable to fetch data." } };
  const unreadable = { data: null, error: { name: "application_error", statusCode: 502, message: "Internal server error." } };
  const refusal = { data: null, error: { name: "validation_error", statusCode: 422 } };

  it("reads both application_error shapes as ambiguous", () => {
    expect(outcomeFromProviderResult(fetchFailed).status).toBe("ambiguous");
    expect(outcomeFromProviderResult(unreadable).status).toBe("ambiguous");
  });

  async function runRaw(answers: unknown[]) {
    let i = 0;
    const pending = sendWithBoundedRetry(async () => outcomeFromProviderResult(answers[i++] as never));
    await vi.runAllTimersAsync();
    return pending;
  }

  it("application_error, then a final refusal: may have been sent, not refused", async () => {
    expect(await runRaw([fetchFailed, refusal])).toEqual({ status: "may_have_been_sent", attempts: 2 });
  });

  it("application_error on every attempt: may have been sent after exhaustion, not refused", async () => {
    expect(await runRaw([fetchFailed, unreadable, fetchFailed])).toEqual({ status: "may_have_been_sent", attempts: 3 });
  });
});
