import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildIssuedReceiptDocument, parseIssuedReceipt } from "@/lib/billing/issued-receipt";
import { loadOwnerReceiptDocuments, loadPortalReceiptDocument } from "@/lib/billing/issued-receipt-documents";
import { renderReceiptPdf } from "@/lib/billing/receipt-pdf";
import { CLIENT, issuedRow, PAYMENT, STUDIO, TAXED } from "./helpers/issued-receipt";
import { extractPdfText } from "./helpers/pdf-text";

const mocks = vi.hoisted(() => ({ ownerRpc: vi.fn(), adminRpc: vi.fn(), session: vi.fn(), identity: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.ownerRpc }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: mocks.adminRpc }) }));
vi.mock("@/lib/portal/session", () => ({ requirePortalSessionForAction: mocks.session }));
vi.mock("@/lib/portal/queries", () => ({ getPortalIdentity: mocks.identity }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  mocks.session.mockResolvedValue({ ok: true, session: { studioId: STUDIO, clientId: CLIENT } });
  mocks.identity.mockResolvedValue({ id: CLIENT });
});

const document = (over?: Parameters<typeof issuedRow>[0]) => {
  const receipt = parseIssuedReceipt(issuedRow(over));
  return receipt && buildIssuedReceiptDocument(receipt);
};
const rows = (over?: Parameters<typeof issuedRow>[0]) => document(over)!.detailRows.map((row) => `${row.label}: ${row.value}`);
const PARTIES = [
  "Receipt number: 000042", "Studio: Example Studio", "Business: Example Inc., 1 Main St Toronto", "Client: Avery Legal Example",
  "Service: Example service", "Appointment date: December 1, 2026",
];

describe("recorded payment receipts", () => {
  it.each([["paid_cash", "Cash"], ["paid_e_transfer", "E-transfer"], ["paid_other_external", "Other"]])("%s shows its number, its tax and what was paid", (method, label) => {
    const receipt = document({ snapshot: { method, ...TAXED } })!;
    expect(receipt).toMatchObject({ headline: "Payment receipt", greeting: "Hi Ave,", lead: "Thank you for your payment of $113.00 CAD to Example Studio." });
    expect(receipt.detailRows.map((row) => `${row.label}: ${row.value}`)).toEqual([
      ...PARTIES, `Payment method: ${label}`, "Date: December 1, 2026",
      "Subtotal: $100.00 CAD", "HST (13%): $13.00 CAD", "Amount paid: $113.00 CAD", "Tax registration: 123 RT0001",
    ]);
  });

  it("keeps a zero tax with its subtotal, and a revised bill's tax that has no lines", () => {
    expect(rows({ snapshot: { subtotal_cents: 11300, tax_cents: 0 } })).toEqual(expect.arrayContaining(["Subtotal: $113.00 CAD", "Tax: $0.00 CAD"]));
    expect(rows({ snapshot: { ...TAXED, tax_lines: [] } })).toContain("Tax: $13.00 CAD");
  });

  it("a part payment names the visit total and says the tax is for the whole visit", () => {
    const receipt = document({ source: "visit_external_payment", snapshot: { amount_cents: 5000, visit_total_cents: 11300, ...TAXED } })!;
    expect(receipt.lead).toBe("Thank you for your payment of $50.00 CAD to Example Studio. This payment is toward a visit total of $113.00 CAD.");
    expect(receipt.taxDisclaimer).toBe("The tax shown is for the whole visit, not only this payment.");
    expect(receipt.detailRows.map((row) => `${row.label}: ${row.value}`)).toEqual(expect.arrayContaining(["Visit total: $113.00 CAD", "Amount paid: $50.00 CAD"]));
  });

  const refund = { id: "r1", currency: "cad", amount_cents: 1300, status: "succeeded", reversed_tax_cents: 150 };
  it("shows money returned, its tax and what stays paid", () => {
    expect(rows({ live: { refunds: [refund] } })).toEqual(expect.arrayContaining(["Refunded: $13.00 CAD", "Tax refunded: $1.50 CAD", "Paid after refund: $100.00 CAD"]));
    expect(document({ live: { refunds: [{ ...refund, amount_cents: 11300 }] } })!.lead).toContain("This payment was refunded in full.");
  });
  it.each([{ status: "pending_stripe" }, { currency: "usd" }, { amount_cents: 11301 }, { reversed_tax_cents: 1301 }, { amount_cents: 0 }])(
    "refuses a receipt whose refund record does not add up (%j)", (change) => {
      expect(document({ live: { refunds: [{ ...refund, ...change }] } })).toBeNull();
    });
});

