import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildIssuedReceiptDocument, parseIssuedReceipt } from "@/lib/billing/issued-receipt";
import { loadOwnerReceiptDocuments, loadPortalReceiptDocument } from "@/lib/billing/issued-receipt-documents";
import { renderReceiptCollectionPdf, renderReceiptPdf } from "@/lib/billing/receipt-pdf";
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
  "Receipt number: 000042", "Studio: Example Studio", "Address: 1 Main St Toronto", "Client: Avery Legal Example",
  "Service: Example service", "Appointment date: December 1, 2026",
];

const RECORDED_TITLE = "Studio-recorded payment receipt";

describe("recorded payment receipts", () => {
  it.each([["paid_cash", "Cash"], ["paid_e_transfer", "E-transfer"], ["paid_other_external", "Other external"]])("%s keeps the wording owners know, with its number and tax", (method, label) => {
    const receipt = document({ snapshot: { method, ...TAXED } })!;
    expect(receipt).toMatchObject({
      subject: "Studio-recorded payment receipt from Example Studio", headline: RECORDED_TITLE, pdfHeading: RECORDED_TITLE, pdfTitle: RECORDED_TITLE,
      greeting: "Hi Ave,", lead: "Example Studio recorded receiving $113.00 CAD outside Hone.",
      taxDisclaimer: "The tax shown is from the studio’s original payment record.", supportLine: "", footer: "Example Studio via Hone",
      pdfFileName: "recorded-payment-receipt-2026-12-02.pdf",
    });
    expect(receipt.detailRows.map((row) => `${row.label}: ${row.value}`)).toEqual([
      ...PARTIES, "Amount recorded: $113.00 CAD", `Payment method: ${label}`, "Recorded: 2026-12-02 02:30 UTC",
      "Subtotal: $100.00 CAD", "Tax registration: 123 RT0001", "Tax detail: HST, 13% · $13.00 CAD",
    ]);
  });

  it("says when there is no tax record, and shows a later confirmation", () => {
    const receipt = document({ source: "visit_external_payment", snapshot: { method: "paid_e_transfer", visit_total_cents: 11300, paid_at: "2026-12-03T15:00:00+00:00" } })!;
    expect(receipt.taxDisclaimer).toBe("Tax details are unavailable for this payment.");
    expect(receipt.detailRows.map((row) => `${row.label}: ${row.value}`)).toEqual(expect.arrayContaining([
      "Recorded: 2026-12-02 02:30 UTC", "Confirmed: 2026-12-03 15:00 UTC", "Original visit total: $113.00 CAD"]));
    expect(rows().join()).not.toContain("Confirmed:");
  });

  it("shows the total tax row only when there are no separate tax lines", () => {
    expect(rows({ snapshot: { subtotal_cents: 11300, tax_cents: 0 } })).toEqual(expect.arrayContaining(["Subtotal: $113.00 CAD", "Tax: $0.00 CAD"]));
    expect(rows({ snapshot: { ...TAXED, tax_lines: [] } })).toContain("Tax: $13.00 CAD");
    expect(rows({ snapshot: TAXED })).not.toContain("Tax: $13.00 CAD");
  });

  it("a part payment names the visit total and says the tax is for the whole visit", () => {
    const receipt = document({ source: "visit_external_payment", snapshot: { amount_cents: 5000, visit_total_cents: 11300, ...TAXED } })!;
    expect(receipt.lead).toBe("Example Studio recorded receiving $50.00 CAD outside Hone.");
    expect(receipt.taxDisclaimer).toBe("Tax figures apply to the original visit bill as a whole.");
    expect(receipt.detailRows.map((row) => `${row.label}: ${row.value}`)).toEqual(expect.arrayContaining([
      "Amount recorded: $50.00 CAD", "Original visit total: $113.00 CAD", "Visit subtotal: $100.00 CAD"]));
  });

  const refund = { id: "r1", currency: "cad", amount_cents: 1300, status: "succeeded", reversed_tax_cents: 150 };
  it("shows money returned, its tax and what was kept", () => {
    const part = document({ live: { refunds: [refund] } })!;
    expect(part.lead).toBe("Example Studio recorded receiving $113.00 CAD outside Hone. The studio recorded a partial refund.");
    expect(part.detailRows.map((row) => `${row.label}: ${row.value}`)).toEqual(expect.arrayContaining([
      "Refunds recorded: $13.00 CAD", "Amount retained: $100.00 CAD", "Tax returned: $1.50 CAD"]));
    expect(document({ live: { refunds: [{ ...refund, amount_cents: 11300 }] } })!.lead).toContain("The studio recorded a full refund.");
  });
  it("adds up two refunds on one payment", () => {
    expect(rows({ live: { refunds: [refund, { ...refund, id: "r2", amount_cents: 1000, reversed_tax_cents: null }] } })).toEqual(expect.arrayContaining([
      "Refunds recorded: $23.00 CAD", "Amount retained: $90.00 CAD", "Tax returned: $1.50 CAD (recorded portion)"]));
    expect(document({ live: { refunds: [{ ...refund, amount_cents: 6000 }, { ...refund, id: "r2", amount_cents: 6000 }] } })).toBeNull();
  });
  it.each([{ status: "pending_stripe" }, { currency: "usd" }, { amount_cents: 11301 }, { reversed_tax_cents: 1301 }, { amount_cents: 0 }])(
    "refuses a receipt whose refund record does not add up (%j)", (change) => {
      expect(document({ live: { refunds: [{ ...refund, ...change }] } })).toBeNull();
    });
});

