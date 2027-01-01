import { afterEach, describe, expect, it, vi } from "vitest";
import type { EmailOperationBinding } from "@/lib/email/operation-dispatch";
import type { EmailOperationObservation, EmailOperationRender } from "@/lib/email/operation-state";
import { sendEmailSafely } from "@/lib/email/send-appointment";
import { runWithEmailPacer } from "@/lib/email/send-gate";

afterEach(() => { vi.unstubAllEnvs(); });

function recordingPacer(order: string[]) {
  return { wait: vi.fn(async () => { order.push("slot"); }) };
}

describe("the reminder run's email pacer reaches both send paths", () => {
  it("a direct send waits for a slot inside a paced run, and not outside one", async () => {
    vi.stubEnv("HONE_E2E_FAKE_RESEND", "1");
    const order: string[] = [];
    const pacer = recordingPacer(order);
    const sent = await runWithEmailPacer(pacer, () => sendEmailSafely({ to: "client@harness.local", subject: "s", html: "<p>h</p>", text: "t" }));
    expect(sent.ok).toBe(true);
    expect(pacer.wait).toHaveBeenCalledTimes(1);
    await sendEmailSafely({ to: "client@harness.local", subject: "s", html: "<p>h</p>", text: "t" });
    expect(pacer.wait).toHaveBeenCalledTimes(1);
  });

  it("an operation send waits for its slot before the provider call", async () => {
    const { createProjectedEmailOperationDispatchAdapter } = await import("@/lib/email/operation-dispatch");
    const order: string[] = [];
    const authorize = vi.fn(async (_b: EmailOperationBinding, _p: EmailOperationRender) => { void [_b, _p]; return { kind: "authorized" as const, firstPossibleAttemptAt: new Date().toISOString(), retryNotAfter: null }; });
    const observe = vi.fn(async (_b: EmailOperationBinding, _c: string, _o: EmailOperationObservation, _p: EmailOperationRender) => { void [_b, _c, _o, _p]; });
    const send = vi.fn(async () => { order.push("send"); return { data: { id: "synthetic-id" }, error: null }; });
    const render = vi.fn((dto: EmailOperationRender) => ("kind" in dto ? { from: "Hone <hello@hone.care>", to: dto.clientEmail, subject: "Reminder", html: "<p>Studio</p>", text: "Studio" } : null));
    const adapter = createProjectedEmailOperationDispatchAdapter({ authorize, observe, send, render, currentRuntimeBinding: () => "runtime" });
    const projection = { kind: "reminder_24h", clientEmail: "client@harness.local", studioName: "Studio", timezone: "America/Toronto", startsAt: "2026-10-23T12:00:00.000Z", intake: { id: "intake", status: "in_progress" }, replyTo: null, attachments: null };
    const context = { operationId: "operation", studioId: "studio", appointmentId: "appointment", purpose: "reminder_24h" as const, authority: { appointment: "1", client: "2", studio: "3", intake: "4", service: "unassigned", practitioner: "unassigned" }, providerAccount: "fake-account", providerKey: "key" };
    const handle = adapter.freeze(projection as never, context as never)!;
    expect(handle).not.toBeNull();
    const grant = (await adapter.authorize(handle))!;
    expect(grant).not.toBeNull();
    await runWithEmailPacer(recordingPacer(order), () => adapter.dispatchAndSettle(handle, grant));
    expect(order).toEqual(["slot", "send"]);
  });
});
