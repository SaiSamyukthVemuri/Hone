import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: Record<string, unknown>) => createElement("a", { href: String(href), ...rest }, children as never),
  useLinkStatus: () => ({ pending: false }),
}));
import { ClientStatementView } from "@/app/(app)/financials/statements/client-statement-view";
import { buildStatementDocument } from "@/lib/finance/statement-document";
import { methodBreakdown } from "@/lib/finance/statement-methods";
import { VISIT_STATE_LABEL } from "@/lib/finance/statement-screen";
const ROOT = path.resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
const fmt = (c: number) => "$" + (c / 100).toFixed(2);
const visit = (over = {}) => ({
  appointmentId: "a1", clientId: "c1", startsAt: "2026-11-03T15:00:00Z", localDate: "2026-11-03", localTime: "10:00", serviceName: "Service A", scheduledMinutes: 60,
  practitionerId: "p1", practitionerName: "Practitioner One", eligibility: "treatment", feeCandidates: [{ source: "settlement_quote", cents: 6000 }],
  lines: [{ kind: "collected_card_session", cents: 6000, source: "card" }], ...over,
});
const docFor = (visits: unknown[], extra: Record<string, unknown> = {}) => {
  const r = buildStatementDocument({
    studioId: "s1",
    identity: { studioName: "Studio One", legalEntityName: null, address: null, contactEmail: null },
    client: { id: "c1", name: "Ada Lovelace" },
    scope: { kind: "month", month: "2026-11" },
    currency: "cad",
    preparedOn: "2026-11-19",
    visits,
    ...extra,
  } as never);
  if (!r.ok) throw new Error(r.error);
  return r.document;
};
const props = (document: ReturnType<typeof docFor>, over = {}) => ({ document, month: "2026-11" as const, monthLabel: "November 2026", maxMonth: "2026-11" as const, view: "month" as const, notice: null, offDocumentWithMoney: 0, format: fmt, ...over });
const html = (d: ReturnType<typeof docFor>, over = {}) => renderToStaticMarkup(createElement(ClientStatementView, props(d, over) as never));
const split = visit({ appointmentId: "a9", localDate: "2026-11-05", lines: [{ kind: "collected_card_session", cents: 4000, source: "card" }, { kind: "collected_e_transfer", cents: 2000, source: "settlement" }] });
describe("the payment-method breakdown adds no rule: it regroups the lines and must equal the total", () => {
  it("groups collected lines by method, under the labels the screen already uses, summing to total paid", () => {
    const d = docFor([visit(), split]);
    const m = methodBreakdown(d)!;
    expect(m.map((x) => [x.kind, x.cents])).toEqual([["collected_card_session", 10000], ["collected_e_transfer", 2000]]);
    expect(m.reduce((n, x) => n + x.cents, 0)).toBe(d.totals.paidCents);
    expect(m[0].label).toBe("Card (Hone-verified): session payments");
  });
  it("includes collected money on a fee item (a no-show or cancellation fee), not only on visits", () => {
    const noShow = { appointmentId: "f1", clientId: "c1", localDate: "2026-11-06", startsAt: "2026-11-06T15:00:00Z", reason: "no_show_fee", feeCandidates: [{ source: "settlement_quote", cents: 2500 }], lines: [{ kind: "collected_card_fee", cents: 2500, source: "card" }] };
    const d = docFor([visit()], { feeItems: [noShow] });
    expect(d.totals.paidCents).toBe(8500);
    const m = methodBreakdown(d)!;
    expect(m.map((x) => [x.kind, x.cents])).toEqual([["collected_card_session", 6000], ["collected_card_fee", 2500]]);
    expect(m.reduce((n, x) => n + x.cents, 0)).toBe(d.totals.paidCents);
  });
  it("never counts a refunded line as money collected: a visit carrying a refunded line leaves the breakdown at the collected groups only", () => {
    const refunded = visit({ appointmentId: "a7", localDate: "2026-11-07", lines: [{ kind: "refunded_card_session", cents: 6000, source: "card" }] });
    const d = docFor([visit(), refunded]);
    expect(d.totals.paidCents).toBe(6000);
    expect(methodBreakdown(d)!.map((x) => [x.kind, x.cents])).toEqual([["collected_card_session", 6000]]);
  });
  it("ties gross to the original methods even across a full refund, a partial refund and a refunded fee", () => {
    const refunded = visit({ appointmentId: "a7", lines: [{ kind: "refunded_card_session", cents: 6000, source: "card" }] });
    const partial = visit({ appointmentId: "a8", lines: [{ kind: "collected_cash", cents: 6000, source: "settlement" }, { kind: "refunded_partial", cents: 1500, source: "settlement" }] });
    const waived = visit({ appointmentId: "a11", lines: [{ kind: "waived", cents: 6000, source: "settlement" }] });
    const fee = { appointmentId: "f1", clientId: "c1", localDate: "2026-11-06", startsAt: "2026-11-06T15:00:00Z", reason: "no_show_fee", feeCandidates: [{ source: "settlement_quote", cents: 2500 }], lines: [{ kind: "refunded_card_fee", cents: 2500, source: "card" }] };
    const d = docFor([refunded, partial, waived], { feeItems: [fee] });
    expect(methodBreakdown(d, "gross")!.map((m) => [m.kind, m.cents])).toEqual([["collected_card_session", 6000], ["collected_card_fee", 2500], ["collected_cash", 6000]]);
    const out = html(d);
    expect(out).toContain("Gross collected $145.00 · Refunds $100.00 · Net collected $45.00");
    expect(out).toContain("Collected by method (gross)");
    expect(out).toMatch(/<span>Card<\/span><span[^>]*>\$60\.00<\/span>/);
    expect(out).toMatch(/<span>Card fees<\/span><span[^>]*>\$25\.00<\/span>/);
    expect(out).not.toContain("NaN%");
    expect(out).not.toContain("Infinity%");
    d.totals.originalPaidCents += 1;
    expect(methodBreakdown(d, "gross")).toBeNull();
  });
  it("is null when nothing was collected, and null whenever the groups do not add up to the total (never a figure beside a different total)", () => {
    expect(methodBreakdown(docFor([visit({ lines: [], feeCandidates: [] })]))).toBeNull();
    const d = docFor([visit()]);
    d.totals.paidCents += 1;
    expect(methodBreakdown(d)).toBeNull();
  });
  it("is a pure read of the document: no I/O, clock or request", () => {
    const src = read("lib/finance/statement-methods.ts").replace(/\/\/.*$/gm, "");
    expect([...src.matchAll(/from "([^"]+)"/g)].map((m) => m[1]).sort()).toEqual(["@/lib/billing/visit-money", "@/lib/finance/statement", "@/lib/finance/statement-copy", "@/lib/finance/statement-document"]);
    expect(src).not.toMatch(/Date\.now|new Date|fetch\(|process\.env|supabase/);
  });
});
describe("the client statement, restyled", () => {
  it("shows a prominent total, the summary sentence naming each figure, the visit count and the method list", () => {
    const out = html(docFor([visit(), split]));
    expect(out).toMatch(/aria-hidden="true"[^>]*>\$120\.00<\/p>/);
    expect(out).toMatch(/Gross collected \$120\.00 · Refunds \$0\.00 · Net collected \$120\.00<\/p>/);
    expect(out).toMatch(/2 visits/);
    expect(out).toMatch(/Collected by method/);
    expect(out).toMatch(/<span>Card<\/span><span[^>]*>\$100\.00<\/span>/);
    expect(out).toMatch(/<span>E-transfer<\/span><span[^>]*>\$20\.00<\/span>/);
  });
  it("omits the breakdown entirely when no method can be shown, and never invents a balance", () => {
    const out = html(docFor([visit({ lines: [] })]));
    expect(out).not.toMatch(/Collected by method/);
    expect(out).toMatch(/Balance due is not shown yet/);
    expect(out).not.toMatch(/Balance due \$/);
    const breakdown = out.slice(out.indexOf("Full payment breakdown"), out.indexOf('aria-labelledby="cs-visits"'));
    expect(breakdown).toMatch(/Balance due is not shown yet/);
  });
  it("each visit carries a readable status badge whose words are the unchanged state labels, and an expander with the rest", () => {
    const unpaid = visit({ appointmentId: "a2", localDate: "2026-11-19", lines: [] });
    const out = html(docFor([visit(), unpaid]));
    expect(out).toContain(VISIT_STATE_LABEL.paid);
    expect(out).toContain(VISIT_STATE_LABEL.unknown);
    expect(out).toMatch(/<details/);
    expect(out).toMatch(/Duration/);
    expect(out).toMatch(/Practitioner One/);
    expect(out).toMatch(/No payment recorded/);
    expect(out).toMatch(/rounded-\[20px\][^"]*bg-success-surface text-success-fg[^"]*">Paid</);
    expect(out).toMatch(/rounded-\[20px\][^"]*bg-warning-surface text-warning-fg[^"]*">Payment not confirmed</);
  });
  it("ONE responsive row set serves the wide and the phone layout: the pill, the unchanged label and the expander are each present exactly once per visit", () => {
    const out = html(docFor([visit()]));
    expect(out).not.toContain("<table");
    expect(out.match(/>Paid<\/span>/g)?.length).toBe(1);
    expect(out.match(/<details class="group/g)?.length).toBe(1);
    expect(out).toMatch(/Practitioner One/);
  });
  it("the summary cards of the Studio tab and the client statement share ONE neutral tone: white with the static edge, no tint", () => {
    const out = html(docFor([visit()]));
    expect(out).toMatch(/border border-line bg-surface/);
    for (const f of ["client-statement-view.tsx", "clients-view.tsx", "../statement/statement-view.tsx"]) {
      expect(read("app/(app)/financials/statements/" + f), f).not.toMatch(/bg-success-surface\/\d+/);
    }
    for (const f of ["client-statement-view.tsx", "../statement/statement-view.tsx"]) expect(read("app/(app)/financials/statements/" + f), f).toMatch(/SUMMARY_TONE/);
    expect(read("app/(app)/financials/statements/clients-view.tsx")).not.toMatch(/SUMMARY_TONE/);
  });
  it("the collected amounts are right-aligned numbers in the Studio tab's bordered grid: one head row plus one expandable row per visit", () => {
    const out = html(docFor([visit(), visit({ appointmentId: "a2", localDate: "2026-11-04" })]));
    expect(out.match(/<details class="group/g)?.length).toBe(2);
    expect(out.match(/<span class="text-right font-medium tabular-nums[^"]*">\$60\.00<\/span>/g)?.length).toBe(2);
    expect(out).toMatch(/<span class="text-right">Collected<\/span>/);
    expect(out).toMatch(/rounded-xl border border-line/);
  });
  it("still shows the off-document notice and the Net collected definition", () => {
    const out = html(docFor([visit()]), { offDocumentWithMoney: 2 });
    expect(out).toMatch(/2 upcoming bookings have payments recorded/);
    expect(out).toMatch(/Net collected is money recorded as collected and kept/);
  });
});
describe("presentation only: the views reach no loader, client, write, Stripe or mail layer", () => {
  it.each(["client-statement-view.tsx", "clients-view.tsx", "statements-chrome.tsx", "client-finder.tsx"])("%s", (f) => {
    const src = read("app/(app)/financials/statements/" + f).replace(/\/\/.*$/gm, "");
    expect(src).not.toMatch(/supabase|loadClientStatementRead|loadOwnerClientStatement|stripe|resend|twilio|\.insert\(|\.update\(|\.rpc\(|fetch\(|console\./i);
  });
});
