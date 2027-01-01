import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientNotice } from "@/lib/email/client-notice";
import { sendBookingConfirmationToClient, sendEmailSafely } from "@/lib/email/send-appointment";
import type { Appointment, Studio } from "@/lib/types/database";
import { sendWaitlistEmailIdempotent } from "@/lib/email/new-client-waitlist-send";
import { classifyDelivery } from "@/lib/waitlist/delivery/policy";
import { clientEmailProblem } from "@/lib/email/client-email-problem";
import { notifyAppointmentMoved } from "@/lib/email/notify-appointment-moved";
import { SMS_HASH_TEST_KEY_1 } from "@/tests/stubs/sms-hash-test-env";
import { confirmationRecoveryProof } from "@/lib/sms/confirmation-recovery";
import type { SmsSendResult } from "@/lib/sms/send-appointment";

const provider = vi.hoisted(() => ({ send: vi.fn(), enabled: true }));
vi.mock("@/lib/email/client", () => ({
  FROM_ADDRESS: "studio@harness.local",
  resend: null,
  getResendTransport: () => provider.enabled ? { emails: { send: provider.send } } : null,
}));
const alerts = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: alerts }));
vi.mock("@/lib/booking/client-self-service-policy-store", () => ({ loadClientSelfServicePolicy: async () => ({ ok: false }) }));
vi.mock("@/lib/booking/tokens", () => ({ generateCancellationToken: () => "synthetic" }));
const slot = "a0000000-0000-0000-0000-000000000001";
const receipt = "b0000000-0000-0000-0000-000000000002";
const phone = "+12065550167";
const scope = {
  studioId: "a0000000-0000-0000-0000-000000000003",
  subjectId: "a0000000-0000-0000-0000-000000000004",
  clientId: "a0000000-0000-0000-0000-000000000005",
  startsAt: "2030-01-02T18:00:00Z", purpose: "appointment_confirmation" as const,
};
const payload = { to: "fictional@harness.local", subject: "Fictional", text: "Fictional token", html: "<b>Fictional</b>" };
const rpc = vi.fn();
const admin = { rpc } as unknown as SupabaseClient;
const primary = { data: { id: slot, recovery: false }, error: null };
const fallback = { data: { id: slot, recovery: true }, error: null };
const closed = { data: null, error: null };
const outage = { data: null, error: { code: "08006" } };
const noRoute = { ok: false, skipped: true, reason: "outside_sender_scope" } as const;
const routeProof = () => confirmationRecoveryProof(noRoute, phone);
const accepted = { data: { id: receipt }, error: null };

