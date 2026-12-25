import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_ID, SCENARIO_NOW, PART_PAID_SCENARIOS, SCENARIOS, STUDIO, fakeSupabase, scenarioRows, type Rows, type Scenario } from "./fixtures/recorded-tax-scenarios";

const db = vi.hoisted(() => ({ rows: {} as Rows, queried: [] as string[] }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/financials/statements/c1", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: Record<string, unknown>) => createElement("a", { href: String(href), ...rest }, children as never),
  useLinkStatus: () => ({ pending: false }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(db) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => fakeSupabase(db) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: "CA", currency: "cad" } }) }));

const { readAppointmentsKeyset, readMoneyForAppointments } = await import("@/lib/finance/statement-money-read");
const { assembleClientInputs } = await import("@/lib/finance/statement-document-assemble");
const { buildStatementDocument } = await import("@/lib/finance/statement-document");
const { statementCsv, statementCsvLines } = await import("@/lib/finance/statement-csv");
const { formatStatementMoney } = await import("@/lib/finance/statement-money");
const { loadUnpaidAttention } = await import("@/lib/dashboard/unpaid-attention");
const { ClientStatementView } = await import("@/app/(app)/financials/statements/client-statement-view");
const { StatementPrintView } = await import("@/app/(app)/financials/statements/statement-print-view");
const { billingViewFromStatement } = await import("@/app/(app)/clients/[id]/_profile/tabs/billing-data");

const fmt = (c: number) => formatStatementMoney(c, "cad");

async function statement() {
  const supabase = fakeSupabase(db) as never;
  const appts = await readAppointmentsKeyset(supabase, STUDIO.id, { clientId: CLIENT_ID });
  if (!appts.ok) throw new Error(appts.reason);
  const money = await readMoneyForAppointments(supabase, STUDIO.id, appts.rows.map((a) => a.id));
  if (!money.ok) throw new Error("money read failed");
  const { visits, feeItems } = assembleClientInputs({
    ...money, studioCurrency: "cad", timezone: STUDIO.timezone, nowIso: SCENARIO_NOW.toISOString(), appointments: appts.rows, serviceNames: new Map([["svc", "Facial"]]), practitionerNames: new Map(),
  });
  const built = buildStatementDocument({
    studioId: STUDIO.id, identity: { studioName: "Synthetic", legalEntityName: null, address: null, contactEmail: null }, client: { id: CLIENT_ID, name: "Synthetic Client" },
    scope: { kind: "full_history" }, currency: "cad", preparedOn: "2026-11-04", visits, feeItems,
  });
  if (!built.ok) throw new Error(built.error);
  return built.document;
}

async function dashboardOwed(): Promise<Scenario["owed"]> {
  const r = await loadUnpaidAttention({ studioId: STUDIO.id, studioTimezone: STUDIO.timezone, viewerIsOwner: true, now: SCENARIO_NOW, windowDays: null });
  if (!r.ok) throw new Error("dashboard read failed");
  if (r.unlisted > 0) return "not_established";
  const balance = r.items[0]?.balance;
  return balance?.kind === "owed" ? balance.outstandingCents : 0;
}

beforeEach(() => {
  db.rows = {};
  db.queried = [];
});

