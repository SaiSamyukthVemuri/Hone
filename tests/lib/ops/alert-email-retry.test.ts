import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// HON-84: the critical ops alert email is routed through the validated ops list and retried, boundedly, under ONE idempotency key.
// The Resend client is replaced by a scripted fake: nothing leaves the machine, and only .test addresses appear.

type Call = { payload: { to: string[]; subject: string; text: string }; options?: { idempotencyKey?: string } };
type Answer = { data: { id?: string } | null; error: { name?: string } | null } | "throw" | "hang";

const calls: Call[] = [];
let answers: Answer[] = [];

vi.mock("@/lib/email/client", () => {
  const transport = {
    emails: {
      send: async (payload: Call["payload"], options?: Call["options"]) => {
        calls.push({ payload, options });
        const next = answers[calls.length - 1] ?? { data: { id: "fake" }, error: null };
        if (next === "throw") throw new Error("socket hang up");
        if (next === "hang") return new Promise(() => {});
        return next;
      },
    },
  };
  return { FROM_ADDRESS: "Hone <alerts@example.test>", resend: transport, getResendTransport: () => transport };
});

const accepted: Answer = { data: { id: "re_ok" }, error: null };
const rateLimited: Answer = { data: null, error: { name: "rate_limit_exceeded" } };
const invalid: Answer = { data: null, error: { name: "validation_error" } };

const saved = { ...process.env };
let logs: string[];

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  calls.length = 0;
  answers = [];
  logs = [];
  process.env.OPS_ALERT_EMAILS = "oncall@hone.test";
  delete process.env.NEXT_PUBLIC_APP_ORIGIN;
  const capture = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
  vi.spyOn(console, "error").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

async function notify() {
  const { notifyCriticalOpsAlert } = await import("@/lib/ops/alert-email");
  const pending = notifyCriticalOpsAlert({ event: "smoke_test_critical_alert_app_path", message: "m", createdAtIso: "2026-12-04T12:00:00Z" });
  await vi.runAllTimersAsync();
  await pending;
}
const events = () => logs.map((l) => { try { return JSON.parse(l); } catch { return { raw: l }; } });

describe("one key per alert, bounded retries", () => {
  it("accepted first time: one send, carrying an idempotency key", async () => {
    answers = [accepted];
    await notify();
    expect(calls).toHaveLength(1);
    expect(calls[0].options?.idempotencyKey).toMatch(/^ops-alert\/[0-9a-f-]{36}$/);
    expect(events().filter((e) => e.event === "ops_alert_email_send_failed")).toEqual([]);
  });

  it("rate-limited twice, then accepted: three sends of the SAME bytes under the SAME key", async () => {
    answers = [rateLimited, rateLimited, accepted];
    await notify();
    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((c) => c.options?.idempotencyKey)).size).toBe(1);
    expect(new Set(calls.map((c) => JSON.stringify(c.payload))).size).toBe(1);
    expect(events().filter((e) => e.event === "ops_alert_email_send_failed")).toEqual([]);
  });

  it("two alerts never share a key", async () => {
    await notify();
    await notify();
    expect(calls).toHaveLength(2);
    expect(calls[0].options?.idempotencyKey).not.toBe(calls[1].options?.idempotencyKey);
  });

  it("a final refusal is sent once and logged as refused, with fixed fields only", async () => {
    answers = [invalid, accepted];
    await notify();
    expect(calls).toHaveLength(1);
    const failed = events().filter((e) => e.event === "ops_alert_email_send_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ outcome: "refused", code: "validation_error", attempts: 1, origin_event: "smoke_test_critical_alert_app_path" });
  });

  it("a throwing, then hanging provider: never throws, stops inside the budget, logged as may-have-been-sent", async () => {
    answers = ["throw", "hang"];
    const t0 = Date.now();
    await expect(notify()).resolves.toBeUndefined();
    expect(Date.now() - t0).toBeLessThan(10_000);
    const failed = events().filter((e) => e.event === "ops_alert_email_send_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ outcome: "may_have_been_sent" });
  });
});

describe("an SDK transport failure keeps the alert's status truthful (Codex P2 on #1948)", () => {
  it("a returned application_error, then a final refusal: two sends under one key, logged as may-have-been-sent", async () => {
    answers = [{ data: null, error: { name: "application_error" } }, invalid];
    await notify();
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((c) => c.options?.idempotencyKey)).size).toBe(1);
    const failed = events().filter((e) => e.event === "ops_alert_email_send_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ outcome: "may_have_been_sent", code: null, attempts: 2 });
  });
});

describe("recipients come from the validated ops list", () => {
  it("a bad or duplicate entry does not silence the alert: the valid addresses still get it, the drop is counted, no address logged", async () => {
    process.env.OPS_ALERT_EMAILS = "OnCall@Hone.test, oncall@hone.test, Ops <ops@hone.test>, backup@hone.test";
    await notify();
    expect(calls).toHaveLength(1);
    expect(calls[0].payload.to).toEqual(["oncall@hone.test", "backup@hone.test"]);
    const dropped = events().filter((e) => e.event === "ops_alert_email_recipients_dropped");
    expect(dropped).toHaveLength(1);
    expect(dropped[0]).toMatchObject({ dropped: 1 });
    expect(logs.join("\n")).not.toMatch(/@hone\.test/i);
  });

  it("a list with nothing valid sends nothing and says so", async () => {
    process.env.OPS_ALERT_EMAILS = "Ops <ops@hone.test>, nope";
    await notify();
    expect(calls).toHaveLength(0);
    expect(events().some((e) => e.event === "ops_alert_email_disabled_recipients_invalid")).toBe(true);
    expect(logs.join("\n")).not.toMatch(/@hone\.test/i);
  });
});
