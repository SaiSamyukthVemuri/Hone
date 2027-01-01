const privacyAlerts = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (input: Record<string, unknown>) => { privacyAlerts.push(input); } }));
import type { EmailOperationBinding } from "@/lib/email/operation-dispatch";
import type { EmailOperationRender, EmailOperationObservation } from "@/lib/email/operation-state";
type VisibilityRead = { data: { address_visibility?: unknown } | null; error: { code: string } | null };
function operationAdmin(rpc: unknown, read: VisibilityRead = { data: { address_visibility: "both" }, error: null }) {
  return { rpc, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => read }) }) }) } as unknown as import("@supabase/supabase-js").SupabaseClient;
}
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FAKE_MESSAGE_ID,
  type FakeResendMode,
} from "@/lib/email/e2e-fake-resend";
const KNOWN_FAKE_MODES: FakeResendMode[] = [
  "success",
  "reject",
  "throw",
  "failonce",
  "hold",
];
import { claimEmailSend, claimEmailSendOutcome, recordEmailAttempt, recordEmailResult, logEmailFailure, sendCancellationEmail, sendEmailSafely } from "@/lib/email/send-appointment";
const BASE = { subject: "s", html: "<p>h</p>", text: "t" };
afterEach(() => {
  vi.unstubAllEnvs();
});
describe("the fake transport decides the outcome, per recipient", () => {
  it("accepts an ordinary recipient and reports the provider message id", async () => {
    vi.stubEnv("HONE_E2E_FAKE_RESEND", "1");
    const result = await sendEmailSafely({ ...BASE, to: "client@harness.local" });
    expect(result.ok).toBe(true);
    expect(result.ok && result.messageId).toBe(FAKE_MESSAGE_ID);
  });
  it("a `reject+` recipient is REFUSED, terminally, as a closed category", async () => {
    vi.stubEnv("HONE_E2E_FAKE_RESEND", "1");
    const result = await sendEmailSafely({
      ...BASE,
      to: "reject+abc@harness.local",
    });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toBe("provider_rejected");
    expect(result.ok === false && result.retryable).toBe(false);
  });
  it("a `throw+` recipient surfaces a provider EXCEPTION, not a silent success", async () => {
    vi.stubEnv("HONE_E2E_FAKE_RESEND", "1");
    const result = await sendEmailSafely({
      ...BASE,
      to: "throw+abc@harness.local",
    });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toBe("unknown");
    expect(result.ok === false && result.retryable).toBe(true);
  });
  it("the refusal is NOT an artifact of the recipient being invalid", async () => {
    vi.stubEnv("HONE_E2E_FAKE_RESEND", "1");
    const ok = await sendEmailSafely({ ...BASE, to: "plain+abc@harness.local" });
    expect(ok.ok).toBe(true);
  });
});
describe("the provider key of a retryable client email", () => {
  const sendWithTransport = async (idempotencyKey?: string) => {
    vi.resetModules();
    const send = vi.fn(async () => ({ data: { id: "m1" }, error: null }));
    vi.doMock("@/lib/email/client", () => ({ FROM_ADDRESS: "Hone <hello@hone.care>", resend: null, getResendTransport: () => ({ emails: { send } }) }));
    try {
      const mod = await import("@/lib/email/send-appointment");
      expect((await mod.sendEmailSafely({ ...BASE, to: "client@harness.local", idempotencyKey })).ok).toBe(true);
    } finally {
      vi.doUnmock("@/lib/email/client");
      vi.resetModules();
    }
    return send.mock.calls[0] as unknown[];
  };
  it("reaches the provider as its idempotency key", async () => {
    expect((await sendWithTransport("k1"))[1]).toEqual({ idempotencyKey: "k1" });
  });
  it("is absent for every caller that gives none", async () => {
    expect(await sendWithTransport()).toHaveLength(1);
  });
});
describe("production behaviour is unchanged", () => {
  const freshSend = async (env: Record<string, string>, to: string) => {
    vi.resetModules();
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const mod = await import("@/lib/email/send-appointment");
    return mod.sendEmailSafely({ ...BASE, to });
  };
  it("with the fake marker ABSENT and no API key, the send is refused as unconfigured", async () => {
    const result = await freshSend(
      { HONE_E2E_FAKE_RESEND: "", RESEND_API_KEY: "" },
      "client@example.com",
    );
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toBe("not_configured");
  });
  it("a deployed runtime signal makes the fake marker REFUSE AT IMPORT", async () => {
    vi.resetModules();
    vi.stubEnv("HONE_E2E_FAKE_RESEND", "1");
    vi.stubEnv("VERCEL", "1");
    await expect(import("@/lib/email/send-appointment")).rejects.toThrow(
      /must never be set in a deployed environment/i,
    );
  });
});
describe("the bypass cannot return", () => {
  const source = readFileSync(
    path.resolve(__dirname, "../../../lib/email/send-appointment.ts"),
    "utf8",
  );
  it("resolves the transport and never imports the raw `resend` client", () => {
    expect(source).toMatch(/getResendTransport/);
    const importLine = /import\s*\{([^}]*)\}\s*from\s*"@\/lib\/email\/client"/.exec(
      source,
    );
    expect(importLine, "the client import could not be located").toBeTruthy();
    expect(importLine![1]).not.toMatch(/(^|[\s,])resend([\s,]|$)/);
  });
  it("sends through the resolved transport, not a module-level client", () => {
    expect(source).toMatch(/transport\.emails\.send\(/);
    expect(source).not.toMatch(/\bresend\.emails\.send\(/);
  });
});
describe("the lane default and the acceptance seam are ONE contract", () => {
  const laneEnv = readFileSync(
    path.resolve(__dirname, "../../../e2e/helpers/local-env.ts"),
    "utf8",
  );
  const seedSource = readFileSync(
    path.resolve(__dirname, "../../../e2e/helpers/seed.ts"),
    "utf8",
  );
  it("the lane refuses by default, so a degraded-path spec gets a real refusal", () => {
    expect(laneEnv).toMatch(
      /HONE_E2E_FAKE_RESEND_DEFAULT_MODE:\s*"reject"/,
    );
  });
  it("and the welcome-email seam opts IN to acceptance, so success coverage survives", () => {
    expect(seedSource).toMatch(/ownerEmail \?\? `success\+owner-\$\{runId\}@harness\.local`/);
  });
  it("the mode vocabulary the lane and seeds use is the one the fake implements", () => {
    for (const mode of ["success", "reject"]) {
      expect(KNOWN_FAKE_MODES).toContain(mode);
    }
  });
});
describe("MSG-004 cancellation transport result is observable", () => {
  const cancellation = (to: string) => sendCancellationEmail({
    appointmentId: "appt-synthetic",
    to, recipientName: "Synthetic", clientName: "Synthetic",
    studio: { name: "Synthetic", timezone: "UTC" } as Parameters<typeof sendCancellationEmail>[0]["studio"],
    serviceName: "Consultation", durationMinutes: 30, startsAt: new Date("2099-01-01T12:00:00Z"),
    actorName: "Synthetic owner", actorRole: "owner", reason: null, isClient: true,
  });
  it.each([["client@harness.local", true], ["reject+cancel@harness.local", false], ["throw+cancel@harness.local", false]] as const)("returns the fake transport outcome for %s", async (to, ok) => {
    vi.stubEnv("HONE_E2E_FAKE_RESEND", "1");
    // Constraint: the template read is answered at once, because a failed read retries in the background and lands in a later test.
    const read = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json([]));
    try {
      expect(await cancellation(to)).toMatchObject({ ok });
      expect(read).toHaveBeenCalledTimes(1);
    } finally { read.mockRestore(); }
  });
});
describe("reminder claim outcome preserves legacy boolean callers", () => {
  it.each([
    [true, null, "claimed", true], [false, null, "not_claimed", false],
    [null, new Error("SYNTHETIC_PRIVATE RPC failure"), "unavailable", false],
    [null, null, "unavailable", false], ["true", null, "unavailable", false],
    [true, undefined, "unavailable", false], [false, false, "unavailable", false],
  ] as const)("classifies a claim reply without changing the legacy boolean contract (%s)", async (data, error, outcome, legacy) => {
    const rpc = vi.fn(async () => ({ data, error })); const admin = { rpc } as unknown as Parameters<typeof claimEmailSend>[0];
    expect(await claimEmailSendOutcome(admin, "synthetic-appointment", "reminder_24h")).toBe(outcome);
    expect(await claimEmailSend(admin, "synthetic-appointment", "reminder_24h")).toBe(legacy);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith("claim_email_send", { p_appointment_id: "synthetic-appointment", p_email_type: "reminder_24h" });
  });
  it("throwing RPC or diagnostic sink never turns unavailable into a collision or grant", async () => {
    const sink = vi.spyOn(console, "error").mockImplementation(() => { throw new Error("SYNTHETIC_PRIVATE log failure"); });
    try {
      const rpc = vi.fn(async () => { throw new Error("SYNTHETIC_PRIVATE transport failure"); });
      const admin = { rpc } as unknown as Parameters<typeof claimEmailSend>[0];
      expect(await claimEmailSendOutcome(admin, "synthetic-appointment", "reminder_24h")).toBe("unavailable");
      expect(await claimEmailSend(admin, "synthetic-appointment", "reminder_24h")).toBe(false);
      expect(JSON.stringify(sink.mock.calls)).not.toContain("SYNTHETIC_PRIVATE");
    } finally { sink.mockRestore(); }
  });
});
describe("MSG-007 email failure logs have a closed payload", () => {
  const APPOINTMENT_ID = "11111111-1111-4111-8111-111111111111";
  const PRIVATE = "PRIVATE patient@example.invalid +16045550199 https://example.invalid/intake/SECRET_TOKEN private clinical note";
  it.each(["attempt", "result"] as const)("%s RPC failure preserves behavior without exporting IDs or error content", async (operation) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const rpc = vi.fn(async () => ({ data: null, error: new Error(PRIVATE) }));
    const admin = { rpc } as unknown as Parameters<typeof claimEmailSend>[0];
    try {
      if (operation === "attempt") await recordEmailAttempt(admin, APPOINTMENT_ID, "reminder_24h", false);
      else await recordEmailResult(admin, APPOINTMENT_ID, "reminder_24h", false);
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(rpc).toHaveBeenCalledWith(
        operation === "attempt" ? "record_email_attempt" : "record_email_result",
        { p_appointment_id: APPOINTMENT_ID, p_email_type: "reminder_24h", p_success: false },
      );
      const output = JSON.stringify(log.mock.calls);
      expect(output).toContain("reminder_24h");
      expect(output).not.toContain(APPOINTMENT_ID);
      for (const privatePart of ["PRIVATE", "patient@example.invalid", "+16045550199", "SECRET_TOKEN", "private clinical note"]) expect(output).not.toContain(privatePart);
    } finally { log.mockRestore(); }
  });
  it("final failure keeps the operator event and attempt count without raw provider text", async () => {
    privacyAlerts.length = 0;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      logEmailFailure({ appointmentId: APPOINTMENT_ID, emailType: "reminder_24h", error: PRIVATE, retryable: true, attemptNumber: 3 });
      await vi.waitFor(() => expect(privacyAlerts).toHaveLength(1));
      const output = JSON.stringify(log.mock.calls);
      expect(output).toContain("email_send_failed");
      expect(output).not.toContain(APPOINTMENT_ID);
      expect(output).not.toContain("PRIVATE");
      expect(JSON.stringify(privacyAlerts)).not.toContain("PRIVATE");
      expect(privacyAlerts[0]).toMatchObject({ event: "email_send_gave_up", appointmentId: APPOINTMENT_ID, safeDetails: { attempt_number: 3, email_type: "reminder_24h" } });
    } finally { log.mockRestore(); }
  });
  it("a lower retryable attempt remains log-only", async () => {
    privacyAlerts.length = 0;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      logEmailFailure({ appointmentId: APPOINTMENT_ID, emailType: "reminder_2h", error: PRIVATE, retryable: true, attemptNumber: 2 });
      await Promise.resolve();
      expect(privacyAlerts).toEqual([]);
      expect(JSON.stringify(log.mock.calls)).toContain("reminder_2h");
      expect(JSON.stringify(log.mock.calls)).not.toContain("PRIVATE");
    } finally { log.mockRestore(); }
  });
  it("unexpected runtime type/count inputs cannot smuggle private values into diagnostic fields", async () => {
    privacyAlerts.length = 0;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      logEmailFailure({ appointmentId: APPOINTMENT_ID, emailType: PRIVATE as "reminder_24h", error: PRIVATE, retryable: false, attemptNumber: 16045550199 });
      await vi.waitFor(() => expect(privacyAlerts).toHaveLength(1));
      expect(JSON.stringify([log.mock.calls, privacyAlerts[0]?.safeDetails, privacyAlerts[0]?.message])).not.toMatch(/PRIVATE|patient@example|16045550199|SECRET_TOKEN/);
      expect(privacyAlerts[0]).toMatchObject({ safeDetails: { email_type: "unknown", attempt_number: null } });
    } finally { log.mockRestore(); }
  });
});
describe("MSG-007 best-effort diagnostic sink and no-error controls", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  it.each(["attempt", "result"] as const)("successful %s RPC remains unchanged and log-free", async (kind) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const rpc = vi.fn(async () => ({ data: null, error: null })); const admin = { rpc } as unknown as Parameters<typeof recordEmailResult>[0];
      await (kind === "attempt" ? recordEmailAttempt : recordEmailResult)(admin, id, "reminder_24h", true);
      expect(rpc).toHaveBeenCalledExactlyOnceWith(kind === "attempt" ? "record_email_attempt" : "record_email_result", { p_appointment_id: id, p_email_type: "reminder_24h", p_success: true });
      expect(log).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });
  it.each(["attempt", "result"] as const)("a throwing log sink cannot replace %s settlement", async (kind) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => { throw new Error("SYNTHETIC_PRIVATE log sink"); });
    try {
      const rpc = vi.fn(async () => ({ data: null, error: new Error("SYNTHETIC_PRIVATE contact/token") })); const admin = { rpc } as unknown as Parameters<typeof recordEmailResult>[0];
      await expect((kind === "attempt" ? recordEmailAttempt : recordEmailResult)(admin, id, "reminder_24h", false)).resolves.toBeUndefined();
      expect(rpc).toHaveBeenCalledTimes(1); expect(JSON.stringify(log.mock.calls)).not.toContain("SYNTHETIC_PRIVATE");
    } finally { log.mockRestore(); }
  });
  it("a throwing console sink does not suppress the existing final-failure ops event", async () => {
    privacyAlerts.length = 0;
    const log = vi.spyOn(console, "error").mockImplementation(() => { throw new Error("SYNTHETIC_PRIVATE log sink"); });
    try {
      expect(() => logEmailFailure({ appointmentId: id, emailType: "reminder_24h", error: "SYNTHETIC_PRIVATE contact/token", retryable: true, attemptNumber: 3 })).not.toThrow();
      await vi.waitFor(() => expect(privacyAlerts).toHaveLength(1));
      expect(privacyAlerts[0]).toMatchObject({ event: "email_send_gave_up", appointmentId: id, safeDetails: { attempt_number: 3 } });
      expect(JSON.stringify([log.mock.calls, privacyAlerts])).not.toContain("SYNTHETIC_PRIVATE");
    } finally { log.mockRestore(); }
  });
});
describe("0247 original projection capability", () => {
  const projection = () => ({ kind: "reminder_24h", clientEmail: "client@harness.local", studioName: "Studio", timezone: "America/Toronto", startsAt: "2026-10-23T12:00:00.000Z", intake: { id: "intake-original", status: "in_progress" }, replyTo: null, attachments: null });
  const context = { operationId: "original-operation", studioId: "studio", appointmentId: "appointment", purpose: "reminder_24h" as const, authority: { appointment: "1", client: "2", studio: "3", intake: "4", service: "unassigned", practitioner: "unassigned" }, providerAccount: "fake-account", providerKey: "original-key" };
  async function setup() {
    const { createProjectedEmailOperationDispatchAdapter } = await import("@/lib/email/operation-dispatch");
    let config = "original-runtime";
    const authorize = vi.fn(async (_binding: EmailOperationBinding, _projection: EmailOperationRender) => { void [_binding, _projection]; return { kind: "authorized" as const, firstPossibleAttemptAt: new Date().toISOString(), retryNotAfter: null }; });
    const observe = vi.fn(async (_binding: EmailOperationBinding, _capability: string, _observation: EmailOperationObservation, _projection: EmailOperationRender) => { void [_binding, _capability, _observation, _projection]; });
    const send = vi.fn(async (_payload: { html: string }, _options: { idempotencyKey: string }) => { void [_payload, _options]; return { data: { id: FAKE_MESSAGE_ID }, error: null }; });
    const render = vi.fn((dto: EmailOperationRender) => { if (!("kind" in dto)) return null; return ({ from: "Hone <hello@hone.care>", to: dto.clientEmail, subject: "Intake", html: `<p>${dto.studioName}</p>`, text: dto.studioName }); });
    const adapter = createProjectedEmailOperationDispatchAdapter({ authorize, observe, send, render, currentRuntimeBinding: () => config });
    return { adapter, authorize, observe, send, render, changeConfig: () => { config = "replacement-runtime"; } };
  }
  it("rejects intake DTOs carrying unrequested clinical or contact fields", async () => {
    const { parseEmailOperationRender } = await import("@/lib/email/operation-state");
    expect(parseEmailOperationRender(projection())).not.toBeNull();
    expect(parseEmailOperationRender({ ...projection(), treatmentTime: { totalMinutes: 10, sessionCount: 1 } })).toBeNull();
    expect(parseEmailOperationRender({ ...projection(), owner_email: "private@harness.local" })).toBeNull();
    expect(parseEmailOperationRender({ ...projection(), replyTo: "private@harness.local" })).toBeNull();
  });
  it("renders only the detached original DTO and observes that same frozen object", async () => {
    const s = await setup(); const original = projection(); const handle = s.adapter.freeze(original, context)!;
    original.studioName = "replacement"; original.intake.id = "replacement-intake";
    const grant = (await s.adapter.authorize(handle))!;
    await s.adapter.dispatchAndSettle(handle, grant);
    expect(s.send.mock.calls[0][0].html).toBe("<p>Studio</p>");
    const frozen = s.authorize.mock.calls[0][1] as ReturnType<typeof projection>;
    expect(frozen.intake.id).toBe("intake-original");
    expect(Object.isFrozen(frozen.intake)).toBe(true);
    expect(s.observe.mock.calls[0][3]).toBe(frozen);
    expect(JSON.stringify([handle, grant])).toBe("[{},{}]");
  });
  it("holds config changes before authorize without any authority or SDK call", async () => {
    const s = await setup(); const h = s.adapter.freeze(projection(), context)!; s.changeConfig();
    expect(await s.adapter.authorize(h)).toBeNull(); expect(s.authorize).not.toHaveBeenCalled(); expect(s.send).not.toHaveBeenCalled();
  });
  it("a config change after grant cannot dispatch and cannot refund the possible effect", async () => {
    const s = await setup(); const h = s.adapter.freeze(projection(), context)!; const g = (await s.adapter.authorize(h))!; s.changeConfig();
    expect(await s.adapter.dispatchAndSettle(h, g)).toMatchObject({ observation: { kind: "unknown" } });
    expect(s.send).not.toHaveBeenCalled(); expect(s.observe).toHaveBeenCalledTimes(1);
    expect(await s.adapter.dispatchAndSettle(h, g)).toEqual({ kind: "held" });
  });
  it("lost authorization stays held without a new request/grant/SDK attempt", async () => {
    const s = await setup(); s.authorize.mockRejectedValueOnce(new Error("PRIVATE lost grant")); const h = s.adapter.freeze(projection(), context)!;
    expect(await s.adapter.authorize(h)).toBeNull(); expect(await s.adapter.authorize(h)).toBeNull(); expect(s.authorize).toHaveBeenCalledTimes(1); expect(s.send).not.toHaveBeenCalled();
  });
  it("rejects forged and cross-request capabilities without substituting the current DTO", async () => {
    const s = await setup(); const a = s.adapter.freeze(projection(), context)!; const b = s.adapter.freeze({ ...projection(), studioName: "current" }, context)!;
    const grant = (await s.adapter.authorize(a))!;
    expect(await s.adapter.authorize({})).toBeNull();
    expect(await s.adapter.dispatchAndSettle(b, grant)).toEqual({ kind: "held" }); expect(s.send).not.toHaveBeenCalled();
    expect(await s.adapter.dispatchAndSettle(a, grant)).toEqual({ kind: "held" });
  });
  it("late acceptance uses the ORIGINAL projection and capability after timeout", async () => {
    vi.useFakeTimers();
    try {
      const s = await setup(); let finish!: (v: { data: { id: string }; error: null }) => void;
      s.send.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      const original = projection(); const h = s.adapter.freeze(original, context)!; const g = (await s.adapter.authorize(h))!;
      const pending = s.adapter.dispatchAndSettle(h, g); await vi.advanceTimersByTimeAsync(15_000);
      expect(await pending).toMatchObject({ observation: { kind: "unknown", reason: "timeout" } });
      original.intake.id = "current-intake"; finish({ data: { id: FAKE_MESSAGE_ID }, error: null }); await vi.advanceTimersByTimeAsync(0);
      expect(s.observe).toHaveBeenCalledTimes(2); expect(s.observe.mock.calls[1][3]).toBe(s.observe.mock.calls[0][3]);
      expect(s.observe.mock.calls[1][3].intake!.id).toBe("intake-original"); expect(s.observe.mock.calls[1][1]).toBe(s.observe.mock.calls[0][1]);
      expect(s.send).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  describe("observation persistence is bounded separately", () => {
    const stall = (s: Awaited<ReturnType<typeof setup>>) => {
      let release!: () => void; let settledLate = false;
      s.observe.mockImplementationOnce(() => new Promise<void>((resolve) => { release = () => { settledLate = true; resolve(); }; }));
      return { release: () => release(), settled: () => settledLate };
    };
    it("a stalled persist after an ACCEPTED send returns within the bound with the real message id, unconfirmed, no resend, and the late settlement still lands", async () => {
      vi.useFakeTimers();
      try {
        const { OBSERVATION_PERSIST_BOUND_MS } = await import("@/lib/email/operation-dispatch");
        const s = await setup(); const st = stall(s);
        const h = s.adapter.freeze(projection(), context)!; const g = (await s.adapter.authorize(h))!;
        let done: unknown; void s.adapter.dispatchAndSettle(h, g).then((r) => { done = r; });
        await vi.advanceTimersByTimeAsync(OBSERVATION_PERSIST_BOUND_MS - 1); expect(done).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(done).toMatchObject({ kind: "observed", persistence: "unconfirmed", observation: { kind: "accepted", messageId: FAKE_MESSAGE_ID } });
        expect(OBSERVATION_PERSIST_BOUND_MS).toBeLessThan(15_000);
        expect(s.send).toHaveBeenCalledTimes(1); expect(s.observe).toHaveBeenCalledTimes(1);
        expect(st.settled()).toBe(false); st.release(); await vi.advanceTimersByTimeAsync(0);
        expect(st.settled()).toBe(true);
        expect(s.send).toHaveBeenCalledTimes(1); expect(s.observe).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(60_000); expect(s.send).toHaveBeenCalledTimes(1);
      } finally { vi.useRealTimers(); }
    });
    it("a stalled persist after the 15 s send timeout is bounded too (unknown/timeout, unconfirmed), still one send", async () => {
      vi.useFakeTimers();
      try {
        const { OBSERVATION_PERSIST_BOUND_MS } = await import("@/lib/email/operation-dispatch");
        const s = await setup(); s.send.mockImplementationOnce(() => new Promise(() => {})); stall(s);
        const h = s.adapter.freeze(projection(), context)!; const g = (await s.adapter.authorize(h))!;
        let done: unknown; void s.adapter.dispatchAndSettle(h, g).then((r) => { done = r; });
        await vi.advanceTimersByTimeAsync(15_000); expect(done).toBeUndefined();
        await vi.advanceTimersByTimeAsync(OBSERVATION_PERSIST_BOUND_MS);
        expect(done).toMatchObject({ persistence: "unconfirmed", observation: { kind: "unknown", reason: "timeout" } });
        expect(s.send).toHaveBeenCalledTimes(1);
      } finally { vi.useRealTimers(); }
    });
    it("a fast persist is unchanged: recorded, immediately, no timer left running", async () => {
      vi.useFakeTimers();
      try {
        const s = await setup(); const h = s.adapter.freeze(projection(), context)!; const g = (await s.adapter.authorize(h))!;
        expect(await s.adapter.dispatchAndSettle(h, g)).toMatchObject({ persistence: "recorded", observation: { kind: "accepted" } });
        expect(vi.getTimerCount()).toBe(0);
      } finally { vi.useRealTimers(); }
    });
    it("a persist that REJECTS is still unconfirmed at once (unchanged)", async () => {
      const s = await setup(); s.observe.mockRejectedValueOnce(new Error("PRIVATE unavailable"));
      const h = s.adapter.freeze(projection(), context)!; const g = (await s.adapter.authorize(h))!;
      expect(await s.adapter.dispatchAndSettle(h, g)).toMatchObject({ persistence: "unconfirmed", observation: { kind: "accepted" } });
    });
    it("one stalled persist does not hold the next candidate past the bound: the later send happens by +bound", async () => {
      vi.useFakeTimers();
      try {
        const { OBSERVATION_PERSIST_BOUND_MS } = await import("@/lib/email/operation-dispatch");
        const s = await setup(); stall(s);
        const handle = async () => { const h = s.adapter.freeze(projection(), context)!; const g = (await s.adapter.authorize(h))!; return s.adapter.dispatchAndSettle(h, g); };
        const first = handle();
        const second = first.then(() => handle());
        await vi.advanceTimersByTimeAsync(OBSERVATION_PERSIST_BOUND_MS);
        expect(await first).toMatchObject({ persistence: "unconfirmed" });
        await vi.advanceTimersByTimeAsync(0);
        expect(await second).toMatchObject({ persistence: "recorded" });
        expect(s.send).toHaveBeenCalledTimes(2);
      } finally { vi.useRealTimers(); }
    });
    it("accept at 14 s with persistence pending past 15 s: the timer cannot submit a competing unknown; result is accepted with the message id, one observation, one send", async () => {
      vi.useFakeTimers();
      try {
        const s = await setup(); let release!: () => void;
        s.send.mockImplementationOnce(() => new Promise((resolve) => { setTimeout(() => resolve({ data: { id: FAKE_MESSAGE_ID }, error: null }), 14_000); }));
        s.observe.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
        const h = s.adapter.freeze(projection(), context)!; const g = (await s.adapter.authorize(h))!;
        let done: unknown; void s.adapter.dispatchAndSettle(h, g).then((r) => { done = r; });
        await vi.advanceTimersByTimeAsync(14_000); expect(s.observe).toHaveBeenCalledTimes(1); expect(done).toBeUndefined();
        await vi.advanceTimersByTimeAsync(2_000);
        expect(s.observe).toHaveBeenCalledTimes(1);
        release(); await vi.advanceTimersByTimeAsync(0);
        expect(done).toMatchObject({ kind: "observed", persistence: "recorded", observation: { kind: "accepted", messageId: FAKE_MESSAGE_ID } });
        expect(s.observe).toHaveBeenCalledTimes(1); expect(s.send).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(60_000); expect(s.observe).toHaveBeenCalledTimes(1); expect(s.send).toHaveBeenCalledTimes(1);
      } finally { vi.useRealTimers(); }
    });
    it("a REJECTED send at 14 s likewise clears the timer: one transport observation, no timeout observation", async () => {
      vi.useFakeTimers();
      try {
        const s = await setup(); let release!: () => void;
        s.send.mockImplementationOnce(() => new Promise((_, reject) => { setTimeout(() => reject(new Error("PRIVATE")), 14_000); }));
        s.observe.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
        const h = s.adapter.freeze(projection(), context)!; const g = (await s.adapter.authorize(h))!;
        let done: unknown; void s.adapter.dispatchAndSettle(h, g).then((r) => { done = r; });
        await vi.advanceTimersByTimeAsync(16_000); expect(s.observe).toHaveBeenCalledTimes(1);
        release(); await vi.advanceTimersByTimeAsync(0);
        expect(done).toMatchObject({ kind: "observed", persistence: "recorded" });
        expect((done as { observation: { reason?: string } }).observation.reason).not.toBe("timeout");
        expect(s.observe).toHaveBeenCalledTimes(1); expect(s.send).toHaveBeenCalledTimes(1);
      } finally { vi.useRealTimers(); }
    });
  });
});
describe("0247 matching RPC caller and actual renderer (offline)", () => {
  const authority = { appointment: "1", client: "2", studio: "3", intake: "4", service: "unassigned", practitioner: "5" };
  const intake = (purpose = "reminder_24h") => ({ kind: purpose, clientEmail: "client@harness.local", studioName: "Original studio", timezone: "America/Toronto", startsAt: "2026-10-23T12:00:00.000Z", intake: { id: "original-intake", status: "in_progress" }, replyTo: null, attachments: null });
  const reminder = (withIntake: boolean) => ({
    appointment: { id: "appointment", studio_id: "studio", client_id: "client", status: "confirmed", starts_at: "2026-10-23T12:00:00.000Z", ends_at: "2026-10-23T13:00:00.000Z", duration_minutes: 60, service_id: null, practitioner_id: "practitioner" },
    client: { id: "client", name: "Synthetic Client", email: "client@harness.local" },
    studio: { id: "studio", name: "Original studio", address: "Synthetic address", slug: "original-studio", timezone: "America/Toronto", owner_email: "owner@harness.local", postcare_contact_email: null, show_treatment_time_to_clients: true, send_24h_reminders: true, send_2h_reminders: true, send_intake_reminders: true, client_cancellation_enabled: true, client_reschedule_enabled: true },
    service: null, practitioner: { id: "practitioner", display_name: "Practitioner", email: null },
    treatmentTime: { totalMinutes: 10, sessionCount: 1 }, intake: withIntake ? { id: "original-intake", status: "in_progress" } : null, attachments: null,
  });
  async function setup(render: unknown, purpose: "reminder_24h" | "reminder_2h" = "reminder_24h", composition = "intake_only", visibilityRead?: VisibilityRead) {
    vi.resetModules();
    vi.stubEnv("HONE_E2E_FAKE_RESEND", "1"); vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://example.invalid");
    vi.stubEnv("APPOINTMENT_SIGNING_SECRET", "synthetic-appointment-secret-32-bytes"); vi.stubEnv("INTAKE_SIGNING_SECRET", "synthetic-intake-secret-32-bytes");
    const fetchGuard = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("EGRESS_FORBIDDEN"));
    const rpc = vi.fn(async (name: string, _args: Record<string, unknown>) => {
      void _args;
      if (name === "inspect_appointment_email_operation") return { data: { kind: "eligible", authority }, error: null };
      if (name === "prepare_appointment_email_operation") return { data: { kind: "prepared", authority, render, operationId: "operation", leaseToken: "original-lease", providerKey: "original-key", composition }, error: null };
      if (name === "authorize_appointment_email_operation") return { data: { kind: "authorized", firstPossibleAttemptAt: new Date().toISOString(), retryNotAfter: null, attemptNumber: 1 }, error: null };
      if (name === "observe_appointment_email_operation") return { data: { kind: "accepted_retained", projection: "current" }, error: null };
      throw new Error("UNEXPECTED_RPC");
    });
    const client = await import("@/lib/email/client");
    const fakeTransport = client.getResendTransport()!;
    const sdk = vi.spyOn(fakeTransport.emails, "send");
    vi.spyOn(client, "getResendTransport").mockReturnValue(fakeTransport);
    const { sendAppointmentReminderOperation } = await import("@/lib/email/send-appointment");
    const admin = operationAdmin(rpc, visibilityRead);
    return { rpc, sdk, fetchGuard, run: () => sendAppointmentReminderOperation(admin, "studio", "appointment", purpose) };
  }
  afterEach(() => { vi.restoreAllMocks(); });
  it.each(["reminder_24h", "reminder_2h"] as const)("binds %s original DTO to exact eight/ten argument commands", async (purpose) => {
    const s = await setup(intake(purpose), purpose); const result = await s.run();
    expect(result).toMatchObject({ kind: "observed", observation: { kind: "accepted" }, persistence: "recorded", projection: "current", intakeId: "original-intake" });
    const auth = s.rpc.mock.calls.find(([name]) => name === "authorize_appointment_email_operation")![1];
    const obs = s.rpc.mock.calls.find(([name]) => name === "observe_appointment_email_operation")![1];
    expect(Object.keys(auth)).toHaveLength(8); expect(Object.keys(obs)).toHaveLength(10);
    expect(obs.p_original_render).toBe(auth.p_expected_render); expect(Object.isFrozen(obs.p_original_render)).toBe(true);
    expect(obs.p_original_lease).toBe("original-lease"); expect(obs.p_request_digest).toBe(auth.p_request_digest);
    expect(createHash("sha256").update(obs.p_capability as string).digest("hex")).toBe(auth.p_capability_digest);
    expect(auth.p_authority).toEqual(authority); expect(JSON.stringify(auth.p_authority)).not.toMatch(/treatmentTime|totalMinutes/);
    expect(s.sdk).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: "client@harness.local" }), { idempotencyKey: "original-key" });
    expect(s.rpc.mock.calls.map(([name]) => name)).toEqual(["inspect_appointment_email_operation", "prepare_appointment_email_operation", "authorize_appointment_email_operation", "observe_appointment_email_operation"]);
    expect(s.fetchGuard).not.toHaveBeenCalled();
  });
  it.each([false, true])("renders enabled clinical line from the exact projection, intake CTA %s", async (withIntake) => {
    const dto = reminder(withIntake); const s = await setup(dto, "reminder_24h", withIntake ? "reminder_with_intake" : "reminder_only");
    const { parseEmailOperationRender } = await import("@/lib/email/operation-state");
    const { buildAppointmentEmailOperationPayload } = await import("@/lib/email/send-appointment");
    const closed = parseEmailOperationRender(dto)!; const payload = buildAppointmentEmailOperationPayload(closed, "reminder_24h", "appointment", "both", undefined, true)!;
    expect(payload.text).toContain("10m"); expect(payload.text).toContain("session 2"); expect(payload.text).toContain("Synthetic address");
    expect(payload.replyTo).toBe("owner@harness.local"); expect(payload.attachments).toBeUndefined();
    expect(payload.text.includes("/intake/")).toBe(withIntake);
    expect(await s.run()).toMatchObject({ observation: { kind: "accepted" } }); expect(s.fetchGuard).not.toHaveBeenCalled();
  });
  it.each([
    ["undefined address_visibility column", { code: "42703", message: "column studios.address_visibility does not exist" }, true],
    ["any other visibility read failure", { code: "57014", message: "statement timeout" }, false],
  ])("the sent email follows the visibility read: %s", async (_n, error, shown) => {
    const s = await setup(reminder(false), "reminder_24h", "reminder_only", { data: null, error } as never);
    expect(await s.run()).toMatchObject({ observation: { kind: "accepted" } });
    const sent = s.sdk.mock.calls[0][0] as { text: string };
    expect(sent.text.includes("Synthetic address")).toBe(shown);
  });
  it("standalone intake has no contact Reply-To, attachments, practitioner or clinical line", async () => {
    const s = await setup(intake()); const { parseEmailOperationRender } = await import("@/lib/email/operation-state");
    const { buildAppointmentEmailOperationPayload } = await import("@/lib/email/send-appointment");
    const payload = buildAppointmentEmailOperationPayload(parseEmailOperationRender(intake())!, "reminder_24h", "appointment", "both", undefined, true)!;
    expect(payload.replyTo).toBeUndefined(); expect(payload.attachments).toBeUndefined(); expect(payload.text).not.toContain("Treatment time");
    expect(await s.run()).toMatchObject({ kind: "observed" }); expect(s.fetchGuard).not.toHaveBeenCalled();
  });
  it("an unreadable/lost grant has no observation, SDK effect or legacy RPC fallback", async () => {
    const s = await setup(intake()); s.rpc.mockImplementation(async (name) => {
      if (name === "inspect_appointment_email_operation") return { data: { kind: "eligible", authority }, error: null };
      if (name === "prepare_appointment_email_operation") return { data: { kind: "prepared", authority, render: intake(), operationId: "operation", leaseToken: "lease", providerKey: "key", composition: "intake_only" }, error: null };
      throw new Error("PRIVATE grant response lost");
    });
    expect(await s.run()).toEqual({ kind: "unavailable" }); expect(s.rpc.mock.calls).toHaveLength(3); expect(s.sdk).not.toHaveBeenCalled(); expect(s.fetchGuard).not.toHaveBeenCalled();
  });
  const failing = (s: Awaited<ReturnType<typeof setup>>, target: string, answer: unknown) => {
    const impl = s.rpc.getMockImplementation()!;
    s.rpc.mockImplementation(async (name, args) => (name === target ? (typeof answer === "function" ? (answer as () => never)() : answer) : impl(name, args)) as never);
  };
  const STAGES = ["inspect_appointment_email_operation", "prepare_appointment_email_operation", "authorize_appointment_email_operation"] as const;
  it.each(STAGES)("%s: an RPC error is unavailable, with no send", async (stage) => {
    const s = await setup(intake()); failing(s, stage, { data: null, error: { code: "57014", message: "statement timeout" } });
    expect(await s.run()).toEqual({ kind: "unavailable" }); expect(s.sdk).not.toHaveBeenCalled();
  });
  it.each(STAGES)("%s: a thrown RPC is unavailable, with no send", async (stage) => {
    const s = await setup(intake()); failing(s, stage, () => { throw new Error("PRIVATE network down"); });
    expect(await s.run()).toEqual({ kind: "unavailable" }); expect(s.sdk).not.toHaveBeenCalled();
  });
  it.each(STAGES)("%s: an unreadable (null/kindless) response is unavailable, with no send", async (stage) => {
    for (const data of [null, {}, { kind: 7 }]) {
      const s = await setup(intake()); failing(s, stage, { data, error: null });
      expect(await s.run()).toEqual({ kind: "unavailable" }); expect(s.sdk).not.toHaveBeenCalled();
    }
  });
  it.each([
    ["inspect_appointment_email_operation", { kind: "ineligible" }],
    ["prepare_appointment_email_operation", { kind: "held" }],
    ["authorize_appointment_email_operation", { kind: "refused" }],
  ])("%s: an authoritative refusal stays held (a normal skip), with no send", async (stage, data) => {
    const s = await setup(intake()); failing(s, stage, { data, error: null });
    expect(await s.run()).toEqual({ kind: "held" }); expect(s.sdk).not.toHaveBeenCalled();
  });
  it("observation failure keeps actual accepted SDK evidence unconfirmed without another grant", async () => {
    const s = await setup(intake()); const impl = s.rpc.getMockImplementation()!;
    s.rpc.mockImplementation((name, args) => name === "observe_appointment_email_operation" ? Promise.reject(new Error("PRIVATE unavailable")) : impl(name, args));
    expect(await s.run()).toMatchObject({ observation: { kind: "accepted" }, persistence: "unconfirmed" });
    expect(s.rpc.mock.calls.filter(([name]) => name === "authorize_appointment_email_operation")).toHaveLength(1); expect(s.sdk).toHaveBeenCalledTimes(1); expect(s.fetchGuard).not.toHaveBeenCalled();
  });
  it("does not replace original clinical projection with post-authorization caller mutations", async () => {
    const dto = reminder(false); const s = await setup(dto, "reminder_24h", "reminder_only"); const impl = s.rpc.getMockImplementation()!;
    s.rpc.mockImplementation(async (name, args) => { const result = await impl(name, args); if (name === "authorize_appointment_email_operation") dto.treatmentTime.totalMinutes = 20; return result; });
    expect(await s.run()).toMatchObject({ observation: { kind: "accepted" } });
    const obs = s.rpc.mock.calls.find(([name]) => name === "observe_appointment_email_operation")![1];
    expect((obs.p_original_render as ReturnType<typeof reminder>).treatmentTime.totalMinutes).toBe(10); expect(s.fetchGuard).not.toHaveBeenCalled();
  });
  it("holds account/config changes across prepare before minting a grant", async () => {
    const s = await setup(intake()); const impl = s.rpc.getMockImplementation()!;
    s.rpc.mockImplementation(async (name, args) => { const result = await impl(name, args); if (name === "prepare_appointment_email_operation") vi.stubEnv("INTAKE_SIGNING_SECRET", "changed-synthetic-secret-32-bytes"); return result; });
    expect(await s.run()).toEqual({ kind: "held" }); expect(s.rpc.mock.calls).toHaveLength(2); expect(s.sdk).not.toHaveBeenCalled(); expect(s.fetchGuard).not.toHaveBeenCalled();
  });
});
describe("0247 actual transport account capture", () => {
  async function importOrder(changeKey: boolean) {
    vi.resetModules();
    vi.stubEnv("HONE_E2E_FAKE_RESEND", ""); vi.stubEnv("RESEND_API_KEY", "synthetic-capture-K1");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://example.invalid"); vi.stubEnv("INTAKE_SIGNING_SECRET", "synthetic-intake-signing-secret-32bytes");
    const client = await import("@/lib/email/client");
    expect(client.resend?.key).toBe("synthetic-capture-K1");
    const sdk = vi.spyOn(client.resend!.emails, "send").mockResolvedValue({ data: { id: "synthetic-accepted" }, error: null, headers: null });
    const egress = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("EGRESS_FORBIDDEN"));
    if (changeKey) vi.stubEnv("RESEND_API_KEY", "synthetic-capture-K2");
    const { sendAppointmentReminderOperation } = await import("@/lib/email/send-appointment");
    const authority = { appointment: "1", client: "2", studio: "3", intake: "4", service: "unassigned", practitioner: "unassigned" };
    const render = { kind: "reminder_24h", clientEmail: "client@harness.local", studioName: "Synthetic", timezone: "UTC", startsAt: "2026-10-23T12:00:00Z", intake: { id: "synthetic-intake", status: "in_progress" }, replyTo: null, attachments: null };
    const rpc = vi.fn(async (name: string, _args: Record<string, unknown>) => {
      void _args;
      if (name === "inspect_appointment_email_operation") return { data: { kind: "eligible", authority }, error: null };
      if (name === "prepare_appointment_email_operation") return { data: { kind: "prepared", authority, render, operationId: "operation", leaseToken: "lease", providerKey: "key", composition: "intake_only" }, error: null };
      if (name === "authorize_appointment_email_operation") return { data: { kind: "authorized", firstPossibleAttemptAt: new Date().toISOString(), retryNotAfter: null, attemptNumber: 1 }, error: null };
      if (name === "observe_appointment_email_operation") return { data: { kind: "accepted_retained", projection: "current" }, error: null };
      throw new Error("UNEXPECTED_RPC");
    });
    const admin = operationAdmin(rpc);
    return { rpc, sdk, egress, run: () => sendAppointmentReminderOperation(admin, "studio", "appointment", "reminder_24h") };
  }
  afterEach(() => { vi.restoreAllMocks(); });
  it("holds K1 client / K2 later caller import BEFORE any RPC, grant or SDK send", async () => {
    const s = await importOrder(true); expect(await s.run()).toEqual({ kind: "held" });
    expect(s.rpc).not.toHaveBeenCalled(); expect(s.sdk).not.toHaveBeenCalled(); expect(s.egress).not.toHaveBeenCalled();
  });
  it("matched K1 uses the exact existing SDK capture account, with one mocked send", async () => {
    const s = await importOrder(false); expect(await s.run()).toMatchObject({ observation: { kind: "accepted" } });
    const account = `resend:${createHash("sha256").update(JSON.stringify("synthetic-capture-K1")).digest("hex")}`;
    const prepare = s.rpc.mock.calls.find(([name]) => name === "prepare_appointment_email_operation")![1];
    expect(prepare.p_provider_account).toBe(account); expect(s.sdk).toHaveBeenCalledTimes(1); expect(s.egress).not.toHaveBeenCalled();
  });
});
