import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractPdfText } from "./helpers/pdf-text";
const frozen = vi.hoisted(() => ({ snapshot: null as unknown, state: "current" }));
vi.mock("@/lib/billing/receipt-number-issue", () => ({
  issueReceipts: async (_studio: string, refs: Array<{ source: string; id: string }>) =>
    new Map(refs.map((ref, index) => [`${ref.source}:${ref.id.toLowerCase()}`, { number: String(index + 1).padStart(6, "0"), snapshot: frozen.snapshot, state: frozen.state }])),
  issueClientReceipts: async (_studio: string, _client: string, refs: Array<{ source: string; id: string }>) =>
    new Map(refs.map((ref, index) => [`${ref.source}:${ref.id.toLowerCase()}`, { number: String(index + 1).padStart(6, "0"), snapshot: frozen.snapshot, state: frozen.state }])),
}));
import { makeTmpDir } from "@/tests/helpers/tmp-dir";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => h.deploymentLive }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => undefined }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => receiptDatabase("signed-in") }));
const h = vi.hoisted(() => ({
  deploymentLive: false,
  froms: [] as string[],
  writes: [] as Array<{ table: string; op: string }>,
  attempt: null as Record<string, unknown> | null,
  client: null as Record<string, unknown> | null,
  studio: null as Record<string, unknown> | null,
  last4: "4242" as string | null,
  eqs: [] as Array<{ table: string; col: string; val: unknown }>,
  selects: [] as Array<{ table: string; cols: string }>,
  taxLines: [] as Array<Record<string, unknown>>,
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => receiptDatabase("admin") }));
const portal = vi.hoisted(() => ({ active: true }));
vi.mock("@/lib/portal/session", () => ({
  requirePortalSessionForAction: async () => portal.active
    ? { ok: true, session: { studioId: "11111111-1111-4111-8111-111111111111", clientId: "22222222-2222-4222-8222-222222222222" } }
    : { ok: false, code: "session_expired", error: "expired" },
}));
vi.mock("@/lib/portal/queries", () => ({ getPortalIdentity: async () => ({ id: "22222222-2222-4222-8222-222222222222" }) }));

