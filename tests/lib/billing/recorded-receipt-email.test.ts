import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  live: false,
  view: vi.fn(),
  send: vi.fn(),
  rpc: vi.fn(),
  alert: vi.fn(),
  email: "client@example.test" as string | null,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => m.live }));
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

import { sendRecordedPaymentReceipt } from "@/lib/billing/recorded-receipt-email";
import { buildRecordedPaymentReceiptDocument } from "@/lib/billing/recorded-payment-receipt";

const id = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const args = { viewer: { role: "owner" }, studioId: id(1), clientId: id(2), reference: { source: "settlement" as const, id: id(3) } };
const document = buildRecordedPaymentReceiptDocument({
  source: "settlement", id: id(3), appointmentId: id(4), method: "waived", amountCents: 8000, currency: "cad",
  recordedAt: "2026-12-01T15:00:00.000Z", confirmedAt: null, tax: null, visitBill: null, refunds: [], refundedCents: 0, netCents: 8000,
}, { studioName: "Willow Studio", studioContactEmail: "desk@willow.example", clientName: "Dana", documentClientName: null }, "000042");

const rpcCalls = () => m.rpc.mock.calls.map(([name, params]) => [name, params.p_outcome ?? null]);

beforeEach(() => {
  vi.resetAllMocks();
  m.live = false;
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
    expect(mail.text).toContain("Total paid: $0.00 CAD");
    expect(mail.attachments[0].filename).toMatch(/^fee-waiver-receipt-.*\.pdf$/);
    expect(rpcCalls()).toEqual([["claim_payment_receipt_send", null], ["settle_payment_receipt_send", "sent"]]);
  });

  it("is refused in live mode before any read, claim or send (the 4 Jul wording covers cards only)", async () => {
    m.live = true;
    await expect(sendRecordedPaymentReceipt(args)).resolves.toBe("not_live");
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
  });

  it("parks a permanent refusal as failed", async () => {
    m.send.mockResolvedValue({ ok: false, error: "invalid_recipient", retryable: false });
    await expect(sendRecordedPaymentReceipt(args)).resolves.toBe("failed");
    expect(m.rpc.mock.calls.at(-1)?.[1]).toMatchObject({ p_outcome: "failed", p_failure_code: "invalid_recipient" });
  });
});
