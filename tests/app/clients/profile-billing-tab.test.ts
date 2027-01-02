import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const loadOwnerClientStatement = vi.fn();
vi.mock("@/lib/finance/owner-client-statement", () => ({ loadOwnerClientStatement }));
vi.mock("next/link", () => ({
  default: (p: { href: string; className?: string; children?: unknown }) =>
    createElement("a", { href: p.href, className: p.className }, p.children as never),
  useLinkStatus: () => ({ pending: false }),
}));
vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ children, ...rest }: Record<string, unknown> & { children: unknown }) =>
    createElement("a", { href: rest.href, className: rest.className }, children as never),
}));
vi.mock("@/components/pending-button", () => ({
  PendingButton: ({ children, ...rest }: Record<string, unknown> & { children: unknown }) =>
    createElement("button", { "aria-label": rest["aria-label"] }, children as never),
}));
vi.mock("@/components/add-pricing-form", () => ({
  AddPricingForm: () => createElement("form", { "data-testid": "add-pricing-form" }),
}));

const { loadBillingTabView, billingViewFromStatement } = await import("@/app/(app)/clients/[id]/_profile/tabs/billing-data");
const { BillingTab } = await import("@/app/(app)/clients/[id]/_profile/tabs/BillingTab");

const fmt = (c: number) => `$${(c / 100).toFixed(2)}`;
const visit = (id: string, date: string, cents: number | null, state: "paid" | "unknown" | "no_charge", kind = "collected_card_session") => ({
  appointmentId: id,
  localDate: date,
  localTime: "10:00",
  startsAt: `${date}T15:00:00Z`,
  serviceName: "Electrolysis",
  scheduledMinutes: 30,
  practitionerId: null,
  practitionerName: null,
  fee: { state: "recorded", cents: 9000, source: "settlement_quote" },
  state,
  reasons: [],
  flags: [],
  paidCents: cents ?? 0,
  refundedCents: 0,
  waivedCents: 0,
  owedCents: null,
  lines: cents === null ? [] : [{ kind, cents, source: "settlement" }],
});
const doc = {
  studioId: "st",
  identity: { studioName: "Synthetic", legalEntityName: null, address: null, contactEmail: null },
  client: { id: "c1", name: "Legal Name Should Not Render" },
  scope: { kind: "full_history" },
  currency: "CAD",
  preparedOn: "2026-12-12",
  attribution: "",
  visits: [
    visit("a1", "2026-12-02", 6500, "paid"),
    visit("a2", "2026-12-11", 9000, "paid"),
    visit("a3", "2026-12-09", 5000, "paid", "collected_cash"),
  ],
  feeItems: [
    {
      appointmentId: "a4",
      localDate: "2026-12-05",
      startsAt: "2026-12-05T15:00:00Z",
      reason: "no_show_fee",
      fee: { state: "recorded", cents: 2500, source: "card_attempt" },
      state: "unconfirmed",
      paidCents: 0,
      refundedCents: 0,
      waivedCents: 0,
      lines: [],
    },
  ],
  notCompleted: [],
  totals: {
    visitCount: 3,
    paidCents: 20500,
    treatmentPaidCents: 20500,
    feePaidCents: 0,
    refundedCents: 0,
    waivedCents: 0,
    originalPaidCents: 20500,
    recordedFeeCents: 0,
    feeTotalComplete: true,
    byState: { paid: 3, unknown: 0, confirmed_unpaid: 0, adjusted: 0, no_charge: 0 },
  },
  awaiting: [],
  balanceDue: { kind: "established", cents: 0 },
} as never;

const owner = { id: "p1", role: "owner" } as never;
const practitioner = { id: "p2", role: "practitioner" } as never;
const studio = { id: "st", name: "Synthetic", timezone: "America/Toronto" } as never;

beforeEach(() => {
  loadOwnerClientStatement.mockReset();
  loadOwnerClientStatement.mockResolvedValue({ ok: true, document: doc, currency: "CAD" });
});