describe("one balance for a visit, from the tax recorded with it", () => {
  it.each([...SCENARIOS, ...PART_PAID_SCENARIOS])("$name", async (s) => {
    db.rows = scenarioRows(s);
    const doc = await statement();
    const owed = doc.balanceDue.kind === "established" ? doc.balanceDue.cents : "not_established";
    expect({ statement: owed, dashboard: await dashboardOwed() }).toEqual({ statement: s.owed, dashboard: s.owed });

    const page = renderToStaticMarkup(createElement(ClientStatementView, { document: doc, month: "2026-10", monthLabel: "October 2026", maxMonth: "2026-11", view: "history", notice: null, offDocumentWithMoney: 0, format: fmt } as never));
    const print = renderToStaticMarkup(createElement(StatementPrintView, { document: doc, offDocumentWithMoney: 0, backHref: "/back", format: fmt }));
    const billing = billingViewFromStatement(doc, fmt);
    const balance = typeof s.owed === "number" ? `Remaining balance ${fmt(s.owed)}` : "Remaining balance is not shown yet.";
    const csv = { legacy: statementCsvLines(doc), v2: statementCsvLines(doc, 0, "v2") };
    expect(page).toContain(balance);
    expect(print).toContain(balance);
    expect(billing.outstanding).toBe(typeof s.owed === "number" ? fmt(s.owed) : "Not established");
    expect(billing.outstandingTax).toBe(s.tax);
    for (const rows of [csv.legacy, csv.v2]) {
      const head = rows.findIndex((r) => r[0] === "row_type");
      expect(rows[head + 1][rows[head].indexOf("owed")]).toBe(typeof s.owed === "number" && s.owed > 0 ? (s.owed / 100).toFixed(2) : "");
      expect(rows.find((r) => r[0] === "Balance")?.[1]).toContain(typeof s.owed === "number" ? `Balance due ${(s.owed / 100).toFixed(2)}` : "not shown yet");
    }
    expect(csv.v2.find((r) => r[0] === "Balance breakdown")?.[1] ?? null).toBe(s.tax?.replaceAll("$", "") ?? null);
    for (const out of [page, print]) {
      if (s.tax) expect(out).toContain(s.tax);
      else expect(out).not.toMatch(/less \$|data-testid="statement-balance-tax"/);
    }

    const head = csv.v2.findIndex((r) => r[0] === "row_type");
    expect(csv.v2[head + 1][csv.v2[head].indexOf("state")] === "Part paid").toBe(Boolean(s.part));
    for (const out of [page, print]) {
      if (s.part) expect(out).toContain(s.part.text);
      expect(out.includes(">Part paid<")).toBe(Boolean(s.part));
      expect(out.replaceAll(balance, "").includes("Remaining balance"), "a visit row names a balance only when it has one").toBe(typeof s.owed === "number" && s.owed > 0);
      if (s.owed === "not_established") expect(out).toContain("Payment not confirmed");
    }
    expect(doc.totals.paidCents).toBe(s.collected);

    expect(db.queried.filter((t) => t.startsWith("studio_tax"))).toEqual([]);
  });

  it("an amount with no recorded tax is unchanged and says nothing about tax", async () => {
    db.rows = scenarioRows(SCENARIOS.find((s) => s.name.startsWith("a historical visit"))!);
    const doc = await statement();
    expect(doc.visits[0].fee).toEqual({ state: "recorded", cents: 10000, source: "settlement_quote" });
    expect(statementCsv(doc, 0, "v2")).toContain(",100.00,CAD,,,\n");
  });

  it("a taxed visit's CSV row carries the service subtotal, the tax and each named tax", async () => {
    db.rows = scenarioRows(SCENARIOS.find((s) => s.name === "two named taxes")!);
    expect(statementCsv(await statement(), 0, "v2")).toContain(",114.98,CAD,100.00,14.98,GST 5.00 + QST 9.98\n");
  });

  it("the Studio statement compares a payment with the price plus its recorded tax, so $105.00 of $113.00 is not Paid", async () => {
    db.rows = scenarioRows(SCENARIOS.find((s) => s.name.startsWith("paid the pre-tax price"))!);
    const { loadStatementView } = await import("@/lib/finance/statement-read");
    const { studioVisitStatus } = await import("@/lib/finance/statement-methods");
    const v = await loadStatementView({ role: "owner" }, STUDIO, "2026-10", "cad", fakeSupabase(db) as never);
    if (v.access !== "granted" || !v.ok) throw new Error("expected a granted view");
    expect(v.settlementQuotes).toEqual({ a1: 11300 });
    expect(v.visitBalances.a1).toMatchObject({ kind: "part", partPaid: { totalCents: 11300, paidCents: 10500, owedCents: 800 } });
    expect(studioVisitStatus(v.statement.visits[0].lines, v.settlementQuotes.a1).label).toBe("Payment not confirmed");
  });

  it("a failed read of the recorded tax fails the statement read, never a balance without the tax", async () => {
    db.rows = scenarioRows(SCENARIOS[0]);
    const base = fakeSupabase(db);
    const failing = { from: (t: string) => (t === "sale_tax_lines" ? { select: () => failing.from(t), eq: () => failing.from(t), in: () => failing.from(t), order: async () => ({ data: null, error: { code: "XX000" } }) } : base.from(t)) } as never as { from: (t: string) => never };
    expect(await readMoneyForAppointments(failing as never, STUDIO.id, ["a1"])).toEqual({ ok: false });
  });
});

