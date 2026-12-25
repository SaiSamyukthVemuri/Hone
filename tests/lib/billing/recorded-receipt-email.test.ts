import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  enabled: true,
  view: vi.fn(),
  send: vi.fn(),
  rpc: vi.fn(),
  alert: vi.fn(),
  email: "client@example.test" as string | null,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/billing/recorded-receipts-gate", () => ({ clientRecordedReceiptsEnabled: () => m.enabled }));
vi.mock("@/lib/billing/owner-recorded-payment-receipt-view", () => ({ loadOwnerRecordedPaymentReceiptView: m.view }));
vi.mock("@/lib/email/send-appointment", () => ({ sendEmailSafely: m.send }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: m.alert }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: m.rpc,
    from: () => {
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { email: m.email }, error: null }) };
      return q;
    },
  }),
}));

import { isMemberSensitiveAlert } from "@/lib/ops/operator-only";
import { sendRecordedPaymentReceipt } from "@/lib/billing/recorded-receipt-email";
import { buildRecordedPaymentReceiptDocument } from "@/lib/billing/recorded-payment-receipt";
import { extractPdfText } from "./helpers/pdf-text";

const id = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const args = { viewer: { role: "owner" }, studioId: id(1), clientId: id(2), reference: { source: "settlement" as const, id: id(3) } };
const document = buildRecordedPaymentReceiptDocument({
  source: "settlement", id: id(3), appointmentId: id(4), method: "waived", amountCents: 8000, currency: "cad",
  recordedAt: "2026-12-01T15:00:00.000Z", confirmedAt: null, tax: null, originalFeeCents: 8000, visitBill: null, refunds: [], refundedCents: 0, netCents: 8000,
}, { studioName: "Willow Studio", studioContactEmail: "desk@willow.example", clientName: "Dana", documentClientName: null, timezone: "America/Toronto" }, "000042");

const rpcCalls = () => m.rpc.mock.calls.map(([name, params]) => [name, params.p_outcome ?? null]);

beforeEach(() => {
  vi.resetAllMocks();
  m.enabled = true;
  m.alert.mockResolvedValue(undefined);
  m.email = "client@example.test";
  m.view.mockResolvedValue({ ok: true, document });
  m.rpc.mockImplementation(async (name: string) => ({ data: name === "claim_payment_receipt_send" ? "claimed" : "settled", error: null }));
  m.send.mockResolvedValue({ ok: true, messageId: "fake" });
});