describe("billing tab data is loaded on the server for owners only", () => {
  it("never calls the statement loader for a non-owner, on any tab including billing, and returns no rows", async () => {
    for (const tab of ["overview", "sessions", "photos", "health", "messages", "notes", "billing"] as const) {
      expect(await loadBillingTabView({ activeTab: tab, practitioner, studio, clientId: "c1", now: new Date() })).toBeNull();
    }
    expect(loadOwnerClientStatement).not.toHaveBeenCalled();
  });

  it("never calls it for an owner on another tab", async () => {
    for (const tab of ["overview", "sessions", "photos", "health", "messages", "notes"] as const) {
      expect(await loadBillingTabView({ activeTab: tab, practitioner: owner, studio, clientId: "c1", now: new Date() })).toBeNull();
    }
    expect(loadOwnerClientStatement).not.toHaveBeenCalled();
  });

  it("reads the full-history statement for an owner on Billing", async () => {
    const view = await loadBillingTabView({ activeTab: "billing", practitioner: owner, studio, clientId: "c1", now: new Date() });
    expect(loadOwnerClientStatement).toHaveBeenCalledTimes(1);
    expect(loadOwnerClientStatement.mock.calls[0]![0]).toMatchObject({ clientId: "c1", viewParam: "history" });
    expect(view && view.ok && view.rows.length).toBe(4);
  });

  it("shows the statement's refusal copy rather than any figure when the read fails", async () => {
    loadOwnerClientStatement.mockResolvedValue({ ok: false, refusal: "unavailable", reason: "read_failed" });
    const view = await loadBillingTabView({ activeTab: "billing", practitioner: owner, studio, clientId: "c1", now: new Date() });
    expect(view).toEqual({ ok: false, message: expect.stringContaining("could not be read") });
  });

  it("page.tsx reaches billing data only through this loader", () => {
    const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
    expect(page).toContain("loadBillingTabView({ activeTab, practitioner, studio, clientId: client.id");
    expect(page).not.toContain("loadOwnerClientStatement");
    expect(page).not.toContain("loadClientStatementRead");
  });
});

describe("statement presentation", () => {
  it("uses the statement's totals, lists visits and fee items newest first", () => {
    const view = billingViewFromStatement(doc, fmt);
    expect([view.netCollected, view.grossCollected, view.refunded]).toEqual(["$205.00", "$205.00", "$0.00"]);
    expect(view).not.toHaveProperty("totalPaid");
    expect(view.outstanding).toBe("$0.00");
    expect(view.paymentsRecorded).toBe(3);
    expect(view.rows.map((r) => [r.dateLabel, r.title, r.method, r.status, r.amount])).toEqual([
      ["Dec 11, 2026", "Electrolysis · 30 min", "Card", "Paid", "$90.00"],
      ["Dec 9, 2026", "Electrolysis · 30 min", "Cash", "Paid", "$50.00"],
      ["Dec 5, 2026", "No-show fee", "None", "Payment not confirmed", null],
      ["Dec 2, 2026", "Electrolysis · 30 min", "Card", "Paid", "$65.00"],
    ]);
  });

  it("says Not established instead of a number when the balance is not established", () => {
    const view = billingViewFromStatement({ ...(doc as object), balanceDue: { kind: "not_established", because: "unknown_visits" } } as never, fmt);
    expect(view.outstanding).toBe("Not established");
    expect(view.outstandingEstablished).toBe(false);
  });
});

const props = (over: Record<string, unknown> = {}) => ({
  clientId: "c1",
  clientName: "Alma",
  billing: billingViewFromStatement(doc, fmt),
  activeCard: null,
  consentTemplates: [],
  latestSignatures: [],
  cardSetupKeyOk: true,
  pricing: [],
  today: "2026-12-12",
  canEditPricing: true,
  deletePricingAction: async () => {},
  addPricingAction: (async () => ({ ok: true })) as never,
  ...over,
});
const render = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(BillingTab, props(over) as never));