describe("a payment that was withdrawn after its receipt", () => {
  it.each([["corrected", "corrected"], ["undone", "removed"]])("%s: says it is no longer valid and claims no payment", async (state, word) => {
    const receipt = document({ snapshot: TAXED, live: { state } })!;
    expect(receipt.pdfHeading).toBe("Payment receipt (no longer valid)");
    expect(receipt.lead).toBe(`Example Studio later ${word} this payment record. This receipt is no longer valid.`);
    const text = (await extractPdfText(await renderReceiptPdf(receipt))).replace(/\s+/g, " ");
    expect(text).toContain("000042");
    expect(text).toContain("Amount first recorded: $113.00 CAD");
    expect(text).not.toMatch(/Thank you|Amount paid|Subtotal/);
  });
  it("a corrected waiver no longer promises that nothing is owed", () => {
    const receipt = document({ snapshot: { method: "waived", fee_cents: 11300 }, live: { state: "corrected" } })!;
    expect(receipt.lead).toBe("Example Studio later corrected this fee waiver. This confirmation is no longer valid.");
    expect(JSON.stringify(receipt)).not.toMatch(/No payment is required|Remaining balance/);
  });
});

describe("waived fees", () => {
  it("is a confirmation with no payment method, amount paid or tax", () => {
    const receipt = document({ snapshot: { method: "waived", fee_cents: 11300 } })!;
    expect(receipt).toMatchObject({ headline: "Fee waiver confirmation", lead: "Example Studio has waived your $113.00 CAD fee. No payment is required.", pdfFileName: "fee-waiver-confirmation-2026-12-01.pdf" });
    expect(receipt.detailRows.slice(PARTIES.length).map((row) => `${row.label}: ${row.value}`)).toEqual([
      "Date: December 1, 2026", "Original fee: $113.00 CAD", "Amount waived: $113.00 CAD", "Remaining balance: $0.00 CAD",
    ]);
  });
  it("keeps the rest of a part waiver", () => {
    const receipt = document({ snapshot: { method: "waived", amount_cents: 5000, fee_cents: 11300 } })!;
    expect(receipt.lead).toBe("Example Studio has waived $50.00 CAD of your $113.00 CAD fee. The remaining balance is $63.00 CAD.");
  });
});

describe("card receipts", () => {
  const card = (over: Parameters<typeof issuedRow>[0] = {}) => ({ source: "charge_attempt", ...over });
  it("adds the number and frozen details to the approved live wording, with no Stripe id", () => {
    const receipt = document(card({ snapshot: TAXED }))!;
    expect(receipt.detailRows.map((row) => `${row.label}: ${row.value}`)).toEqual([
      ...PARTIES, "Amount: $113.00 CAD", "Reason: Session payment", "Date: 2026-12-02 02:30 UTC", "Payment method: Card ending in 4242",
      "Subtotal: $100.00 CAD", "Tax: $13.00 CAD", "HST (13%): $13.00 CAD", "Tax registration: 123 RT0001",
    ]);
    expect(receipt.lead).toBe("This receipt confirms that a card payment was processed by Example Studio.");
    expect(JSON.stringify(receipt)).not.toMatch(/pi_secret|ch_secret/);
  });
  it("shows a split visit's total beside the card amount, and a charge without a visit", () => {
    expect(rows(card({ snapshot: { amount_cents: 5000, visit_total_cents: 11300, ...TAXED } }))).toEqual(expect.arrayContaining([
      "Amount: $50.00 CAD", "Original visit total: $113.00 CAD", "Visit subtotal: $100.00 CAD", "Visit tax: $13.00 CAD"]));
    expect(rows(card({ snapshot: { amount_cents: 5000, visit_total_cents: 11300 } }))).toContain("Original visit total: $113.00 CAD");
    expect(rows(card({ snapshot: { appointment_starts_at: null, service_name: null } }))).not.toContain("Appointment date: December 1, 2026");
  });
  it("counts the same refund once, and withholds the net while a refund is under review", () => {
    const refunds = [{ id: "r1", currency: "cad", amount_cents: 1300, status: "succeeded", reversed_tax_cents: null }];
    const charge = { refund_status: "succeeded", refund_amount_cents: 1300, stripe_refund_status: "succeeded" };
    expect(rows(card({ live: undefined, charge }))).toContain("Net payment: $100.00 CAD");
    const both = issuedRow(card({ charge }));
    both.live.refunds = refunds as never;
    const receipt = buildIssuedReceiptDocument(parseIssuedReceipt(both)!)!;
    expect(receipt.detailRows).toEqual(expect.arrayContaining([expect.objectContaining({ label: "Confirmed refunds", value: "$13.00 CAD" }), expect.objectContaining({ label: "Original card payment" })]));
    const review = rows(card({ charge: { under_review: true } }));
    expect(review).toContain("Refund status: Refund information is pending or under review.");
    expect(review.join()).not.toContain("Net payment");
  });
});