describe("text the PDF fonts cannot draw", () => {
  const studio = issuedRow().snapshot.studio as Record<string, unknown>;
  it.each(["charge_attempt", "settlement"])("%s: leaves the characters out of the service, address and tax label, and the receipt still downloads", async (source) => {
    const receipt = document({ source, snapshot: {
      ...TAXED, service_name: "Électrolyse 💆🏽‍♀️ 30 min ✨", studio: { ...studio, address: "📍 1 Main St" },
      tax_lines: [{ label: "HST 🧾", rate_milli_pct: 13000, tax_cents: 1300 }],
    } })!;
    const shown = receipt.detailRows.map((row) => `${row.label}: ${row.value}`);
    expect(shown).toEqual(expect.arrayContaining(["Service: Électrolyse 30 min", "Address: 1 Main St", "Tax detail: HST, 13% · $13.00 CAD"]));
    expect(await extractPdfText(await renderReceiptPdf(receipt))).toContain("Électrolyse 30 min");
    await expect(renderReceiptCollectionPdf([receipt, document({ source })!])).resolves.toBeInstanceOf(Uint8Array);
  });
  it("leaves out a row that ends up empty, but never a tax amount", async () => {
    const receipt = document({ snapshot: { ...TAXED, service_name: "电解脱毛", studio: { ...studio, address: "📍" }, tax_lines: [{ label: "税", rate_milli_pct: 13000, tax_cents: 1300 }] } })!;
    expect(receipt.detailRows.map((row) => row.label)).not.toEqual(expect.arrayContaining(["Service"]));
    expect(receipt.detailRows.map((row) => row.label)).not.toEqual(expect.arrayContaining(["Address"]));
    expect(receipt.detailRows.map((row) => row.value)).toContain("Tax, 13% · $13.00 CAD");
    await expect(renderReceiptPdf(receipt)).resolves.toBeInstanceOf(Uint8Array);
  });
  it.each(["charge_attempt", "settlement"])("%s: a frozen name, studio name or tax number with such characters never stops the download", async (source) => {
    const receipt = document({ source, snapshot: {
      ...TAXED, tax_registration: "123 RT0001 🌸", client_name: "王芳 Wang", client_preferred_name: null, client_legal_name: "王芳 Wang",
      studio: { ...studio, name: "Glow ✨ Studio" },
    } })!;
    expect(receipt.greeting).toBe("Hi there,");
    expect(receipt.studioDisplayName).toBe("Glow Studio");
    const shown = receipt.detailRows.map((row) => `${row.label}: ${row.value}`);
    expect(shown).toContain("Studio: Glow Studio");
    expect(shown.join()).not.toMatch(/Client:|Wang|Tax registration|Name removed/);
    expect(await extractPdfText(await renderReceiptPdf(receipt))).toContain("Glow Studio");
    await expect(renderReceiptCollectionPdf([receipt, document({ source })!])).resolves.toBeInstanceOf(Uint8Array);
  });
  it("a studio name with nothing left to draw gets a plain one, and a keycap keeps its digit", async () => {
    const receipt = document({ snapshot: { service_name: "Area 1️⃣ + 2️⃣", studio: { ...studio, name: "电解", address: "Unit 5️⃣, 1 Main St" } } })!;
    expect(receipt.lead).toBe("Your studio recorded receiving $113.00 CAD outside Hone.");
    expect(receipt.detailRows.map((row) => row.value)).toEqual(expect.arrayContaining(["Your studio", "Unit 5, 1 Main St", "Area 1 + 2"]));
    await expect(renderReceiptPdf(receipt)).resolves.toBeInstanceOf(Uint8Array);
  });
});