describe("the Billing tab matches the reference layout", () => {
  it("has a tab heading with a primary View statement action", () => {
    const out = render();
    const top = out.split('data-testid="profile-tab-top"')[1]!.split('data-testid="billing-metrics"')[0]!;
    expect(top).toContain(">Billing</h2>");
    expect(top).toContain("Client payments, pricing and statements.");
    expect(top).toContain('href="/financials/statements/c1?view=history"');
    expect(top).toContain(">View statement<");
  });

  it("shows the three metrics in order before the split", () => {
    const out = render();
    const metrics = out.split('data-testid="billing-metrics"')[1]!.split('data-testid="profile-tab-split"')[0]!;
    const labels = [...metrics.matchAll(/uppercase[^>]*>([^<]+)</g)].map((m) => m[1]);
    expect(labels).toEqual(["Net collected", "Outstanding", "Payments recorded"]);
    expect(metrics).toContain("$205.00");
    expect(metrics).toContain(">3<");
  });

  it("PD-P17-01: Net collected is the primary figure, with Gross collected and Refunded beside it", () => {
    const out = render({ billing: { ...billingViewFromStatement(doc, fmt), netCollected: "$70.00", grossCollected: "$100.00", refunded: "$30.00" } });
    const net = out.split('data-testid="billing-net-collected"')[1]!.split('data-testid="billing-outstanding"')[0]!;
    expect(net).toMatch(/<strong[^>]*>\$70\.00<\/strong>/);
    expect(net).toMatch(/data-testid="billing-collected-breakdown"[^>]*>Gross collected \$100\.00 · Refunded \$30\.00<\/span>/);
    expect(out).not.toContain("billing-total-paid");
  });

  it("puts the payment table in the main column and payment method then pricing in the aside", () => {
    const out = render();
    const [main, aside] = out.split('data-testid="profile-tab-split"')[1]!.split("<aside");
    expect(main).toContain("Payment history");
    expect(main).toMatch(/<th scope="col"[^>]*>Date \/ treatment<\/th>.*Method.*Status.*Amount/s);
    expect((main!.match(/data-testid="billing-row"/g) ?? []).length).toBe(4);
    expect(aside!.indexOf("Payment method")).toBeLessThan(aside!.indexOf("Pricing"));
    expect(aside).toContain("No custom pricing. Studio defaults apply.");
    expect(aside).toContain("Add pricing");
  });

  it("warns under the prices when one service has two prices from the same date, and not for a later price", () => {
    const price = (id: string, effective_from: string, price_cents: number) => ({ id, service_name: "Electrolysis", effective_from, price_cents, notes: null });
    const warning = "Electrolysis has more than one price from the same date (";
    expect(render({ pricing: [price("p1", "2026-12-01", 9000), price("p2", "2026-12-01", 7000)] })).toContain(warning);
    expect(render({ pricing: [price("p1", "2026-12-01", 9000), price("p2", "2026-12-02", 7000)] })).not.toContain(warning);
    expect(render({ pricing: [price("p1", "2026-12-20", 9000), price("p2", "2026-12-20", 7000)] })).not.toContain(warning);
  });

  it("never renders the statement's own client name", () => {
    expect(render()).not.toContain("Legal Name Should Not Render");
  });

  it("shows an empty state when nothing is recorded, and hides pricing edits for non-editors", () => {
    const out = render({ billing: { ...billingViewFromStatement(doc, fmt), rows: [] }, canEditPricing: false });
    expect(out).toContain("No payments recorded");
    expect(out).not.toContain("Add pricing");
  });
});

