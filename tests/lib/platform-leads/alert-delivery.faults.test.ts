import { Resend } from "resend";
import { afterEach, expect, it, vi } from "vitest";
import type { IdempotentEmailTransport } from "@/lib/email/new-client-waitlist-send";
import {
  deliverPlatformLeadAlert, LEAD_ALERT_LEASE_SECONDS, recipientKey, sweepPlatformLeadAlerts,
} from "@/lib/platform-leads/alert-delivery";
import { leadAlertMayHaveBeenSent } from "@/lib/platform-leads/alert-status";
import { fakeLeadAlertDb, fakeResendFetch } from "./helpers/fake-transports";

vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: vi.fn() }));

function scenario(seed: number) {
  vi.useFakeTimers({ now: Date.UTC(2026, 9, 12) + seed });
  const db = fakeLeadAlertDb();
  const provider = fakeResendFetch();
  vi.stubGlobal("fetch", provider.fetch);
  const transport = new Resend("re_test_not_a_key") as unknown as IdempotentEmailTransport;
  const id = `alert-${seed}`;
  db.add(id);
  const to = `ops-${seed}@example.test`;
  const key = recipientKey(db.alert(id).key, to);
  const deps = { admin: db.client, transport, env: { LEAD_ALERT_RECIPIENTS: to }, appOrigin: () => "https://example.test" };
  async function checkDrained() {
    expect(await sweepPlatformLeadAlerts(deps)).toMatchObject({ ok: true, drained: true, attempted: 0 });
    expect(db.alert(id).token).toBeNull();
    expect(db.inflight).toBe(0);
    expect(provider.delivered).toBe(1);
    expect(provider.inflight).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  }
  return { db, provider, deps, id, key, to, checkDrained };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("[seed 3101] aborts a lost response at the per-send deadline and recovers the original receipt", async () => {
  const { db, provider, deps, id, key, checkDrained } = scenario(3101);
  provider.setMode("accept-then-hang");
  const run = sweepPlatformLeadAlerts(deps);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await run).toMatchObject({ ok: true, retryScheduled: 1 });
  expect(db.alert(id)).toMatchObject({ status: "pending", lastErrorCode: "provider_timeout", token: null });
  expect(provider.delivered).toBe(1);
  provider.setMode("ok");
  await vi.advanceTimersByTimeAsync(120_000);
  expect(await sweepPlatformLeadAlerts(deps)).toMatchObject({ accepted: 1 });
  expect(provider.requests.map(r => r.key)).toEqual([key, key]);
  expect(db.alert(id)).toMatchObject({ status: "accepted", messageId: "email-1", attempts: 2 });
  await checkDrained();
});

it("[seed 3102] reclaims a worker's abandoned frozen message only after the lease expires", async () => {
  const { db, provider, deps, id, key, checkDrained } = scenario(3102);
  db.stalls.freeze_platform_lead_alert_message = "after";
  const run = sweepPlatformLeadAlerts({ ...deps, budgetMs: 8_000 });
  await vi.advanceTimersByTimeAsync(8_000);
  expect(await run).toMatchObject({ timedOut: true, unknown: 1 });
  const frozen = db.alert(id).frozen;
  expect(frozen).toBeTruthy();
  expect(db.settles).toHaveLength(0);
  expect(provider.requests).toHaveLength(0);
  delete db.stalls.freeze_platform_lead_alert_message;
  await vi.advanceTimersByTimeAsync(LEAD_ALERT_LEASE_SECONDS * 1000 - 8_001);
  expect(await deliverPlatformLeadAlert(id, deps)).toEqual({ result: "none" });
  await vi.advanceTimersByTimeAsync(1);
  expect(await sweepPlatformLeadAlerts({ ...deps, appOrigin: () => "https://changed.example" })).toMatchObject({ accepted: 1 });
  expect(provider.requests.map(r => r.key)).toEqual([key]);
  expect(JSON.parse(provider.requests[0].body)).toMatchObject(frozen as object);
  expect(db.alert(id)).toMatchObject({ status: "accepted", messageId: "email-1", attempts: 2 });
  await checkDrained();
});

it("[seed 3103] a different payload under an accepted key cannot authorize a fresh send", async () => {
  const { db, provider, deps, id, key, to, checkDrained } = scenario(3103);
  const first = await deps.transport.emails.send({
    from: "sender@example.test", to, subject: "Original", text: "Original", html: "Original",
  }, { idempotencyKey: key });
  expect(first?.data?.id).toBe("email-1");
  expect(await deliverPlatformLeadAlert(id, deps)).toEqual({ result: "failed" });
  expect(provider.requests.map(r => r.key)).toEqual([key, key]);
  expect(db.settles[0].p_provider_error).toBe("invalid_idempotent_request");
  const row = db.alert(id);
  expect(row).toMatchObject({ status: "failed", messageId: null });
  await checkDrained();
  expect(leadAlertMayHaveBeenSent(row.lastErrorCode, row.attempts)).toBe(true);
});

it("[seed 3104] a later refusal cannot disprove acceptance before a timeout", async () => {
  const { db, provider, deps, id, checkDrained } = scenario(3104);
  provider.setMode("accept-then-hang");
  const run = sweepPlatformLeadAlerts({ ...deps, budgetMs: 8_000 });
  await vi.advanceTimersByTimeAsync(8_000);
  expect(await run).toMatchObject({ retryScheduled: 1 });
  expect(provider.delivered).toBe(1);
  await vi.advanceTimersByTimeAsync(120_000);
  const refused = { emails: { send: async () => ({ data: null, error: { name: "validation_error" } }) } };
  expect(await deliverPlatformLeadAlert(id, { ...deps, transport: refused })).toEqual({ result: "failed" });
  expect(db.settles[1].p_provider_error).toBe("validation_error");
  const row = db.alert(id);
  expect(row).toMatchObject({ status: "failed", attempts: 2 });
  await checkDrained();
  expect(leadAlertMayHaveBeenSent(row.lastErrorCode, row.attempts)).toBe(true);
});

it("[seed 3105] one recipient's refusal cannot mask another recipient's key conflict", async () => {
  const { db, deps, id, key, to, checkDrained } = scenario(3105);
  await deps.transport.emails.send({
    from: "sender@example.test", to, subject: "Original", text: "Original", html: "Original",
  }, { idempotencyKey: key });
  const transport: IdempotentEmailTransport = {
    emails: {
      send: async (payload, options) => payload.to === to
        ? deps.transport.emails.send(payload, options)
        : { data: null, error: { name: "validation_error" } },
    },
  };
  const env = { LEAD_ALERT_RECIPIENTS: `other@example.test,${to}` };
  expect(await deliverPlatformLeadAlert(id, { ...deps, env, transport })).toEqual({ result: "failed" });
  const row = db.alert(id);
  expect(row).toMatchObject({ status: "failed", attempts: 1 });
  await checkDrained();
  expect(leadAlertMayHaveBeenSent(row.lastErrorCode, row.attempts)).toBe(true);
});