describe("a receipt row that cannot be trusted is refused", () => {
  it.each([
    { snapshot: { v: "2" } }, { snapshot: { currency: "eur" } }, { snapshot: { amount_cents: 0 } }, { snapshot: { paid_at: "never" } },
    { snapshot: { ...TAXED, tax_cents: 1301 } }, { snapshot: { method: "still_owes" } }, { snapshot: { method: "card" } },
    { source: "visit_external_payment", snapshot: { method: "waived" } }, { live: { state: "unknown" } }, { number: 0 }, { source: "gift" },
  ])("%j", (over) => expect(document(over)).toBeNull());
});

describe("who can open a receipt", () => {
  const owner = { viewer: { role: "owner" }, studioId: STUDIO, clientId: CLIENT };
  const reference = { source: "settlement", id: PAYMENT } as const;

  it("the owner's request names the signed-in studio, the client and each payment once", async () => {
    mocks.ownerRpc.mockResolvedValue({ data: [issuedRow()], error: null });
    const result = await loadOwnerReceiptDocuments({ ...owner, references: [reference, { ...reference, id: PAYMENT.toUpperCase() }] });
    expect(result.ok && result.documents).toHaveLength(1);
    expect(mocks.ownerRpc).toHaveBeenCalledExactlyOnceWith("issue_payment_receipts", {
      p_studio_id: STUDIO, p_client_id: CLIENT, p_sources: ["settlement"], p_payment_ids: [PAYMENT], p_livemode: true,
    });
  });
  it.each(["practitioner", "receptionist", null])("a %s is refused before any request", async (role) => {
    expect(await loadOwnerReceiptDocuments({ ...owner, viewer: { role }, references: [reference] })).toEqual({ ok: false, reason: "not_authorized" });
    expect(mocks.ownerRpc).not.toHaveBeenCalled();
  });
  it("a missing payment refuses the whole set, and an error is logged by code only", async () => {
    const other = { source: "charge_attempt", id: CLIENT } as const;
    mocks.ownerRpc.mockResolvedValueOnce({ data: [issuedRow()], error: null });
    expect(await loadOwnerReceiptDocuments({ ...owner, references: [reference, other] })).toEqual({ ok: false, reason: "not_found" });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.ownerRpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "Avery Example" } });
    expect(await loadOwnerReceiptDocuments({ ...owner, references: [reference] })).toEqual({ ok: false, reason: "read_failed" });
    expect(log.mock.calls).toEqual([[JSON.stringify({ event: "payment_receipts_issue_failed", code: "42501" })]]);
    log.mockRestore();
  });

  it("the portal takes the studio and client from the session, and opens recorded receipts only when switched on", async () => {
    mocks.adminRpc.mockResolvedValue({ data: [issuedRow()], error: null });
    for (const value of [undefined, "1", "TRUE"]) {
      vi.stubEnv("HONE_CLIENT_RECORDED_RECEIPTS_ENABLED", value);
      expect(await loadPortalReceiptDocument(reference)).toEqual({ ok: false, reason: "not_found" });
    }
    expect(mocks.adminRpc).not.toHaveBeenCalled();
    vi.stubEnv("HONE_CLIENT_RECORDED_RECEIPTS_ENABLED", "true");
    expect((await loadPortalReceiptDocument(reference)).ok).toBe(true);
    expect(mocks.adminRpc).toHaveBeenCalledExactlyOnceWith("issue_client_payment_receipts", expect.objectContaining({ p_studio_id: STUDIO, p_client_id: CLIENT }));
  });
  it("without a portal session or an active client nothing is issued", async () => {
    mocks.identity.mockResolvedValueOnce(null);
    const card = { source: "charge_attempt", id: PAYMENT } as const;
    expect(await loadPortalReceiptDocument(card)).toEqual({ ok: false, reason: "not_authorized" });
    mocks.session.mockResolvedValueOnce({ ok: false, code: "session_expired" });
    expect(await loadPortalReceiptDocument(card)).toEqual({ ok: false, reason: "not_authorized" });
    expect(mocks.adminRpc).not.toHaveBeenCalled();
  });
});