describe("a payment on an upcoming booking is never presented as no payment (Codex 4901334973)", () => {
  const empty = { ...(doc as object), visits: [], feeItems: [], totals: { ...(doc as { totals: object }).totals, visitCount: 0, paidCents: 0, treatmentPaidCents: 0, originalPaidCents: 0, byState: { paid: 0, unknown: 0, confirmed_unpaid: 0, adjusted: 0, no_charge: 0 } } } as never;

  it("the loader carries the statement's upcoming-booking count into the view", async () => {
    loadOwnerClientStatement.mockResolvedValue({ ok: true, document: empty, currency: "CAD", offDocumentWithMoney: 1 });
    const view = await loadBillingTabView({ activeTab: "billing", practitioner: owner, studio, clientId: "c1", now: new Date() });
    expect(view).toMatchObject({ ok: true, offDocumentNotice: "1 upcoming booking has a payment recorded. It joins these totals after the visit." });
  });

  it("the tab shows the notice beside the metrics and in place of the empty state, and says the totals leave it out", () => {
    const out = render({ billing: billingViewFromStatement(empty, fmt, 2) });
    const notice = out.split('data-testid="billing-off-document-notice"')[1]!.split("</p>")[0]!;
    expect(notice).toContain("2 upcoming bookings have payments recorded. They join these totals after the visits.");
    expect(out.indexOf('data-testid="billing-off-document-notice"')).toBeLessThan(out.indexOf('data-testid="profile-tab-split"'));
    expect(out).not.toContain("No payments recorded");
    expect(out).toContain("No completed visit has a payment yet");
  });

  it("says nothing extra when no upcoming booking has money", () => {
    const out = render({ billing: billingViewFromStatement(empty, fmt) });
    expect(out).not.toContain("billing-off-document-notice");
    expect(out).toContain("No payments recorded");
  });
});

describe("a partly paid visit reads Part paid, never Not paid", () => {
  it("labels a visit with money collected but still owing as Part paid, in the appointment row's words", () => {
    const part = { ...visit("p1", "2026-12-10", 8000, "confirmed_unpaid" as never, "collected_e_transfer"), fee: { state: "recorded", cents: 12000, source: "settlement_quote" }, owedCents: 4000 };
    const none = { ...visit("p2", "2026-12-08", null, "confirmed_unpaid" as never), owedCents: 9000 };
    const view = billingViewFromStatement({ ...(doc as object), visits: [part, none], feeItems: [] } as never, fmt);
    const byKey = new Map(view.rows.map((r) => [r.key, r]));
    expect(byKey.get("v:p1")).toMatchObject({ status: "Part paid", method: "E-transfer", amount: "$80.00", tone: "warning" });
    expect(byKey.get("v:p2")).toMatchObject({ status: "Not paid" });
  });
});

describe("a fully refunded payment stays a recorded payment (Codex 4901505065)", () => {
  it("counts the refunded card payment, keeps its method and its amount, and agrees with Gross collected, Refunded and Net collected", async () => {
    const { buildStatementDocument } = await import("@/lib/finance/statement-document");
    const r = buildStatementDocument({
      studioId: "s", identity: { studioName: "S", legalEntityName: null, address: null, contactEmail: null }, client: { id: "c", name: "C" },
      scope: { kind: "full_history" }, currency: "cad", preparedOn: "2026-11-19",
      visits: [{ appointmentId: "a1", clientId: "c", startsAt: "2026-11-03T15:00:00Z", localDate: "2026-11-03", localTime: "10:00", serviceName: "Electrolysis", scheduledMinutes: 60, practitionerId: null, practitionerName: null, eligibility: "treatment", feeCandidates: [{ source: "settlement_quote", cents: 10000 }], lines: [{ kind: "refunded_card_session", cents: 10000 }] }],
    } as never);
    if (!r.ok) throw new Error(r.error);
    const view = billingViewFromStatement(r.document, fmt);
    expect([view.netCollected, view.grossCollected, view.refunded]).toEqual(["$0.00", "$100.00", "$100.00"]);
    expect(view.paymentsRecorded).toBe(1);
    expect(view.rows[0]).toMatchObject({ method: "Card", amount: "$100.00" });
  });
});