const refundRead = vi.hoisted(() => ({ calls: [] as Array<{ fn: string; args: Record<string, unknown> }>, data: null as unknown, error: null as unknown }));
function receiptDatabase(realm: "signed-in" | "admin") {
  return {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      refundRead.calls.push({ fn, args });
      return { data: refundRead.data, error: refundRead.error };
    },
    from(table: string) {
      h.froms.push(table);
      let op = "select";
      let selectedColumns = "";
      const filters: Record<string, unknown> = {};
      const q: Record<string, unknown> = {};
      const result = () => {
        if (op !== "select") return { data: [{ id: h.attempt?.id }], error: null };
        if (table === "payment_charge_attempts") {
          if (realm === "admin" && /visit_bills|payment_refunds|payment_refund_reviews/.test(selectedColumns)) {
            return { data: null, error: { code: "42501" } };
          }
          const a = h.attempt;
          if (!a) return { data: null, error: null };
          for (const [col, val] of Object.entries(filters)) if (col in a && a[col] !== val) return { data: null, error: null };
          return { data: a, error: null };
        }
        if (table === "clients") return { data: h.client, error: null };
        if (table === "studios") return { data: h.studio, error: null };
        if (table === "client_payment_methods") return { data: h.last4 ? { last4: h.last4 } : null, error: null };
        if (table === "sale_tax_lines") return { data: h.taxLines, error: null };
        return { data: null, error: null };
      };
      q.select = (cols?: string) => {
        selectedColumns = cols ?? "";
        if (op === "select") h.selects.push({ table, cols: selectedColumns });
        return q;
      };
      q.update = () => { op = "update"; h.writes.push({ table, op }); return q; };
      q.insert = () => { op = "insert"; h.writes.push({ table, op }); return q; };
      q.upsert = () => { op = "upsert"; h.writes.push({ table, op }); return q; };
      q.delete = () => { op = "delete"; h.writes.push({ table, op }); return q; };
      q.eq = (col: string, val: unknown) => { filters[col] = val; h.eqs.push({ table, col, val }); return q; };
      q.or = () => q;
      q.is = () => q;
      q.order = () => q;
      q.limit = () => q;
      q.overrideTypes = () => q;
      q.maybeSingle = async () => result();
      q.single = async () => result();
      q.then = (resolve: (v: unknown) => unknown) => resolve(result());
      return q;
    },
  };
}
const DEPLOY_SIGNALS = ["VERCEL", "VERCEL_ENV", "AWS_REGION", "AWS_EXECUTION_ENV", "KUBERNETES_SERVICE_HOST"];
const saved = { ...process.env };
let dir: string;
let ledgerFile: string;
const ledger = () =>
  existsSync(ledgerFile) ? readFileSync(ledgerFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const STUDIO = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const ATTEMPT = "33333333-3333-4333-8333-333333333333";
const OTHER_CLIENT = "88888888-8888-4888-8888-888888888888";
const BILL = "44444444-4444-4444-8444-444444444444";
const APPOINTMENT = "55555555-5555-4555-8555-555555555555";
const TAX_SETTINGS = "66666666-6666-4666-8666-666666666666";
function seed(over: { attempt?: Record<string, unknown>; client?: Record<string, unknown> } = {}) {
  h.attempt = {
    id: ATTEMPT, studio_id: STUDIO, client_id: CLIENT, charge_reason: "session_payment",
    amount_cents: 22500, currency: "cad", status: "succeeded", stripe_livemode: false,
    stripe_payment_intent_id: "pi_test_view_1", stripe_charge_id: "ch_test_view_1",
    charged_at: "2026-11-30T22:09:00.000Z", client_payment_method_id: "cpm-1",
    receipt_status: null, receipt_sent_at: null, receipt_email_to: null,
    ...over.attempt,
  };
  h.client = { id: CLIENT, studio_id: STUDIO, name: "Avery Tremblay", preferred_name: null, email: "success+view@harness.local", ...over.client };
  h.studio = { id: STUDIO, name: "Maple Test Studio", owner_email: "owner@harness.local", postcare_contact_email: null };
}
beforeEach(() => {
  vi.resetModules();
  dir = makeTmpDir("hone-receipt-view-");
  ledgerFile = path.join(dir, "ledger.jsonl");
  for (const k of DEPLOY_SIGNALS) delete process.env[k];
  delete process.env.RESEND_API_KEY;
  process.env.HONE_E2E_FAKE_RESEND = "1";
  process.env.HONE_E2E_FAKE_RESEND_LEDGER = ledgerFile;
  h.deploymentLive = false;
  h.froms = [];
  h.writes = [];
  h.eqs = [];
  h.selects = [];
  h.taxLines = [];
  h.last4 = "4242";
  seed();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("download refund evidence", () => {
  const view = async () => {
    const { loadPaymentReceiptView } = await import("@/lib/billing/payment-receipt-view");
    const result = await loadPaymentReceiptView({
      viewer: { role: "owner" }, studioId: STUDIO, clientId: CLIENT, attemptId: ATTEMPT, includeRefunds: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Missing test receipt");
    return Object.fromEntries(result.document.detailRows.map((row) => [row.label, row.value]));
  };
  const item = { id: "refund-one", currency: "cad", amount_cents: 5000, status: "succeeded" };

  it("counts overlapping successful evidence once and keeps the original amount", async () => {
    seed({ attempt: {
      refund_status: "succeeded", refund_amount_cents: 5000, stripe_refund_status: "succeeded",
      receipt_refunds: [item], open_refund_reviews: [],
    } });
    expect(await view()).toMatchObject({
      "Original card payment": "$225.00 CAD", "Confirmed refunds": "$50.00 CAD", "Net payment": "$175.00 CAD",
    });
  });

  it("shows a verified full refund and zero net", async () => {
    seed({ attempt: {
      refund_status: "succeeded", refund_amount_cents: 22500, stripe_charge_refund_event_id: "event-test",
      receipt_refunds: [item], open_refund_reviews: [],
    } });
    expect(await view()).toMatchObject({ "Confirmed refunds": "$225.00 CAD", "Net payment": "$0.00 CAD" });
  });

  it("withholds the net while a refund is under review", async () => {
    seed({ attempt: { receipt_refunds: [item], open_refund_reviews: [{ id: "review-one" }] } });
    const rows = await view();
    expect(rows["Confirmed refunds"]).toBe("$50.00 CAD");
    expect(rows["Refund status"]).toBe("Refund information is pending or under review.");
    expect(rows).not.toHaveProperty("Net payment");
  });

  it("refuses an incomplete refund projection", async () => {
    const { loadPaymentReceiptView } = await import("@/lib/billing/payment-receipt-view");
    expect(await loadPaymentReceiptView({
      viewer: { role: "owner" }, studioId: STUDIO, clientId: CLIENT, attemptId: ATTEMPT, includeRefunds: true,
    })).toEqual({ ok: false, reason: "not_viewable" });
  });
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  vi.restoreAllMocks();
});
const view = async (role: string | null, over: Partial<{ clientId: string; attemptId: string; studioId: string }> = {}) => {
  const { loadPaymentReceiptView } = await import("@/lib/billing/payment-receipt-view");
  return loadPaymentReceiptView({
    viewer: { role },
    studioId: over.studioId ?? STUDIO,
    clientId: over.clientId ?? CLIENT,
    attemptId: over.attemptId ?? ATTEMPT,
    legalNameReader: async () => null,
  });
};
const rowsOf = (r: Awaited<ReturnType<typeof view>>) => {
  if (!r.ok) throw new Error(`expected a receipt, got ${r.reason}`);
  return Object.fromEntries(r.document.detailRows.map((row) => [row.label, row.value]));
};
describe("HON-140 viewing a card payment receipt", () => {
  it("the owner sees the receipt the email would carry, and the fake transport records NO send", async () => {
    const r = await view("owner");
    expect(r.ok).toBe(true);
    expect(rowsOf(r)).toEqual({
      "Receipt number": "000001",
      Studio: "Maple Test Studio",
      Reason: "Session payment",
      Amount: "$225.00 CAD",
      Charged: "2026-11-30 22:09 UTC",
      PaymentIntent: "pi_test_view_1",
      Charge: "ch_test_view_1",
    });
    expect(ledger()).toHaveLength(0);
    expect(h.writes).toEqual([]);
    const { sendPaymentChargeReceipt } = await import("@/lib/billing/payment-receipt");
    const sent = await sendPaymentChargeReceipt({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p-owner", legalNameReader: async () => null });
    expect(sent).toMatchObject({ ok: true, status: "sent" });
    const lines = ledger();
    expect(lines).toHaveLength(1);
    expect(lines[0].to).toBe("success+view@harness.local");
  });
  it("is the same document the email is built from (one renderer)", async () => {
    const r = await view("owner");
    const { buildPaymentReceiptEmail } = await import("@/lib/email/templates/payment-receipt");
    const email = buildPaymentReceiptEmail({
      studioName: "Maple Test Studio", studioContactEmail: "owner@harness.local", clientName: "Avery Tremblay",
      chargeReasonLabel: "Session payment", amountCents: 22500, currencyCode: "cad",
      chargedAt: new Date("2026-11-30T22:09:00.000Z"), stripePaymentIntentId: "pi_test_view_1",
      stripeChargeId: "ch_test_view_1", last4: "4242", livemode: false,
    });
    if (!r.ok) throw new Error(r.reason);
    expect(email.subject).toBe(r.document.subject);
    // The receipt number is view-only until the emailed card copy is re-approved.
    for (const row of r.document.detailRows.filter((detail) => detail.label !== "Receipt number")) {
      expect(email.text).toContain(`${row.label}: ${row.value}`);
    }
    expect(ledger()).toHaveLength(0);
  });

  it("shows registration only from the original taxed studio settings", async () => {
    const snapshot = { tax_settings_id: TAX_SETTINGS, tax_date: "2026-11-30", subtotal_cents: 20000, tax_cents: 2500 };
    for (const [studio_id, id, registration_number, expected] of [
      [STUDIO, TAX_SETTINGS, "AB-123", "AB-123"], [STUDIO, TAX_SETTINGS, null, undefined],
      [STUDIO, STUDIO, "old", undefined], [TAX_SETTINGS, TAX_SETTINGS, "foreign", undefined],
    ] as const) {
      seed({ attempt: { ...snapshot, visit_bill_id: null, receipt_settings: { id, studio_id, registration_number } } });
      const rows = rowsOf(await view("owner"));
      expect(rows["Tax registration"]).toBe(expected);
    }
  });

  it("uses the charge's stored tax amount and currency for the owner view", async () => {
    const snapshot = { tax_settings_id: TAX_SETTINGS, tax_date: "2026-11-30", subtotal_cents: 20000, tax_cents: 2500 };
    seed({ attempt: { ...snapshot, currency: "usd", visit_bill_id: null } });
    const result = await view("owner");
    const rows = rowsOf(result);
    expect(rows).toMatchObject({ Amount: "$225.00 USD", Subtotal: "$200.00 USD", Tax: "$25.00 USD" });
    expect(result.ok && result.document.taxDisclaimer).toContain("original charge record");
    expect(ledger()).toHaveLength(0);
    expect(h.writes).toEqual([]);
  });

  it("itemizes the charge's own recorded tax lines, in capitals, scoped to the charge", async () => {
    const snapshot = { tax_settings_id: TAX_SETTINGS, tax_date: "2026-11-30", subtotal_cents: 20000, tax_cents: 2500 };
    seed({ attempt: { ...snapshot, visit_bill_id: null, receipt_visit: { service: { name: "Laser, underarms" } } } });
    h.taxLines = [{ label: "gst", rate_milli_pct: 5000, tax_cents: 1000 }, { label: "pst", rate_milli_pct: 7500, tax_cents: 1500 }];
    expect(rowsOf(await view("owner"))).toMatchObject({ Service: "Laser, underarms", Tax: "$25.00 CAD", "GST (5%)": "$10.00 CAD", "PST (7.5%)": "$15.00 CAD" });
    const scope = Object.fromEntries(h.eqs.filter((eq) => eq.table === "sale_tax_lines").map((eq) => [eq.col, eq.val]));
    expect(scope).toEqual({ studio_id: STUDIO, sale_kind: "charge_attempt", sale_id: ATTEMPT, tax_date: "2026-11-30" });
    h.taxLines = [{ label: "gst", rate_milli_pct: 5000, tax_cents: 1000 }];
    expect(await view("owner")).toEqual({ ok: false, reason: "not_viewable" });
  });

  it("draws a card receipt's studio, client, service, tax and dates from the frozen snapshot, not today's rows", async () => {
    const { parseReceiptSnapshot } = await import("@/lib/billing/receipt-snapshot");
    seed({ attempt: { tax_settings_id: TAX_SETTINGS, tax_date: "2026-11-30", subtotal_cents: 20000, tax_cents: 2500, visit_bill_id: null,
      receipt_visit: { service: { name: "Renamed service" } } } });
    h.taxLines = [{ label: "gst", rate_milli_pct: 5000, tax_cents: 2500 }];
    frozen.snapshot = parseReceiptSnapshot({
      v: "1", source: "charge_attempt", method: "card", currency: "cad", amount_paid_cents: 22500, waived_cents: null,
      paid_at: "2026-11-30T15:00:00Z", tax_scope: "payment", bill: null, subtotal_cents: 20000, tax_cents: 2500, tax_date: "2026-11-30",
      tax_registration: "123456789RT0001", tax_lines: [{ label: "hst", rate_milli_pct: 12500, tax_cents: 2500 }],
      appointment_id: APPOINTMENT, appointment_starts_at: "2026-11-30T14:00:00Z", service_name: "Laser, underarms",
      client_id: CLIENT, client_name: "Frozen Client", client_preferred_name: null,
      studio: { name: "Frozen Studio", legal_entity_name: "Frozen Studio Inc.", address: "1 Main St", postcare_contact_email: null,
        owner_email: null, timezone: "America/Toronto" },
    });
    frozen.state = "current";
    try {
      const result = await view("owner");
      if (!result.ok) throw new Error(result.reason);
      expect(result.document.studioDisplayName).toBe("Frozen Studio");
      expect(rowsOf(result)).toMatchObject({
        "Receipt number": "000001", Service: "Laser, underarms", "Appointment date": "November 30, 2026",
        Business: "Frozen Studio Inc., 1 Main St", "HST (12.5%)": "$25.00 CAD", "Tax registration": "123456789RT0001",
      });
      expect(JSON.stringify(result.document)).not.toContain("Renamed service");
    } finally {
      frozen.snapshot = null;
    }
  });

  it("presents a split card payment separately from the persisted original visit bill, even if the bill was later retired", async () => {
    seed({ attempt: {
      amount_cents: 10000,
      appointment_id: APPOINTMENT,
      visit_bill_id: BILL,
      receipt_bill: {
        id: BILL, studio_id: STUDIO, appointment_id: APPOINTMENT, currency: "cad", total_cents: 22500,
        tax_settings_id: TAX_SETTINGS, tax_date: "2026-11-30", subtotal_cents: 20000, tax_cents: 2500,
        superseded_at: "2026-12-01T22:09:00.000Z",
      },
    } });
    const result = await view("owner");
    expect(rowsOf(result)).toMatchObject({
      Amount: "$100.00 CAD", "Original visit total": "$225.00 CAD", "Visit subtotal": "$200.00 CAD", "Visit tax": "$25.00 CAD",
    });
    expect(rowsOf(result)).not.toHaveProperty("Tax");
    expect(result.ok && result.document.taxDisclaimer).toBe("Tax figures apply to the original visit bill as a whole.");
    if (!result.ok) throw new Error(result.reason);
    const { renderReceiptPdf } = await import("@/lib/billing/receipt-pdf");
    const pdfText = (await extractPdfText(await renderReceiptPdf(result.document))).replace(/\s+/g, " ");
    expect(pdfText).toContain("Original visit total: $225.00 CAD");
    expect(pdfText).toContain("Visit tax: $25.00 CAD");
    expect(pdfText).toContain("Tax figures apply to the original visit bill as a whole.");
    expect(h.selects.find((read) => read.table === "payment_charge_attempts")?.cols)
      .toContain("receipt_bill:visit_bills!payment_charge_attempts_visit_bill_id_fkey");
    expect(h.eqs.filter((eq) => eq.table === "sale_tax_lines" && eq.col === "sale_id").map((eq) => eq.val)).toEqual([BILL]);
    expect(h.froms).not.toContain("visit_bills");
  });

  it.each([
    { visit_bill_id: BILL, receipt_bill: null },
    { visit_bill_id: BILL, appointment_id: APPOINTMENT, receipt_bill: {
      id: ATTEMPT, studio_id: STUDIO, appointment_id: APPOINTMENT, currency: "cad", total_cents: 22500,
    } },
    { tax_settings_id: TAX_SETTINGS, tax_date: "2026-11-30", subtotal_cents: 20000, tax_cents: 2501 },
  ])("refuses a mismatched or incomplete tax snapshot (%j)", async (attempt) => {
    seed({ attempt });
    expect(await view("owner")).toEqual({ ok: false, reason: "not_viewable" });
  });
  it("a live receipt shows the card's last four only, and never a Stripe id", async () => {
    h.deploymentLive = true;
    seed({ attempt: { stripe_livemode: true, stripe_payment_intent_id: "pi_live_view_1", stripe_charge_id: "ch_live_view_1" } });
    const r = await view("owner");
    const rows = rowsOf(r);
    expect(rows["Payment method"]).toBe("Card ending in 4242");
    expect(JSON.stringify(r)).not.toMatch(/pi_live_view_1|ch_live_view_1/);
    expect(ledger()).toHaveLength(0);
  });
  it("works when the client has no email address, and still sends nothing", async () => {
    seed({ client: { email: null } });
    const r = await view("owner");
    expect(r.ok).toBe(true);
    expect(rowsOf(r).Amount).toBe("$225.00 CAD");
    expect(h.selects.filter((x) => x.table === "clients").map((x) => x.cols).join(" ")).not.toMatch(/email/);
    expect(ledger()).toHaveLength(0);
    expect(h.writes).toEqual([]);
  });
  it("shows nothing the emailed receipt does not: no client email, no receipt address, no card id", async () => {
    seed({ attempt: { receipt_status: "sent", receipt_email_to: "success+view@harness.local", receipt_sent_at: "2026-11-30T22:10:00.000Z" } });
    const r = await view("owner");
    expect(r.ok).toBe(true);
    const wire = JSON.stringify(r);
    expect(wire).not.toContain("success+view@harness.local");
    expect(wire).not.toContain("cpm-1");
    expect(ledger()).toHaveLength(0);
  });
  it.each([["practitioner"], ["receptionist"], [null]])("refuses a %s viewer before reading anything", async (role) => {
    const r = await view(role);
    expect(r).toEqual({ ok: false, reason: "not_authorized" });
    expect(h.froms).toEqual([]);
    expect(ledger()).toHaveLength(0);
  });
  it("is scoped to the studio and the client: another client's id finds nothing", async () => {
    const r = await view("owner", { clientId: "44444444-4444-4444-8444-444444444444" });
    expect(r).toEqual({ ok: false, reason: "not_found" });
    expect(h.eqs.filter((e) => e.table === "payment_charge_attempts").map((e) => e.col)).toEqual(
      expect.arrayContaining(["id", "studio_id", "client_id"]),
    );
    expect(ledger()).toHaveLength(0);
  });
  it.each([
    ["a charge that did not succeed", { status: "failed" }],
    ["a charge with no PaymentIntent", { stripe_payment_intent_id: null }],
    ["a charge with no charged time", { charged_at: null }],
    ["a row whose mode differs from the deployment", { stripe_livemode: true }],
  ])("has no receipt for %s", async (_label, attempt) => {
    seed({ attempt });
    const r = await view("owner");
    expect(r).toEqual({ ok: false, reason: "not_viewable" });
    expect(ledger()).toHaveLength(0);
    expect(h.writes).toEqual([]);
  });
});

describe("portal receipt download reads only what service_role may read", () => {
  const portalView = async () => (await import("@/lib/billing/payment-receipt-view")).loadPortalReceipt(ATTEMPT);
  const cardSnapshot = async (over: Record<string, unknown> = {}) => {
    const { parseReceiptSnapshot } = await import("@/lib/billing/receipt-snapshot");
    return parseReceiptSnapshot({
      v: "1", source: "charge_attempt", method: "card", currency: "cad", amount_paid_cents: 22500, waived_cents: null,
      paid_at: "2026-11-30T15:00:00Z", tax_scope: "payment", bill: null, subtotal_cents: 20000, tax_cents: 2500, tax_date: "2026-11-30",
      tax_registration: "123456789RT0001", tax_lines: [{ label: "hst", rate_milli_pct: 12500, tax_cents: 2500 }],
      appointment_id: APPOINTMENT, appointment_starts_at: "2026-11-30T14:00:00Z", service_name: "Laser, underarms",
      client_id: CLIENT, client_name: "Frozen Client", client_preferred_name: null,
      studio: { name: "Frozen Studio", legal_entity_name: null, address: null, postcare_contact_email: null, owner_email: null, timezone: "America/Toronto" },
      ...over,
    });
  };
  const noRefund = { refund_status: null, refund_amount_cents: null, stripe_refund_status: null, stripe_refund_id: null, stripe_charge_refund_event_id: null };
  beforeEach(async () => {
    portal.active = true;
    seed({ attempt: noRefund });
    Object.assign(refundRead, { calls: [], data: { refunds: [], under_review: false }, error: null });
    frozen.snapshot = await cardSnapshot();
  });
  afterEach(() => { frozen.snapshot = null; });
  it("shows the client the owner's frozen number, subtotal and named tax", async () => {
    const result = await portalView();
    if (!result.ok) throw new Error(result.reason);
    expect(rowsOf(result)).toMatchObject({
      "Receipt number": "000001", Amount: "$225.00 CAD", Subtotal: "$200.00 CAD", Tax: "$25.00 CAD", "HST (12.5%)": "$25.00 CAD",
    });
    expect(result.document.studioDisplayName).toBe("Frozen Studio");
    expect(refundRead.calls).toEqual([{ fn: "client_card_receipt_refunds", args: { p_studio_id: STUDIO, p_client_id: CLIENT, p_attempt_id: ATTEMPT } }]);
  });
  it("a part payment on a visit bill opens with the frozen bill, never reading visit_bills", async () => {
    seed({ attempt: { ...noRefund, amount_cents: 10000, appointment_id: APPOINTMENT, visit_bill_id: BILL } });
    frozen.snapshot = await cardSnapshot({ amount_paid_cents: 10000, tax_scope: "visit_bill", bill: { id: BILL, total_cents: 22500 } });
    const result = await portalView();
    expect(rowsOf(result)).toMatchObject({
      Amount: "$100.00 CAD", "Original visit total": "$225.00 CAD", "Visit subtotal": "$200.00 CAD", "Visit tax": "$25.00 CAD",
    });
    for (const read of h.selects) expect(read.cols).not.toMatch(/visit_bills/);
  });
  it("shows a refund and what was kept, and says so while a refund is under review", async () => {
    refundRead.data = { refunds: [{ id: "77777777-7777-4777-8777-777777777777", currency: "cad", amount_cents: 5000, status: "succeeded" }], under_review: false };
    expect(rowsOf(await portalView())).toMatchObject({
      "Original card payment": "$225.00 CAD", "Confirmed refunds": "$50.00 CAD", "Net payment": "$175.00 CAD",
    });
    refundRead.data = { refunds: [], under_review: true };
    expect(rowsOf(await portalView())).toMatchObject({ "Refund status": "Refund information is pending or under review." });
  });
  it.each([
    ["the refund read fails", async () => { refundRead.error = { code: "57014" }; }],
    ["the charge is not this client's in SQL", async () => { refundRead.data = null; }],
    ["the frozen receipt belongs to another client", async () => { frozen.snapshot = await cardSnapshot({ client_id: OTHER_CLIENT }); }],
    ["the frozen amount is not the charge's", async () => { frozen.snapshot = await cardSnapshot({ amount_paid_cents: 1, subtotal_cents: null, tax_cents: null, tax_lines: [] }); }],
  ])("is refused when %s", async (_case, arrange) => {
    await arrange();
    expect(await portalView()).toEqual({ ok: false, reason: "not_viewable" });
  });
  it("a card charge with no visit bill opens, and the admin read never embeds visit_bills", async () => {
    const result = await portalView();
    expect(result.ok).toBe(true);
    const attemptReads = h.selects.filter((s) => s.table === "payment_charge_attempts");
    expect(attemptReads.length).toBeGreaterThan(0);
    for (const read of attemptReads) expect(read.cols).not.toMatch(/visit_bills|payment_refunds|payment_refund_reviews/);
    expect(h.eqs.some((e) => e.col === "receipt_bill.studio_id")).toBe(false);
  });
  it("a bill-linked charge fails closed instead of showing a receipt without its bill", async () => {
    seed({ attempt: { appointment_id: APPOINTMENT, visit_bill_id: BILL } });
    expect(await portalView()).toEqual({ ok: false, reason: "not_viewable" });
  });
  it("the owner path still reads the bill through the signed-in client", async () => {
    const { loadPaymentReceiptView } = await import("@/lib/billing/payment-receipt-view");
    await loadPaymentReceiptView({ viewer: { role: "owner" }, studioId: STUDIO, clientId: CLIENT, attemptId: ATTEMPT });
    expect(h.selects.some((s) => s.table === "payment_charge_attempts" && /visit_bills/.test(s.cols))).toBe(true);
  });
  it("without a portal session nothing is read", async () => {
    portal.active = false;
    expect(await portalView()).toEqual({ ok: false, reason: "not_authorized" });
    expect(h.froms).toEqual([]);
  });
});