describe("emailing a studio-recorded receipt", () => {
  it("claims, sends the receipt with its PDF through the fake transport, then records it as sent", async () => {
    await expect(sendRecordedPaymentReceipt(args)).resolves.toBe("sent");
    expect(m.send).toHaveBeenCalledTimes(1);
    const mail = m.send.mock.calls[0][0];
    expect(mail.to).toBe("client@example.test");
    expect(mail.text).toContain("Receipt number: 000042");
    expect(mail.text).toContain("Remaining balance: $0.00 CAD");
    expect(mail.subject).toBe("Fee waiver confirmation from Willow Studio");
    expect(mail.attachments[0].filename).toMatch(/^fee-waiver-confirmation-.*\.pdf$/);
    expect(rpcCalls()).toEqual([["claim_payment_receipt_send", null], ["settle_payment_receipt_send", "sent"]]);
  });

  it("names no treatment and no visit date in the email or its PDF, though the owner's own copy does", async () => {
    const detailRows = [...document.detailRows, { label: "Service", value: "Laser, upper lip", monospace: false },
      { label: "Appointment date", value: "November 30, 2026", monospace: false }];
    m.view.mockResolvedValue({ ok: true, document: { ...document, detailRows } });
    await expect(sendRecordedPaymentReceipt(args)).resolves.toBe("sent");
    const mail = m.send.mock.calls[0][0];
    const treatment = /upper lip|Service|Appointment date|November 30/;
    expect(`${mail.subject} ${mail.html} ${mail.text}`).not.toMatch(treatment);
    const pdfText = await extractPdfText(mail.attachments[0].content);
    expect(pdfText).toContain("000042");
    expect(pdfText).not.toMatch(treatment);
  });

  it("is refused while the operator switch is off, before any read, claim or send", async () => {
    m.enabled = false;
    await expect(sendRecordedPaymentReceipt(args)).resolves.toBe("switched_off");
    expect(m.view).not.toHaveBeenCalled();
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
  });

  it.each(["already_sent", "in_flight"] as const)("sends nothing when the claim answers %s", async (answer) => {
    m.rpc.mockResolvedValue({ data: answer, error: null });
    await expect(sendRecordedPaymentReceipt(args)).resolves.toBe(answer);
    expect(m.send).not.toHaveBeenCalled();
  });

  it("refuses a non-owner and a client with no email before claiming", async () => {
    await expect(sendRecordedPaymentReceipt({ ...args, viewer: { role: "practitioner" } })).resolves.toBe("not_authorized");
    m.email = null;
    await expect(sendRecordedPaymentReceipt(args)).resolves.toBe("no_email");
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("keeps the claim held after a timeout, which may have delivered, so no second copy can go out", async () => {
    m.send.mockResolvedValue({ ok: false, error: "timeout", retryable: true });
    await expect(sendRecordedPaymentReceipt(args)).resolves.toBe("in_flight");
    expect(rpcCalls()).toEqual([["claim_payment_receipt_send", null]]);
  });

  it.each(["provider_unavailable", "unknown"])("keeps the claim held after a retryable %s failure, which may have delivered", async (error) => {
    m.send.mockResolvedValue({ ok: false, error, retryable: true });
    await expect(sendRecordedPaymentReceipt(args)).resolves.toBe("in_flight");
    expect(rpcCalls()).toEqual([["claim_payment_receipt_send", null]]);
    expect(m.alert).toHaveBeenCalledWith(expect.objectContaining({ event: "recorded_receipt_send_ambiguous_claim_held", severity: "critical" }));
    expect(JSON.stringify(m.alert.mock.calls)).not.toContain("client@example.test");
    expect(m.alert.mock.calls.every(([a]) => isMemberSensitiveAlert(a))).toBe(true);
  });

  it("parks a permanent refusal as failed", async () => {
    m.send.mockResolvedValue({ ok: false, error: "invalid_recipient", retryable: false });
    await expect(sendRecordedPaymentReceipt(args)).resolves.toBe("failed");
    expect(m.rpc.mock.calls.at(-1)?.[1]).toMatchObject({ p_outcome: "failed", p_failure_code: "invalid_recipient" });
  });

  const refuseSettle = (answer: { data: unknown; error: unknown }) =>
    m.rpc.mockImplementation(async (name: string) => (name === "claim_payment_receipt_send" ? { data: "claimed", error: null } : answer));

  it.each([
    ["a database error", { data: null, error: { code: "57014", message: "Dana client@example.test" } }],
    ["an answer that nothing was settled", { data: "not_sending", error: null }],
  ])("says a refused receipt is stuck, not retryable, when recording the failure meets %s", async (_, answer) => {
    refuseSettle(answer);
    m.send.mockResolvedValue({ ok: false, error: "invalid_recipient", retryable: false });
    await expect(sendRecordedPaymentReceipt(args)).resolves.toBe("not_sent_held");
    expect(m.alert).toHaveBeenCalledWith(expect.objectContaining({
      event: "recorded_receipt_settle_failed", severity: "critical", safeDetails: expect.objectContaining({ outcome: "failed", payment_id: id(3) }),
    }));
    expect(JSON.stringify(m.alert.mock.calls)).not.toMatch(/Dana|client@example\.test/);
    expect(m.alert.mock.calls.every(([a]) => isMemberSensitiveAlert(a))).toBe(true);
  });

  it("says a receipt whose PDF failed is stuck when its claim cannot be released", async () => {
    refuseSettle({ data: null, error: { code: "57014" } });
    m.view.mockResolvedValue({ ok: true, document: { ...document, detailRows: [{ label: "Studio", monospace: false, get value(): string { throw new Error("synthetic render failure"); } }] } });
    await expect(sendRecordedPaymentReceipt(args)).resolves.toBe("not_sent_held");
    expect(m.send).not.toHaveBeenCalled();
    expect(m.alert).toHaveBeenCalledWith(expect.objectContaining({ safeDetails: expect.objectContaining({ outcome: "released" }) }));
  });

  it("still reports a delivered receipt as sent when recording it fails, and raises an alert", async () => {
    refuseSettle({ data: null, error: { code: "57014" } });
    m.alert.mockRejectedValue(new Error("alert store down"));
    await expect(sendRecordedPaymentReceipt(args)).resolves.toBe("sent");
    expect(m.alert).toHaveBeenCalledWith(expect.objectContaining({ event: "recorded_receipt_settle_failed" }));
  });
});