beforeEach(() => {
  vi.stubEnv("SMS_PHONE_HASH_KEYS", JSON.stringify({ k1: SMS_HASH_TEST_KEY_1 }));
  vi.stubEnv("SMS_PHONE_HASH_ACTIVE_KEY", "k1");
  provider.enabled = true;
  alerts.mockReset();
  provider.send.mockReset().mockResolvedValue(accepted);
  rpc.mockReset().mockResolvedValue({ data: "settled", error: null });
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe("one transactional email slot", () => {
  it.each(["appointment_confirmation", "appointment_reschedule", "appointment_cancellation"] as const)(
    "binds the current appointment, person, studio, recipient and purpose for %s", async purpose => {
      vi.stubEnv("SMS_PHONE_HASH_KEYS", "");
      rpc.mockResolvedValueOnce(primary);
      const n = clientNotice(admin, { ...scope, purpose });
      const send = () => sendEmailSafely({ ...payload, clientNotice: n });
      const [first, second] = await Promise.all([send(), send()]);
      expect(first.ok).toBe(true);
      expect(second.ok).toBe(false);
      expect(rpc.mock.calls[0]).toEqual(["claim_client_notice_email", {
        p_studio_id: scope.studioId, p_subject_id: scope.subjectId, p_client_id: scope.clientId,
        p_recipient: payload.to, p_starts_at: scope.startsAt, p_purpose: purpose,
        p_recovery: null, p_phone: null, p_phone_hashes: null, p_key_ids: null,
      }]);
      expect(provider.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(payload), {
        idempotencyKey: "hone-client-notice-v1/" + slot,
      });
      expect(rpc).toHaveBeenLastCalledWith("settle_email_message", {
        p_message_id: slot, p_provider_email_id: receipt, p_outcome: "accepted",
        p_provider_error: null, p_skip_reason: null,
      });
      const readProof = vi.fn(routeProof);
      expect(await n.recover(readProof)).toBe(false);
      expect(readProof).not.toHaveBeenCalled();
      expect(rpc).toHaveBeenCalledTimes(2);
    });

  it.each(["outside_sender_scope", "destination_blocked", "terminal"])(
    "can recover an unclaimed approved notice once after %s", async reason => {
      rpc.mockResolvedValueOnce(outage).mockResolvedValueOnce(fallback);
      const n = clientNotice(admin, scope);
      const message = { ...payload, clientNotice: n, icsContent: "Fictional calendar" };
      expect((await sendEmailSafely(message)).ok).toBe(false);
      message.to = "changed@harness.local";
      expect(provider.send).not.toHaveBeenCalled();
      const sms: SmsSendResult = reason === "terminal" ? { ok: false, error: "refused", retryable: false }
        : { ...noRoute, reason };
      const readProof = vi.fn(() => confirmationRecoveryProof(sms, phone));
      expect(await Promise.all([n.recover(readProof), n.recover(readProof)])).toEqual([true, false]);
      expect(readProof).toHaveBeenCalledTimes(1);
      expect(rpc.mock.calls[1]).toEqual(["claim_client_notice_email", expect.objectContaining({
        p_studio_id: scope.studioId, p_client_id: scope.clientId, p_subject_id: scope.subjectId,
        p_recipient: payload.to, p_phone: phone, p_recovery: reason, p_key_ids: ["k1"],
        p_phone_hashes: [expect.objectContaining({ key_id: "k1" })],
      })]);
      expect(provider.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        ...payload, attachments: [{ filename: "appointment.ics", content: Buffer.from("Fictional calendar") }],
      }), { idempotencyKey: "hone-client-notice-v1/" + slot });
      expect(rpc).toHaveBeenLastCalledWith("record_email_result", {
        p_appointment_id: scope.subjectId, p_email_type: "confirmation", p_success: true,
      });
      expect(JSON.stringify(rpc.mock.calls)).not.toContain(payload.text);
      expect(JSON.stringify(rpc.mock.calls)).not.toContain(SMS_HASH_TEST_KEY_1);
    });

  it.each(["ordinary", "refused", "accepted", "ambiguous"] as const)(
    "keeps the original booking email and calendar authority local to the request after %s", async outcome => {
      const notice = clientNotice(admin, scope);
      const cancel = "https://studio.example.invalid/cancel/fictional";
      rpc.mockResolvedValueOnce(outcome === "ordinary" ? primary : outage);
      const original = await sendBookingConfirmationToClient({
        clientNotice: notice,
        appointment: {
          id: scope.subjectId, client_id: scope.clientId, studio_id: scope.studioId, status: "confirmed",
          starts_at: scope.startsAt, ends_at: "2030-01-02T19:00:00Z", duration_minutes: 60,
        } as Appointment,
        studio: {
          id: scope.studioId, name: "Fictional studio", owner_email: "owner@harness.local",
          slug: "fictional", timezone: "UTC", address: null, send_confirmation_emails: true,
        } as Studio,
        clientEmail: payload.to, clientName: "Fictional client", practitionerDisplayName: null, service: null,
        cancellationUrl: cancel, rescheduleUrl: null, intakeUrl: null, treatmentTimeLine: null,
        appBaseUrl: "https://studio.example.invalid",
      });
      expect(original.ok).toBe(outcome === "ordinary");
      const sms: SmsSendResult = outcome === "refused" ? { ok: false, error: "refused", retryable: false }
        : outcome === "ambiguous" ? { ok: false, error: "timeout", retryable: true }
        : { ok: true, messageSid: "SM" + "1".repeat(32) };
      rpc.mockResolvedValueOnce(fallback);
      expect(await notice.recover(() => confirmationRecoveryProof(sms, phone))).toBe(outcome === "refused");
      const lateFailure = vi.fn(() => confirmationRecoveryProof({ ok: false, error: "failed", retryable: false }, phone));
      expect(await notice.recover(lateFailure)).toBe(false);
      expect(await clientNotice(admin, scope).recover(lateFailure)).toBe(false);
      expect(lateFailure).not.toHaveBeenCalled();
      expect(rpc.mock.calls.filter(([name]) => name === "claim_client_notice_email")).toHaveLength(outcome === "refused" ? 2 : 1);
      if (outcome === "accepted" || outcome === "ambiguous") {
        expect(provider.send).not.toHaveBeenCalled();
      } else {
        expect(provider.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          to: payload.to, html: expect.stringContaining(cancel), text: expect.stringContaining(cancel),
        }), { idempotencyKey: "hone-client-notice-v1/" + slot });
        const calendar = provider.send.mock.calls[0]![0].attachments[0].content.toString("utf8");
        expect(calendar).toContain("UID:" + scope.subjectId + "@hone.care");
        expect(calendar).toContain("mailto:" + payload.to);
        expect(calendar).toContain("DTSTART:20300102T180000Z");
      }
      expect(JSON.stringify(rpc.mock.calls)).not.toContain(cancel);
    });

  it("discards the pending notice on a failed or incomplete proof read", async () => {
    for (const proof of [
      () => { throw new Error("unavailable"); },
      () => ({ ...routeProof()!, keyIds: [] }),
    ]) {
      rpc.mockResolvedValueOnce(outage);
      const n = clientNotice(admin, scope);
      expect((await sendEmailSafely({ ...payload, clientNotice: n })).ok).toBe(false);
      expect(await n.recover(proof)).toBe(false);
      expect(await n.recover(routeProof)).toBe(false);
    }
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(provider.send).not.toHaveBeenCalled();
  });

  it("does not recover a lost successful claim, a denial, a poor reply or a timed-out decision", async () => {
    vi.useFakeTimers();
    for (const response of [closed, fallback, { data: { id: "bad", recovery: false }, error: null }]) {
      rpc.mockResolvedValueOnce(response);
      const n = clientNotice(admin, scope);
      expect((await sendEmailSafely({ ...payload, clientNotice: n })).ok).toBe(false);
      expect(await n.recover(routeProof)).toBe(false);
    }
    const n = clientNotice(admin, scope);
    rpc.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(primary), 3_000)))
      .mockResolvedValueOnce(closed);
    const pending = sendEmailSafely({ ...payload, clientNotice: n });
    await vi.advanceTimersByTimeAsync(2_501);
    expect((await pending).ok).toBe(false);
    expect(await n.recover(routeProof)).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(provider.send).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(5);
  });

  it("never creates mail from an SMS result or an unverified, deferred, accepted or unknown send", async () => {
    const n = clientNotice(admin, scope);
    expect(await n.recover(routeProof)).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
    const results: Array<SmsSendResult | undefined> = [
      { ok: true, messageSid: "fictional" }, { ok: false, error: "timeout", retryable: true }, undefined,
      ...["quiet_hours_deferred", "phone_opted_out", "permission_read_failed", "not_claimed",
        "claim_unavailable", "suppression_check_failed", "no_approved_sender"].map(reason => ({ ...noRoute, reason })),
    ];
    for (const sms of results) {
      const current = clientNotice(admin, scope);
      rpc.mockResolvedValueOnce(outage);
      await sendEmailSafely({ ...payload, clientNotice: current });
      expect(await current.recover(() => confirmationRecoveryProof(sms, phone))).toBe(false);
    }
    expect(rpc).toHaveBeenCalledTimes(results.length);
    expect(provider.send).not.toHaveBeenCalled();
  });

  it("refuses recovery without complete keys, a current phone or the exact recovered claim", async () => {
    for (const kind of ["wrong-slot", "no-phone", "missing-key", "move", "cancel"]) {
      const n = clientNotice(admin, { ...scope, purpose: kind === "move" ? "appointment_reschedule"
        : kind === "cancel" ? "appointment_cancellation" : scope.purpose });
      rpc.mockResolvedValueOnce(outage);
      if (kind === "wrong-slot") rpc.mockResolvedValueOnce(primary);
      if (kind === "missing-key") vi.stubEnv("SMS_PHONE_HASH_KEYS", "");
      await sendEmailSafely({ ...payload, clientNotice: n });
      expect(await n.recover(() => confirmationRecoveryProof(noRoute, kind === "no-phone" ? null : phone))).toBe(false);
    }
    expect(rpc).toHaveBeenCalledTimes(6);
    expect(provider.send).not.toHaveBeenCalled();
  });

  it.each([
    [422, "validation_error", "refused"], [429, "rate_limit_exceeded", "refused"],
    [503, "rate_limit_exceeded", "unknown"], [400, "unknown", "unknown"],
    [401, "restricted_api_key", "refused"], [403, "invalid_api_key", "refused"], [400, "validation_error", "refused"],
    [429, "daily_quota_exceeded", "refused"], [451, "security_error", "refused"],
    [408, "validation_error", "unknown"], [403, "application_error", "unknown"], [500, "validation_error", "unknown"],
    [409, "concurrent_idempotent_requests", "unknown"],
    [409, "invalid_idempotent_request", "unknown"],
  ] as const)("keeps %i %s provider evidence closed and does not retry", async (statusCode, name, status) => {
    rpc.mockResolvedValueOnce(primary);
    const n = clientNotice(admin, scope);
    provider.send.mockResolvedValueOnce({ data: null, error: { statusCode, name, message: "private" } });
    expect(clientEmailProblem(await sendEmailSafely({ ...payload, clientNotice: n }))).toBe(status === "refused" ? "not_sent" : "unconfirmed");
    expect(rpc).toHaveBeenLastCalledWith("settle_email_message", expect.objectContaining({
      p_outcome: status, p_provider_email_id: null, p_provider_error: null,
    }));
    expect(await n.recover(routeProof)).toBe(false);
    expect(provider.send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(rpc.mock.calls)).not.toContain("private");
  });

  it("never treats a lost receipt as permission to reach the provider again", async () => {
    rpc.mockResolvedValueOnce(primary).mockRejectedValueOnce(new Error("offline"));
    provider.send.mockRejectedValueOnce(new Error("timeout"));
    const n = clientNotice(admin, scope);
    expect((await sendEmailSafely({ ...payload, clientNotice: n })).ok).toBe(false);
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({ p_outcome: "unknown" });
    expect(await n.recover(routeProof)).toBe(false);
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  it("does not claim success or repeat an email when the provider omits the receipt", async () => {
    rpc.mockResolvedValueOnce(primary);
    provider.send.mockResolvedValueOnce({ data: null, error: null });
    const n = clientNotice(admin, scope);
    expect(await sendEmailSafely({ ...payload, clientNotice: n })).toEqual({
      ok: false, error: "unknown", retryable: false,
    });
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({ p_provider_email_id: null, p_outcome: "unknown" });
    expect(await n.recover(routeProof)).toBe(false);
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  it("does not invent a receipt for a simulation and records an unavailable transport as skipped", async () => {
    for (const enabled of [true, false]) {
      provider.enabled = enabled;
      provider.send.mockResolvedValueOnce({ data: { id: "synthetic" }, error: null });
      rpc.mockResolvedValueOnce(primary);
      await sendEmailSafely({ ...payload, clientNotice: clientNotice(admin, scope) });
      expect(rpc).toHaveBeenLastCalledWith("settle_email_message", expect.objectContaining({
        p_outcome: enabled ? "unknown" : "skipped", p_provider_email_id: null,
      }));
    }
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  it.each(["waitlist_invitation", "waitlist_join_acknowledgement"] as const)(
    "preserves one event key on both existing attempts and blocks a second %s", async purpose => {
      rpc.mockResolvedValueOnce(primary).mockResolvedValueOnce({ data: "settled", error: null }).mockResolvedValueOnce(closed);
      provider.send.mockRejectedValueOnce(new Error("timeout"));
      const send = () => sendWaitlistEmailIdempotent({
        ...payload, studioId: scope.studioId, eventScope: scope.subjectId, namespace: "client",
        notice: { admin, purpose }, payloadCarriesSecret: purpose === "waitlist_invitation",
      });
      expect(await send()).toEqual({ status: "accepted", messageId: receipt });
      expect(rpc.mock.calls[0]?.[1]).toMatchObject({
        p_purpose: purpose, p_client_id: null, p_recipient: payload.to, p_subject_id: scope.subjectId,
      });
      expect(classifyDelivery(await send(), "invitation")).toMatchObject({
        delivered: "unknown", providerAttempted: false, sameEventRetryAllowed: false,
      });
      expect(provider.send).toHaveBeenCalledTimes(2);
      expect(provider.send.mock.calls[0]).toEqual(provider.send.mock.calls[1]);
      expect(provider.send.mock.calls[0]?.[1].idempotencyKey).toContain(scope.subjectId);
    });

  it.each([
    [422, "validation_error", "refused"], [429, "rate_limit_exceeded", "refused"],
    [503, "rate_limit_exceeded", "unknown"], [409, "invalid_idempotent_request", "unknown"],
    [401, "restricted_api_key", "refused"], [403, "invalid_api_key", "refused"], [400, "validation_error", "refused"],
    [429, "daily_quota_exceeded", "refused"], [451, "security_error", "refused"],
    [408, "validation_error", "unknown"], [403, "application_error", "unknown"], [500, "validation_error", "unknown"],
  ] as const)("preserves protected waitlist %i %s evidence without a second attempt", async (statusCode, name, status) => {
    rpc.mockResolvedValueOnce(primary);
    provider.send.mockResolvedValueOnce({ data: null, error: { statusCode, name } });
    const result = await sendWaitlistEmailIdempotent({
      ...payload, studioId: scope.studioId, eventScope: scope.subjectId, namespace: "client",
      notice: { admin, purpose: "waitlist_invitation" }, payloadCarriesSecret: true,
    });
    expect(classifyDelivery(result, "invitation")).toMatchObject({
      delivered: status === "refused" ? "no" : "unknown", providerAttempted: true, sameEventRetryAllowed: false,
    });
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({ p_outcome: status, p_provider_email_id: null });
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  it("reads the local fake's refusal as the provider's own, so browser tests take the real path", async () => {
    const { createFakeResendTransport } = await import("@/lib/email/e2e-fake-resend");
    const fake = createFakeResendTransport();
    rpc.mockResolvedValueOnce(primary);
    const result = await sendWaitlistEmailIdempotent({
      ...payload, to: "reject+fictional@harness.local", studioId: scope.studioId, eventScope: scope.subjectId, namespace: "client",
      notice: { admin, purpose: "waitlist_invitation" }, payloadCarriesSecret: true, transport: fake as never,
    });
    expect(result).toEqual({ status: "rejected", code: "validation_error" });
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({ p_outcome: "refused" });
  });

  it("leaves unscoped studio mail alone and never puts a client claim on the studio recipient", async () => {
    const shared = { ...payload, studioId: scope.studioId, namespace: "studio" as const, eventScope: scope.subjectId };
    expect((await sendWaitlistEmailIdempotent(shared)).status).toBe("accepted");
    expect((await sendWaitlistEmailIdempotent({
      ...shared, notice: { admin, purpose: "waitlist_invitation" },
    })).status).toBe("rejected");
    expect(rpc).not.toHaveBeenCalled();
    expect(provider.send).toHaveBeenCalledTimes(1);
  });
});

describe("a withheld client email says why", () => {
  const send = (notice: ReturnType<typeof clientNotice>) => sendEmailSafely({ ...payload, clientNotice: notice });

  it.each(["appointment_confirmation", "appointment_reschedule", "appointment_cancellation"] as const)(
    "tells an unavailable slot from a closed one for %s", async purpose => {
      rpc.mockResolvedValueOnce(outage);
      expect(clientEmailProblem(await send(clientNotice(admin, { ...scope, purpose })))).toBe("not_sent");
      rpc.mockResolvedValueOnce(closed);
      expect(clientEmailProblem(await send(clientNotice(admin, { ...scope, purpose })))).toBe("closed");
      rpc.mockResolvedValueOnce(primary);
      const once = clientNotice(admin, { ...scope, purpose });
      expect(clientEmailProblem(await send(once))).toBeNull();
      expect(clientEmailProblem(await send(once))).toBe("closed");
      rpc.mockResolvedValueOnce(primary);
      provider.send.mockRejectedValueOnce(new Error("timeout"));
      expect(clientEmailProblem(await send(clientNotice(admin, { ...scope, purpose })))).toBe("unconfirmed");
      expect(provider.send).toHaveBeenCalledTimes(2);
    });

  it.each(["waitlist_invitation", "waitlist_join_acknowledgement"] as const)(
    "reports a %s that never reached the provider as not delivered and alerts without client data", async purpose => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      rpc.mockResolvedValueOnce(outage);
      const result = await sendWaitlistEmailIdempotent({
        ...payload, studioId: scope.studioId, eventScope: scope.subjectId, namespace: "client",
        notice: { admin, purpose }, payloadCarriesSecret: purpose === "waitlist_invitation",
      });
      expect(classifyDelivery(result, "invitation")).toMatchObject({
        delivered: "no", providerAttempted: false, sameEventRetryAllowed: false,
      });
      expect(provider.send).not.toHaveBeenCalled();
      expect(alerts).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        event: "waitlist_client_email_not_sent", studioId: scope.studioId, safeDetails: { purpose, reason: "notice_unavailable" },
      }));
      expect(JSON.stringify(alerts.mock.calls)).not.toContain(payload.to);
      log.mockRestore();
    });

  it.each([["unavailable", "degraded"], ["closed", "closed"]] as const)(
    "reports a move whose notice is %s as %s", async (kind, status) => {
      rpc.mockResolvedValueOnce(kind === "closed" ? closed : outage);
      const row = { id: scope.subjectId, client_id: scope.clientId, starts_at: scope.startsAt, client: { name: "Fictional", email: payload.to },
        service: null, studio: null, practitioner: null };
      const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: row, error: null }) };
      const db = { rpc, from: () => chain } as unknown as SupabaseClient;
      expect(await notifyAppointmentMoved(db, { appointmentId: scope.subjectId, studioId: scope.studioId, appOrigin: "https://studio.example.invalid" })).toBe(status);
      expect(provider.send).not.toHaveBeenCalled();
      expect(alerts.mock.calls.map(([a]) => a.safeDetails.reason)).toEqual(kind === "closed" ? [] : ["notice_unavailable"]);
      expect(JSON.stringify(alerts.mock.calls)).not.toContain(payload.to);
    });

  it.each([null, ""])("reports a move for a client whose address is %j as no_address and sends nothing", async email => {
    const row = { id: scope.subjectId, client_id: scope.clientId, starts_at: scope.startsAt, client: { name: "Fictional", email }, service: null, studio: null, practitioner: null };
    const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: row, error: null }) };
    expect(await notifyAppointmentMoved({ rpc, from: () => chain } as unknown as SupabaseClient, {
      appointmentId: scope.subjectId, studioId: scope.studioId, appOrigin: "https://studio.example.invalid",
    })).toBe("no_address");
    expect(rpc).not.toHaveBeenCalled();
    expect(provider.send).not.toHaveBeenCalled();
    expect(alerts).not.toHaveBeenCalled();
  });

  it.each([
    ["went out", () => provider.send.mockResolvedValueOnce(accepted), null],
    ["timed out", () => provider.send.mockRejectedValueOnce(new Error("timeout")), "unconfirmed"],
    ["was refused", () => provider.send.mockResolvedValueOnce({ data: null, error: { statusCode: 422, name: "validation_error", message: "private" } }), "not_sent"],
  ] as const)("says whether a fallback confirmation %s", async (_what, answer, problem) => {
    rpc.mockResolvedValueOnce(outage).mockResolvedValueOnce(fallback);
    answer();
    const n = clientNotice(admin, scope);
    expect(clientEmailProblem(await send(n))).toBe("not_sent");
    const report = vi.fn();
    expect(await n.recover(routeProof, report)).toBe(problem === null);
    expect(report).toHaveBeenCalledTimes(1);
    expect(clientEmailProblem(report.mock.calls[0]![0])).toBe(problem);
  });

  it("reports nothing when the fallback never reached the provider", async () => {
    rpc.mockResolvedValueOnce(outage).mockResolvedValueOnce(closed);
    const n = clientNotice(admin, scope);
    await send(n);
    const report = vi.fn();
    expect(await n.recover(routeProof, report)).toBe(false);
    expect(report).not.toHaveBeenCalled();
  });

  it("alerts when a moved appointment cannot be read back for its email", async () => {
    const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: null, error: { code: "08006" } }) };
    expect(await notifyAppointmentMoved({ rpc, from: () => chain } as unknown as SupabaseClient, {
      appointmentId: scope.subjectId, studioId: scope.studioId, appOrigin: "https://studio.example.invalid",
    })).toBe("degraded");
    expect(alerts).toHaveBeenCalledTimes(1);
  });
});
