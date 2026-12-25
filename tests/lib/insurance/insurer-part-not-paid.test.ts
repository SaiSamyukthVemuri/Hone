import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { partPaid, partPaidText } from "@/lib/billing/part-paid";
import { balanceBreakdown, buildStatementDocument, classifyVisit, type ClientShare, type DocumentVisitInput } from "@/lib/finance/statement-document";
import { visitPartPaid, visitStateLabel } from "@/lib/finance/statement-screen";
import { statementCsvLines } from "@/lib/finance/statement-csv";
import { billingViewFromStatement } from "@/app/(app)/clients/[id]/_profile/tabs/billing-data";
import { ClientStatementView } from "@/app/(app)/financials/statements/client-statement-view";
import { StatementPrintView } from "@/app/(app)/financials/statements/statement-print-view";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/financials/statements/c1", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({
  default: ({ href, children }: Record<string, unknown>) => createElement("a", { href: String(href) }, children as never),
  useLinkStatus: () => ({ pending: false }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));

const fmt = (c: number) => `$${(c / 100).toFixed(2)}`;
const input = (clientPart?: ClientShare) => ({
  appointmentId: "a1", clientId: "c1", clientName: "Synthetic Client", localDate: "2026-12-01", localTime: "10:00", startsAt: "2026-12-01T15:00:00Z",
  serviceName: "Electrolysis 60", scheduledMinutes: 60, practitionerId: "p1", practitionerName: "Ada",
  feeCandidates: [{ source: "settlement_quote", cents: 20000 }],
  lines: [{ kind: "bill_note", cents: null, source: "settlement" }, { kind: "collected_cash", cents: 5000, source: "settlement" }],
  ...(clientPart === undefined ? {} : { clientPart }),
}) as DocumentVisitInput;
const visit = (clientPart?: ClientShare) => classifyVisit(input(clientPart));

describe("the insurer's part of a visit is never shown as money the client paid", () => {
  it("a visit of $200 with $50 paid and $70 left for the client says $50 paid, not $130", () => {
    const v = visit(7000);
    expect(v).toMatchObject({ state: "confirmed_unpaid", owedCents: 7000, insurerCents: 8000 });
    expect(visitPartPaid(v)).toMatchObject({ paidCents: 5000, owedCents: 7000, insurerCents: 8000 });
    expect(partPaidText(visitPartPaid(v)!, fmt)).toBe("Total $200.00 · Paid $50.00 · Insurance $80.00 · Remaining balance $70.00");
    expect(balanceBreakdown([v])).toBeNull();
  });
  it("without insurance nothing changes", () => {
    const v = visit();
    expect(v).not.toHaveProperty("insurerCents");
    expect(visitPartPaid(v)).toMatchObject({ paidCents: 5000, owedCents: 15000 });
    expect(visitStateLabel(v)).toBe("Part paid");
  });
  it("a visit where only the insurer lowers the amount is not part paid", () => {
    expect(partPaid({ totalCents: 20000, owedCents: 7000, insurerCents: 13000 })).toBeNull();
  });
  it.each([["waiting", "Waiting for insurer"], ["unreadable", "Insurance not checked"]] as const)("an answer that is %s shows no amount", (part, label) => {
    const v = visit(part);
    expect(v.owedCents).toBeNull();
    expect(visitPartPaid(v)).toBeNull();
    expect(visitStateLabel(v)).toBe(label);
  });
  it("the statement on screen, in print, in the export and on the profile shows $50.00 paid and never the insurer's $80.00 as paid", () => {
    const built = buildStatementDocument({
      studioId: "s1", identity: { studioName: "Synthetic", legalEntityName: null, address: null, contactEmail: null }, client: { id: "c1", name: "Synthetic Client" },
      scope: { kind: "full_history" }, currency: "cad", preparedOn: "2026-12-25", visits: [input(7000)], feeItems: [],
    });
    if (!built.ok) throw new Error(built.error);
    const doc = built.document;
    expect(doc.totals.paidCents).toBe(5000);
    const page = renderToStaticMarkup(createElement(ClientStatementView, { document: doc, month: "2026-12", monthLabel: "December 2026", maxMonth: "2026-12", view: "history", notice: null, offDocumentWithMoney: 0, format: fmt } as never));
    const print = renderToStaticMarkup(createElement(StatementPrintView, { document: doc, offDocumentWithMoney: 0, backHref: "/back", format: fmt }));
    const everywhere = [page, print, JSON.stringify(billingViewFromStatement(doc, fmt)), JSON.stringify(statementCsvLines(doc, 0, "v2"))];
    for (const text of everywhere) {
      expect(text).toContain("70.00");
      expect(text).not.toContain("130.00");
    }
    for (const text of [page, print]) expect(text).toContain("Remaining balance $70.00");
  });
});
