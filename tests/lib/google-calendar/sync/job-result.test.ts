import { describe, expect, it } from "vitest";
import {
  ALL_JOB_RESULT_CODES,
  isDead,
  isDone,
  isRetry,
  resultToRpcParams,
  type JobResult,
  type JobResultCode,
} from "@/lib/google-calendar/sync/job-result";

it("classifies sync outcomes for the worker", () => {
  expect(ALL_JOB_RESULT_CODES.filter(isDone).sort()).toEqual([
    "ok", "ok_noop_no_active_link", "ok_noop_superseded", "ok_noop_tombstone_deleted",
  ]);
  expect(ALL_JOB_RESULT_CODES.filter(isRetry).sort()).toEqual([
    "retry_ineligible", "retry_rate_limited", "retry_transient",
  ]);
  expect(ALL_JOB_RESULT_CODES.filter(isDead).sort()).toEqual([
    "terminal_conflict", "terminal_dead", "terminal_insufficient_scope", "terminal_reconnect_required",
  ]);
});

describe("resultToRpcParams", () => {
  const done = (code: JobResultCode): JobResult => ({ code });
  it("done codes map to ok=true, no message, no backoff", () => {
    for (const code of ALL_JOB_RESULT_CODES.filter(isDone)) {
      const p = resultToRpcParams(done(code), 60);
      expect(p.ok).toBe(true);
      expect(p.errorMessage).toBeNull();
      expect(p.retryAfterSeconds).toBeNull();
    }
  });
  it("retry codes map to ok=false with a bounded backoff and a short error code", () => {
    const p = resultToRpcParams({ code: "retry_transient", errorCode: "google_http_503" }, 137);
    expect(p.ok).toBe(false);
    expect(p.errorCode).toBe("google_http_503");
    expect(p.retryAfterSeconds).toBe(137);
    expect(p.errorMessage).toBeNull();
  });
  it("rate-limited carries the caller Retry-After (bounded)", () => {
    const p = resultToRpcParams({ code: "retry_rate_limited", retryAfterSeconds: 900 }, 30);
    expect(p.ok).toBe(false);
    expect(p.retryAfterSeconds).toBe(900);
  });
  it("backoff is clamped to [5, 21600]", () => {
    expect(resultToRpcParams({ code: "retry_transient" }, 1).retryAfterSeconds).toBe(5);
    expect(resultToRpcParams({ code: "retry_transient" }, 999999).retryAfterSeconds).toBe(21600);
  });
  it("terminal codes map to ok=false at a bounded backoff (RPC deads at the cap)", () => {
    for (const code of ALL_JOB_RESULT_CODES.filter(isDead)) {
      const p = resultToRpcParams({ code }, 60);
      expect(p.ok).toBe(false);
      expect(p.retryAfterSeconds).toBeGreaterThanOrEqual(5);
      expect(p.retryAfterSeconds).toBeLessThanOrEqual(21600);
    }
  });
  it("error codes are capped to 64 chars", () => {
    const p = resultToRpcParams({ code: "retry_transient", errorCode: "x".repeat(200) }, 60);
    expect((p.errorCode ?? "").length).toBeLessThanOrEqual(64);
  });
});