describe("a receipt whose client was erased", () => {
  const erased = { client_name: null, client_preferred_name: null, client_legal_name: null };
  it.each(["charge_attempt", "settlement"])("%s: stays readable and says the name was removed", async (source) => {
    const card = source === "charge_attempt" ? { card: { reason: "session_payment", livemode: true, last4: null } } : {};
    const receipt = document({ source, snapshot: { ...erased, ...card } })!;
    expect(receipt.greeting).toBe("Hi there,");
    expect(receipt.detailRows).toContainEqual({ label: "Client", value: "Name removed", monospace: false });
    const text = await extractPdfText(await renderReceiptPdf(receipt));
    expect(text).toContain("000042");
    expect(text).toContain("$113.00 CAD");
    expect(text).not.toMatch(/Avery|Ave,|4242/);
  });
  it("a name that is missing or blank is not an erasure", () => {
    expect(document({ snapshot: { client_name: " " } })).toBeNull();
    expect(document({ snapshot: { client_name: undefined } })).toBeNull();
  });
});

describe("a payment that was withdrawn after its receipt", () => {
  it.each([["corrected", "corrected"], ["undone", "removed"]])("%s: says it is no longer valid and claims no payment", async (state, word) => {
    const receipt = document({ snapshot: TAXED, live: { state } })!;
    expect(receipt.pdfHeading).toBe("Studio-recorded payment receipt (no longer valid)");
    expect(receipt.lead).toBe(`Example Studio later ${word} this payment record. This receipt is no longer valid.`);
    const text = (await extractPdfText(await renderReceiptPdf(receipt))).replace(/\s+/g, " ");
    expect(text).toContain("000042");
    expect(text).toContain("Amount first recorded: $113.00 CAD");
    expect(text).not.toMatch(/recorded receiving|Amount recorded|Subtotal/);
  });
  it("a corrected waiver no longer promises that nothing is owed", () => {
    const receipt = document({ snapshot: { method: "waived", fee_cents: 11300 }, live: { state: "corrected" } })!;
    expect(receipt.lead).toBe("Example Studio later corrected this fee waiver. This confirmation is no longer valid.");
    expect(JSON.stringify(receipt)).not.toMatch(/No payment is required/);
  });
});

describe("waived fees", () => {
  it("is a confirmation with no payment method, amount paid or tax", () => {
    const receipt = document({ snapshot: { method: "waived", fee_cents: 11300 } })!;
    expect(receipt).toMatchObject({ headline: "Fee waiver confirmation", lead: "Example Studio has waived your $113.00 CAD fee. No payment is required.", taxDisclaimer: "" });
    expect(receipt.detailRows.slice(PARTIES.length).map((row) => `${row.label}: ${row.value}`)).toEqual([
      "Original fee: $113.00 CAD", "Amount waived: $113.00 CAD", "Date: December 1, 2026",
    ]);
  });
  it("a part waiver states the fee and the amount waived, and claims no debt", () => {
    const receipt = document({ snapshot: { method: "waived", amount_cents: 5000, fee_cents: 11300 } })!;
    expect(receipt.lead).toBe("Example Studio has waived $50.00 CAD of your $113.00 CAD fee.");
    expect(receipt.detailRows.map((row) => `${row.label}: ${row.value}`)).toEqual(expect.arrayContaining(["Original fee: $113.00 CAD", "Amount waived: $50.00 CAD"]));
    expect(JSON.stringify(receipt)).not.toMatch(/balance|\$63/i);
  });
});

describe("card receipts", () => {
  const card = (over: Parameters<typeof issuedRow>[0] = {}) => ({ source: "charge_attempt", ...over });
  it("adds the number and frozen details to the approved live wording, with no Stripe id", () => {
    const receipt = document(card({ snapshot: TAXED }))!;
    expect(receipt.detailRows.map((row) => `${row.label}: ${row.value}`)).toEqual([
      ...PARTIES, "Amount: $113.00 CAD", "Reason: Session payment", "Date: 2026-12-02 02:30 UTC", "Payment method: Card ending in 4242",
      "Subtotal: $100.00 CAD", "Tax registration: 123 RT0001", "Tax detail: HST, 13% · $13.00 CAD",
    ]);
    expect(receipt.lead).toBe("This receipt confirms that a card payment was processed by Example Studio.");
    expect(JSON.stringify(receipt)).not.toMatch(/pi_secret|ch_secret/);
  });
  it("shows a split visit's total beside the card amount, and a charge without a visit", () => {
    expect(rows(card({ snapshot: { amount_cents: 5000, visit_total_cents: 11300, ...TAXED } }))).toEqual(expect.arrayContaining([
      "Amount: $50.00 CAD", "Original visit total: $113.00 CAD", "Visit subtotal: $100.00 CAD", "Tax detail: HST, 13% · $13.00 CAD"]));
    expect(rows(card({ snapshot: { amount_cents: 5000, visit_total_cents: 11300, ...TAXED, tax_lines: [] } }))).toContain("Visit tax: $13.00 CAD");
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
    { snapshot: { ...TAXED, tax_cents: 1301 } }, { snapshot: { method: "still_owes" } }, { snapshot: { method: "card" } }, { snapshot: { recorded_at: null } },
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
