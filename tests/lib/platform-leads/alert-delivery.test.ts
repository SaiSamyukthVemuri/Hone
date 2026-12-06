import { abortableRpc } from "./helpers/abortable-rpc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { IdempotentEmailTransport } from "@/lib/email/new-client-waitlist-send";
const ops = vi.hoisted(() => ({ calls: [] as unknown[] }));
const afterCtl = vi.hoisted(() => ({ handed: [] as unknown[], throws: false }));
vi.mock("next/server", () => ({
  after: (task: unknown) => {
    if (afterCtl.throws) throw new Error("after() called outside a request scope");
    afterCtl.handed.push(task);
  },
}));
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: async (input: unknown) => {
    ops.calls.push(input);
  },
}));
import {
  deliverPlatformLeadAlert,
  leadAlertConfigurationStatus,
  recipientDigest,
  recipientKey,
  recipientsChangedSettlement,
  schedulePlatformLeadAlert,
  settlementFor,
  sweepPlatformLeadAlerts,
} from "@/lib/platform-leads/alert-delivery";
const OPS = "ops@hone.example";
const ENV = { LEAD_ALERT_RECIPIENTS: OPS, ADMIN_EMAILS: OPS };
const ALERT = "8f0c2b7e-5d1a-4a2b-9c3d-4e5f6a7b8c9d";
const CLAIMED = {
  result: "claimed",
  alert_id: ALERT,
  claim_token: "token-1",
  attempt: 1,
  idempotency_key: `lead-alert/${ALERT}/1`,
  lead_kind: "demo_request",
  lead_id: "lead-1",
  event_at: "2026-10-11T18:05:00Z",
  lead_name: "Avery Lead",
  lead_email: "avery@example.test",
  practice_name: null,
  location: null,
  practice_type: null,
  practitioner_count: null,
  current_tool: null,
  has_notes: false,
  frozen_message: null,
  frozen_recipient_sha256: null,
};
const FREEZE = "freeze_platform_lead_alert_message";
const echoFreeze = (args: Record<string, unknown>) => [
  { result: "frozen", message: args.p_message, recipient_sha256: args.p_recipient_sha256 },
];
type Call = { fn: string; args: Record<string, unknown> };
function fakeAdmin(answers: Record<string, unknown>, calls: Call[]): SupabaseClient {
  return {
    rpc: abortableRpc(async (fn: string, args: Record<string, unknown> = {}) => {
      calls.push({ fn, args });
      if (fn === FREEZE && !(FREEZE in answers)) return { data: echoFreeze(args), error: null };
      const answer = answers[fn];
      if (answer instanceof Error) throw answer;
      if (answer && typeof answer === "object" && "error" in (answer as object)) return answer;
      return { data: answer, error: null };
    }),
  } as unknown as SupabaseClient;
}
function transport(answer: () => Promise<unknown>): IdempotentEmailTransport {
  return { emails: { send: async () => (await answer()) as never } };
}
const LOST = { data: null, error: { code: "08006", message: "connection lost" } };
const okTransport = () => transport(async () => ({ data: { id: "m" }, error: null }));
function counting() {
  const sends = { count: 0 };
  const t = transport(async () => {
    sends.count += 1;
    return { data: { id: "m" }, error: null };
  });
  return { sends, t };
}
const deps = (admin: SupabaseClient, over: Record<string, unknown> = {}) => ({
  admin,
  transport: okTransport(),
  env: ENV,
  appOrigin: () => "https://hone.example",
  ...over,
});
function claimingAdmin(
  settle: (fn: string) => { data: unknown; error: unknown },
  opts: { expired?: number; claimsBeforeNone?: number; calls?: Call[]; failing?: string } = {},
) {
  const state = { claims: 0 };
  const admin = {
    rpc: abortableRpc(async (fn: string, args: Record<string, unknown> = {}) => {
      if (fn === opts.failing) return { data: null, error: { code: "08006", message: "lost" } };
      if (fn === FREEZE) return { data: echoFreeze(args), error: null };
      opts.calls?.push({ fn, args });
      if (fn === "expire_platform_lead_alerts") return { data: opts.expired ?? 0, error: null };
      if (fn === "claim_platform_lead_alert") {
        state.claims += 1;
        const none = state.claims > (opts.claimsBeforeNone ?? Infinity);
        return { data: [none ? { ...CLAIMED, result: "none" } : { ...CLAIMED, claim_token: `t${state.claims}` }], error: null };
      }
      return settle(fn);
    }),
  } as unknown as SupabaseClient;
  return { admin, state };
}
beforeEach(() => {
  ops.calls.length = 0;
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
describe("settlementFor: the provider's answer as the alert's next state", () => {
  it.each([
    [{ status: "accepted", messageId: "m1" }, { outcome: "accepted", messageId: "m1" }],
    [{ status: "ambiguous", reason: "timeout" }, { outcome: "retry", errorCode: "provider_timeout" }],
    [{ status: "ambiguous", reason: "no_message_id" }, { outcome: "retry", errorCode: "provider_exception" }],
    [{ status: "ambiguous", reason: "concurrent" }, { outcome: "retry", errorCode: "provider_unavailable", providerError: "concurrent_idempotent_requests" }],
    ...["validation_error", "invalid_to_address", "missing_required_field", "invalid_idempotency_key", "invalid_idempotent_request"].map((code) => [
      { status: "rejected", code },
      { outcome: "fail", errorCode: "provider_rejected", providerError: code },
    ]),
    ...["rate_limit_exceeded", "unrecognized_provider_error"].map((code) => [
      { status: "rejected", code },
      { outcome: "retry", errorCode: "provider_unavailable", providerError: code },
    ]),
    [{ status: "rejected", code: "not_configured" }, { outcome: "retry", errorCode: "transport_not_configured" }],
    [{ status: "rejected", code: null }, { outcome: "retry", errorCode: "provider_exception" }],
  ] as Array<[unknown, unknown]>)("%j settles as %j", (answer, expected) => {
    expect(settlementFor(answer as Parameters<typeof settlementFor>[0])).toEqual(expected);
  });
});
describe("deliverPlatformLeadAlert", () => {
  it("a provider that never answers: the 15-second ceiling becomes a retry, under the alert's own key", async () => {
    vi.useFakeTimers();
    const calls: Call[] = [];
    const keys: Array<string | undefined> = [];
    const hanging: IdempotentEmailTransport = {
      emails: {
        send: (_payload, options) => {
          keys.push(options?.idempotencyKey);
          return new Promise(() => undefined);
        },
      },
    };
    const running = deliverPlatformLeadAlert(
      ALERT,
      deps(fakeAdmin({ claim_platform_lead_alert: [CLAIMED], settle_platform_lead_alert: "retry_scheduled" }, calls), { transport: hanging }),
    );
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await running).toEqual({ result: "retry_scheduled" });
    expect(keys).toEqual([recipientKey(`lead-alert/${ALERT}/1`, OPS)]);
    expect(calls.find((c) => c.fn === "settle_platform_lead_alert")?.args).toMatchObject({
      p_alert_id: ALERT,
      p_claim_token: "token-1",
      p_outcome: "retry",
      p_error_code: "provider_timeout",
    });
  });
  it.each([
    [
      "a claim that answers none (even with a full-looking row): no freeze, no settle, and the queue is drained",
      { claim_platform_lead_alert: [{ ...CLAIMED, result: "none" }] },
      ENV,
      { drained: true },
      "claim_platform_lead_alert",
    ],
    [
      "LEAD_ALERT_RECIPIENTS unset: ok with a blocker, touching only the expiry and the blocker record",
      { record_platform_lead_alerts_unconfigured: 3 },
      { ADMIN_EMAILS: OPS },
      { blocked: "recipient_not_configured", blockedAlerts: 3 },
      "record_platform_lead_alerts_unconfigured",
    ],
  ])("%s, and nothing is sent", async (_name, answers, env, summaryFields, secondCall) => {
    const calls: Call[] = [];
    const { sends, t } = counting();
    const summary = await sweepPlatformLeadAlerts(deps(fakeAdmin({ expire_platform_lead_alerts: 0, ...answers }, calls), { transport: t, env }));
    expect(summary).toMatchObject({ ok: true, attempted: 0, accepted: 0, ...summaryFields });
    expect(calls.map((c) => c.fn)).toEqual(["expire_platform_lead_alerts", secondCall]);
    expect(sends.count).toBe(0);
  });
  it.each([
    [{ data: 1, error: null }, true],
    [{ data: null, error: { code: "08006", message: "lost" } }, false],
  ])("blocked configuration claims nothing, sends nothing, and reports whether the blocker persisted", async (answer, recorded) => {
    const calls: Call[] = [];
    const { sends, t } = counting();
    const out = await deliverPlatformLeadAlert(
      ALERT,
      deps(fakeAdmin({ record_platform_lead_alerts_unconfigured: answer }, calls), { transport: t, env: { ADMIN_EMAILS: OPS } }),
    );
    expect(out).toEqual({ result: "blocked", code: "recipient_not_configured", recorded });
    expect(calls.map((c) => c.fn)).toEqual(["record_platform_lead_alerts_unconfigured"]);
    expect(calls[0].args).toEqual({ p_error_code: "recipient_not_configured", p_alert_id: ALERT });
    expect(sends.count).toBe(0);
  });
  it("a final failure raises one ops alert carrying ids and codes, never lead details", async () => {
    const out = await deliverPlatformLeadAlert(
      ALERT,
      deps(fakeAdmin({ claim_platform_lead_alert: [CLAIMED], settle_platform_lead_alert: "failed" }, []), {
        transport: transport(async () => ({ data: null, error: { name: "validation_error", message: "bad", statusCode: 422 } })),
      }),
    );
    expect(out).toEqual({ result: "failed" });
    expect(ops.calls).toHaveLength(1);
    const text = JSON.stringify(ops.calls[0]);
    expect(text).toContain(ALERT);
    expect(text).toContain("provider_rejected");
    expect(text).not.toMatch(/Avery|avery@example/);
  });
  it.each([
    ["an unsettled send reports settle_error", { claim_platform_lead_alert: [CLAIMED], settle_platform_lead_alert: LOST }, "settle_error", 1],
    ["a database that throws never throws out", { claim_platform_lead_alert: new Error("boom") }, "threw", 0],
    ["nothing to claim sends nothing", { claim_platform_lead_alert: [{ ...CLAIMED, result: "none" }] }, "none", 0],
  ])("%s", async (_name, answers, result, sent) => {
    const { sends, t } = counting();
    const out = await deliverPlatformLeadAlert(ALERT, deps(fakeAdmin(answers, []), { transport: t }));
    expect(out).toEqual({ result });
    expect(sends.count).toBe(sent);
  });
});
describe("sweepPlatformLeadAlerts", () => {
  it("expires first, then stops at the first empty claim", async () => {
    const calls: Call[] = [];
    const { admin } = claimingAdmin(() => ({ data: "accepted", error: null }), { expired: 2, claimsBeforeNone: 2, calls });
    const summary = await sweepPlatformLeadAlerts(deps(admin));
    expect(summary).toMatchObject({ ok: true, expired: 2, attempted: 2, accepted: 2 });
    expect(calls[0].fn).toBe("expire_platform_lead_alerts");
    expect(calls.filter((c) => c.fn === "claim_platform_lead_alert").every((c) => c.args.p_alert_id === null)).toBe(true);
    expect(ops.calls).toHaveLength(1);
    expect(JSON.stringify(ops.calls[0])).toContain("platform_lead_alerts_expired");
  });
  it("a lost settle FAILS the run and stops it (Codex P2 4243922093)", async () => {
    const { admin, state } = claimingAdmin(() => LOST);
    const summary = await sweepPlatformLeadAlerts(deps(admin));
    expect(summary).toMatchObject({ ok: false, attempted: 1, accepted: 0, other: 0 });
    expect(state.claims).toBe(1);
  });
  it("is bounded per run", async () => {
    const { admin, state } = claimingAdmin(() => ({ data: "retry_scheduled", error: null }));
    const summary = await sweepPlatformLeadAlerts(deps(admin, { maxAlerts: 3 }));
    expect(summary).toMatchObject({ attempted: 3, retryScheduled: 3 });
    expect(state.claims).toBe(3);
  });
});
describe("leadAlertConfigurationStatus", () => {
  it("masks the recipient, and names the blocker when there is one", () => {
    expect(
      leadAlertConfigurationStatus({ env: ENV, transport: transport(async () => ({})), appOrigin: () => "https://hone.example" }),
    ).toEqual({ state: "ready", maskedRecipients: ["o•••@h•••.example"] });
    expect(leadAlertConfigurationStatus({ env: ENV, transport: null, appOrigin: () => "x" })).toEqual({
      state: "blocked",
      code: "transport_not_configured",
    });
  });
});
describe("every worker database call: its failure fails the run", () => {
  it.each([
    "expire_platform_lead_alerts",
    "claim_platform_lead_alert",
    "freeze_platform_lead_alert_message",
    "settle_platform_lead_alert",
    "record_platform_lead_alerts_unconfigured",
  ])("%s failing -> ok:false", async (failing) => {
    const blocked = failing === "record_platform_lead_alerts_unconfigured";
    const { admin } = claimingAdmin((fn) => ({ data: fn === "settle_platform_lead_alert" ? "accepted" : 1, error: null }), { failing });
    const summary = await sweepPlatformLeadAlerts(deps(admin, { env: blocked ? { ADMIN_EMAILS: OPS } : ENV, maxAlerts: 1 }));
    expect(summary.ok, failing).toBe(false);
  });
});
describe("the payload is frozen per generation", () => {
  type Sent = { payload: Record<string, unknown>; key: string | undefined };
  const recording = (sent: Sent[]): IdempotentEmailTransport => ({
    emails: {
      send: async (payload, options) => {
        sent.push({ payload: payload as unknown as Record<string, unknown>, key: options?.idempotencyKey });
        return { data: null, error: { name: "internal_server_error", message: "x", statusCode: 500 } } as never;
      },
    },
  });
  it("a retry after the origin, renderer input and lead fields change sends the first attempt's bytes under the same key", async () => {
    const calls: Call[] = [];
    const sent: Sent[] = [];
    await deliverPlatformLeadAlert(
      ALERT,
      deps(fakeAdmin({ claim_platform_lead_alert: [CLAIMED], settle_platform_lead_alert: "retry_scheduled" }, calls), {
        transport: recording(sent),
        appOrigin: () => "https://first.example",
      }),
    );
    const freeze = calls.find((c) => c.fn === FREEZE)!.args;
    expect(freeze).toMatchObject({ p_alert_id: ALERT, p_claim_token: "token-1", p_recipient_sha256: recipientDigest(OPS) });
    expect(Object.keys(freeze.p_message as object).sort()).toEqual(["from", "html", "subject", "text"]);
    expect(sent[0].payload).toEqual({ ...(freeze.p_message as object), to: OPS });
    const calls2: Call[] = [];
    await deliverPlatformLeadAlert(
      ALERT,
      deps(
        fakeAdmin({
          claim_platform_lead_alert: [{
            ...CLAIMED, claim_token: "token-2", attempt: 2, lead_name: "Someone Else",
            frozen_message: freeze.p_message, frozen_recipient_sha256: freeze.p_recipient_sha256,
          }],
          settle_platform_lead_alert: "retry_scheduled",
        }, calls2),
        { transport: recording(sent), appOrigin: () => "https://second.example" },
      ),
    );
    expect(calls2.map((c) => c.fn)).not.toContain(FREEZE);
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent[1].payload)).toBe(JSON.stringify(sent[0].payload));
    expect(sent[1].key).toBe(sent[0].key);
    expect(JSON.stringify(sent[1].payload)).not.toContain("second.example");
  });
  it("first writer wins: when the database already holds a message, that one is sent, not this render", async () => {
    const sent: Sent[] = [];
    const held = { from: "Hone <alerts@hone.example>", subject: "held", html: "<p>held</p>", text: "held" };
    await deliverPlatformLeadAlert(
      ALERT,
      deps(
        fakeAdmin({
          claim_platform_lead_alert: [CLAIMED],
          [FREEZE]: [{ result: "existing", message: held, recipient_sha256: recipientDigest(OPS) }],
          settle_platform_lead_alert: "retry_scheduled",
        }, []),
        { transport: recording(sent) },
      ),
    );
    expect(sent.map((x) => x.payload)).toEqual([{ ...held, to: OPS }]);
  });
  it("a changed recipient is not sent, and after an earlier attempt the alert fails as MAY-HAVE-BEEN-SENT (provider_exception), not known-unsent", async () => {
    const calls: Call[] = [];
    const sent: Sent[] = [];
    const out = await deliverPlatformLeadAlert(
      ALERT,
      deps(
        fakeAdmin({
          claim_platform_lead_alert: [{
            ...CLAIMED, attempt: 2,
            frozen_message: { from: "f", subject: "s", html: "h", text: "t" },
            frozen_recipient_sha256: recipientDigest("old@hone.example"),
          }],
          settle_platform_lead_alert: "failed",
        }, calls),
        { transport: recording(sent) },
      ),
    );
    expect(out).toEqual({ result: "failed" });
    expect(sent).toEqual([]);
    expect(calls.find((c) => c.fn === "settle_platform_lead_alert")?.args).toMatchObject({ p_outcome: "fail", p_error_code: "provider_exception" });
  });
  it("with no earlier attempt that could have sent anything, a changed recipient is known-unsent: recipient_changed", () => {
    expect(recipientsChangedSettlement(1, ALERT)).toEqual({ outcome: "fail", errorCode: "recipient_changed" });
    expect(recipientsChangedSettlement(2, ALERT)).toEqual({ outcome: "fail", errorCode: "provider_exception" });
  });
  it.each([
    [{ data: null, error: { code: "08006", message: "lost" } }, "freeze_error"],
    [[{ result: "stale_claim", message: null, recipient_sha256: null }], "stale_claim"],
    [[{ result: "invalid_input", message: null, recipient_sha256: null }], "freeze_error"],
  ])("a failed or stale freeze sends nothing (%j -> %s)", async (answer, expected) => {
    const sent: Sent[] = [];
    const calls: Call[] = [];
    const out = await deliverPlatformLeadAlert(
      ALERT,
      deps(fakeAdmin({ claim_platform_lead_alert: [CLAIMED], [FREEZE]: answer }, calls), { transport: recording(sent) }),
    );
    expect(out).toEqual({ result: expected });
    expect(sent).toEqual([]);
    expect(calls.map((c) => c.fn)).not.toContain("settle_platform_lead_alert");
  });
});
describe("schedulePlatformLeadAlert", () => {
  beforeEach(() => {
    afterCtl.handed.length = 0;
    afterCtl.throws = false;
  });
  it("hands after() a promise, not a callback, and does not start the work synchronously", async () => {
    const started: string[] = [];
    const task = schedulePlatformLeadAlert(ALERT, async (id) => {
      started.push(id);
    });
    expect(afterCtl.handed).toHaveLength(1);
    expect(afterCtl.handed[0]).toBeInstanceOf(Promise);
    expect(started).toEqual([]);
    await task;
    expect(started).toEqual([ALERT]);
  });
  it("never rejects, even when delivery throws; outside a request scope it still runs", async () => {
    await expect(schedulePlatformLeadAlert(ALERT, async () => { throw new Error("boom"); })).resolves.toBeUndefined();
    afterCtl.throws = true;
    const ran: string[] = [];
    await schedulePlatformLeadAlert(ALERT, async (id) => { ran.push(id); });
    expect(ran).toEqual([ALERT]);
  });
});
