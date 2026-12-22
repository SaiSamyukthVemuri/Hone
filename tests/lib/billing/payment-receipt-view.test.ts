import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractPdfText } from "./helpers/pdf-text";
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
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => receiptDatabase("admin") }));
const portal = vi.hoisted(() => ({ active: true }));
vi.mock("@/lib/portal/session", () => ({
  requirePortalSessionForAction: async () => portal.active
    ? { ok: true, session: { studioId: "11111111-1111-4111-8111-111111111111", clientId: "22222222-2222-4222-8222-222222222222" } }
    : { ok: false, code: "session_expired", error: "expired" },
}));
vi.mock("@/lib/portal/queries", () => ({ getPortalIdentity: async () => ({ id: "22222222-2222-4222-8222-222222222222" }) }));

function receiptDatabase(realm: "signed-in" | "admin") {
  return {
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
      Studio: "Maple Test Studio",
      Client: "Avery Tremblay",
      Reason: "Session payment",
      Amount: "$225.00 CAD",
      Charged: "2026-11-30 22:09 UTC",
      PaymentIntent: "pi_test_view_1",
      Charge: "ch_test_view_1",
    });
    expect(ledger()).toHaveLength(0);
    expect(h.writes).toEqual([]);
    const { sendPaymentChargeReceipt } = await import("@/lib/billing/payment-receipt");
    const sent = await sendPaymentChargeReceipt({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p-owner" });
    expect(sent).toMatchObject({ ok: true, status: "sent" });
    const lines = ledger();
    expect(lines).toHaveLength(1);
    expect(lines[0].to).toBe("success+view@harness.local");
  });
  it("is the same document the email is built from (one renderer)", async () => {
    const r = await view("owner");
    const { toReceiptFacts, renderReceiptEmail } = await import("@/lib/email/templates/payment-receipt");
    const { buildReceiptDocument } = await import("@/lib/billing/receipt-document");
    const email = renderReceiptEmail(buildReceiptDocument({
      ...toReceiptFacts({
        studioName: "Maple Test Studio", studioContactEmail: "owner@harness.local", clientName: "Avery Tremblay",
        chargeReasonLabel: "Session payment", amountCents: 22500, currencyCode: "cad",
        chargedAt: new Date("2026-11-30T22:09:00.000Z"), stripePaymentIntentId: "pi_test_view_1",
        stripeChargeId: "ch_test_view_1", last4: "4242", livemode: false,
      }),
      documentClientName: "Avery Tremblay",
    }));
    if (!r.ok) throw new Error(r.reason);
    expect(email.subject).toBe(r.document.subject);
    for (const row of r.document.detailRows) expect(email.text).toContain(`${row.label}: ${row.value}`);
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

  it("uses the charge's stored tax amount and currency for the owner view without adding it to email copy", async () => {
    const snapshot = { tax_settings_id: TAX_SETTINGS, tax_date: "2026-11-30", subtotal_cents: 20000, tax_cents: 2500 };
    seed({ attempt: { ...snapshot, currency: "usd", visit_bill_id: null } });
    const result = await view("owner");
    const rows = rowsOf(result);
    expect(rows).toMatchObject({ Amount: "$225.00 USD", Subtotal: "$200.00 USD", Tax: "$25.00 USD" });
    expect(result.ok && result.document.taxDisclaimer).toContain("original charge record");
    const { buildPaymentReceiptEmail } = await import("@/lib/email/templates/payment-receipt");
    const email = buildPaymentReceiptEmail({
      studioName: "Maple Test Studio", studioContactEmail: "owner@harness.local", clientName: "Avery Tremblay",
      chargeReasonLabel: "Session payment", amountCents: 22500, currencyCode: "usd",
      chargedAt: new Date("2026-11-30T22:09:00.000Z"), stripePaymentIntentId: "pi_test_view_1",
      stripeChargeId: "ch_test_view_1", last4: "4242", livemode: false,
    });
    expect(email.text).toContain("$225.00 USD");
    expect(email.text).not.toContain("Tax: $25.00 USD");
    expect(email.text).not.toContain("Subtotal");
    expect(ledger()).toHaveLength(0);
    expect(h.writes).toEqual([]);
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
    expect(h.froms).not.toContain("sale_tax_lines");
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
  beforeEach(() => { portal.active = true; });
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