describe("a visit row says what is known about its payment", () => {
  const card = (over: Record<string, unknown>) => ({
    id: "p1", created_at: "2026-10-01T16:00:00Z", studio_id: "s1", charge_reason: "session_payment", session_id: "ss1", appointment_id: "a1", visit_bill_id: null, status: "succeeded",
    amount_cents: 10000, currency: "cad", refund_status: "succeeded", refund_amount_cents: 10000, stripe_refund_status: "succeeded", stripe_refund_id: "re_1", stripe_charge_refund_event_id: "evt_1",
    stripe_livemode: true, stripe_payment_intent_id: "pi_1", ...over,
  });
  const rowOf = async (rows: Rows) => {
    db.rows = scenarioRows({ rows } as Scenario);
    const doc = await statement();
    const [row] = billingViewFromStatement(doc, fmt).rows;
    const page = renderToStaticMarkup(createElement(ClientStatementView, { document: doc, month: "2026-10", monthLabel: "October 2026", maxMonth: "2026-11", view: "history", notice: null, offDocumentWithMoney: 0, format: fmt } as never));
    const print = renderToStaticMarkup(createElement(StatementPrintView, { document: doc, offDocumentWithMoney: 0, backHref: "/back", format: fmt }));
    return { row, page, print };
  };

  it.each([
    ["a card payment refunded in full", { payment_charge_attempts: [card({})] }, "Refunded"],
    ["a service with no price and no payment", { services: [{ id: "svc", studio_id: "s1", name: "Facial", price_cents: null }] }, "No payment recorded"],
    ["a priced service never paid", {}, "No payment recorded"],
  ] as Array<[string, Rows, string]>)("%s never reads Payment not confirmed", async (_name, rows, label) => {
    const { row, page, print } = await rowOf(rows);
    expect(row.status).toBe(label);
    for (const out of [page, print]) {
      expect(out).toContain(`>${label}<`);
      expect(out).not.toContain("Payment not confirmed");
    }
    if (label === "No payment recorded") expect(print.split(">No payment recorded<").length - 1).toBe(1);
  });

  it("money still waiting keeps Payment not confirmed", async () => {
    const { row } = await rowOf({ payment_charge_attempts: [card({ status: "pending_stripe", refund_status: null, refund_amount_cents: null, stripe_refund_status: null, stripe_refund_id: null, stripe_charge_refund_event_id: null })] });
    expect(row.status).toBe("Payment not confirmed");
  });

  it("a visit covered only by an unconfirmed transfer shows the balance and the unconfirmed amount apart", async () => {
    const { row, page, print } = await rowOf(PART_PAID_SCENARIOS.find((s) => s.name.startsWith("only an unconfirmed"))!.rows);
    expect(row).toMatchObject({ status: "Not paid", balance: "Remaining balance $113.00 · Payment not confirmed $113.00" });
    for (const out of [page, print]) expect(out).toContain("Remaining balance $113.00 · Payment not confirmed $113.00");
  });
});
