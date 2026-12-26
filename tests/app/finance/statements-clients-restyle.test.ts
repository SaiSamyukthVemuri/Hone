import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/financials/statements", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: Record<string, unknown>) => createElement("a", { href: String(href), ...rest }, children as never),
  useLinkStatus: () => ({ pending: false }),
}));
import { ClientsView } from "@/app/(app)/financials/statements/clients-view";
import { createClientFinder } from "@/lib/finance/statement-directory";
import { formatStatementMoney } from "@/lib/finance/statement-money";
const row = (over = {}) => ({ clientId: "c1", name: "Ada Lovelace", visitCount: 2, paidCents: 123456, awaitingCount: 0, unconfirmedFeeCount: 0, ...over });
const reconciliation = { clientsSpendCents: 0, offDocumentCollectedCents: 0, studioCollectedCents: 0, offDocumentWithMoney: 0, reconciled: true };
const dir = (rows = [row()]) => ({
  ok: true as const,
  value: { rows, totals: { clientCount: rows.length, visitCount: rows.reduce((n, x) => n + x.visitCount, 0), paidCents: rows.reduce((n, x) => n + x.paidCents, 0), awaitingCount: rows.reduce((n, x) => n + x.awaitingCount, 0) }, reconciliation },
});
const render = (rows = [row()]) =>
  renderToStaticMarkup(
    createElement(ClientsView as never, {
      month: "2026-11", monthLabel: "November 2026", maxMonth: "2026-11", timezone: "America/Toronto", notice: null, page: 1,
      format: (c: number) => formatStatementMoney(c, "cad"), directory: dir(rows), finder: { state: "ok", clients: [], lastVisits: null },
    }),
  );
describe("the Clients tab matches the Studio tab's chrome and the approved grid", () => {
  it("breadcrumb and the title 'Clients this month' (the Studio tab keeps 'Monthly statements')", () => {
    const out = render();
    expect(out).toMatch(/Business\s*\/\s*Statements/);
    expect(out).toMatch(/<h1[^>]*>Clients this month<\/h1>/);
    expect(out).not.toMatch(/<h1[^>]*>Monthly statements<\/h1>/);
  });
  it("the reference draws no column heads: they are visually hidden (sr-only) but stay for assistive technology; one row per client", () => {
    const out = render([row(), row({ clientId: "c2", name: "Grace Hopper" })]);
    expect(out.match(/<tr[ >]/g)?.length).toBe(3);
    expect(out).toMatch(/<thead class="sr-only">/);
    expect(out).toMatch(/<th scope="col"[^>]*>Client<\/th>/);
    expect(out).toMatch(/<th scope="row"/);
  });
});
describe("Find a client on the Studio tab", () => {
  const studioView = async (finder: unknown) => {
    const { StatementView } = await import("@/app/(app)/financials/statement/statement-view");
    const { buildStatement } = await import("@/lib/finance/statement");
    const statement = buildStatement({ studioCurrency: "cad", appointments: [], cardRows: [], settlementRows: [], legacyFeeRows: [] });
    return renderToStaticMarkup(createElement(StatementView as never, {
      view: { access: "granted", ok: true, month: "2026-11", label: "November 2026", timezone: "America/Toronto", startLocal: "2026-11-01", endLocalExclusive: "2026-12-01", statement, visitInfo: {}, practitionerNames: {}, settlementQuotes: {}, noPaymentVisits: [] },
      currency: "cad", format: (c: number) => formatStatementMoney(c, "cad"), maxMonth: "2026-11", tabs: createElement("nav", null, "TABS-STUB"), finder,
    }));
  };
  it("with finder data the box sits beside the tabs under the same 'Find a client' heading as on the Clients tab", async () => {
    const out = await studioView({ state: "ok", clients: [{ id: "c1", displayName: "Ada Lovelace", archived: false }], lastVisits: null });
    expect(out).toContain("TABS-STUB");
    expect(out).toMatch(/<h2 id="stmt-find" class="sr-only">Find a client<\/h2>/);
    expect(out).toMatch(/<input[^>]*role="combobox"|placeholder="Find a client/);
    expect(out.indexOf("TABS-STUB")).toBeLessThan(out.indexOf("stmt-find"));
  });
  it("the Studio page loads the finder only after the owner gate (source guard)", () => {
    const src = readFileSync("app/(app)/financials/statement/page.tsx", "utf8");
    expect(src.indexOf('practitioner.role !== "owner"')).toBeLessThan(src.indexOf("await loadFinderState("));
    expect(src).toContain("finder={finder}");
  });
  it("the Studio view tells the finder it has no month counts, so a result states none (source guard)", () => {
    const src = readFileSync("app/(app)/financials/statement/statement-view.tsx", "utf8");
    expect(src).toMatch(/<ClientFinder[^>]*monthVisits=\{null\}[^>]*showMonthCount=\{false\}/);
  });
});
describe("each client row has a real document action", () => {
  it("'Statement' opens that client's statement for the month (where Print and Export already work), styled as the reference's row button; there is no Invoice wording", () => {
    const out = render([row(), row({ clientId: "c2", name: "Grace Hopper" })]);
    for (const [id, name] of [["c1", "Ada Lovelace"], ["c2", "Grace Hopper"]]) {
      const tag = out.match(new RegExp(`<a [^>]*aria-label="Statement for ${name}"[^>]*>`))?.[0] ?? "";
      expect(tag, name).toContain(`href="/financials/statements/${id}?month=2026-11"`);
      expect(tag).toContain("border-line-strong");
    }
    expect(out.match(/>Statement<\/span>/g)?.length).toBe(2);
    expect(out).not.toMatch(/Invoice/);
  });
});
describe("the shared finder loader keeps its size cap and its states", () => {
  const load = async (clients: { id: string; name: string; preferredName: string | null; archived: boolean }[], over: Record<string, unknown> = {}) => {
    vi.resetModules();
    const lastVisits = vi.fn(async () => ({ access: "granted", ok: true, lastVisit: {} }));
    vi.doMock("@/lib/finance/statement-directory-read", () => ({
      LAST_VISIT_MAX_CLIENTS: 40,
      loadFinderClients: vi.fn(async () => ({ access: "granted", ok: true, clients })),
      loadLastVisitDates: lastVisits,
      ...over,
    }));
    const { loadFinderState } = await import("@/app/(app)/financials/statements/finder-data");
    const { FINDER_CLIENT_CAP } = await import("@/lib/finance/statement-screen");
    return { state: await loadFinderState({ role: "owner" } as never, { id: "s1", timezone: "America/Toronto" } as never), cap: FINDER_CLIENT_CAP, lastVisits };
  };
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, name: `Client ${i}`, preferredName: null, archived: false }));
  it("only passes and searches the resolved display name, including the fallback for a blank preferred name", async () => {
    const { state } = await load([
      { id: "c1", name: "José Núñez", preferredName: " Joe   Lee ", archived: false },
      { id: "c2", name: " Zoë  Smith ", preferredName: "  ", archived: true },
    ]);
    if (state.state !== "ok") throw new Error("expected finder options");
    expect(state.clients).toEqual([
      { id: "c1", displayName: "Joe Lee", archived: false },
      { id: "c2", displayName: "Zoë Smith", archived: true },
    ]);
    const search = createClientFinder(state.clients);
    expect(search("joe", null).results.map((r) => r.clientId)).toEqual(["c1"]);
    expect(search("nunez", null).state).toBe("none");
    expect(search("zoe", null).results.map((r) => r.clientId)).toEqual(["c2"]);
  });
  it("exactly the cap is searchable; one more is 'too_many' and carries NO client", async () => {
    const { cap } = await load([]);
    const atCap = await load(many(cap));
    expect(atCap.state.state).toBe("ok");
    const over = await load(many(cap + 1));
    expect(over.state).toEqual({ state: "too_many" });
  });
  it("a refused or failed client read is 'unavailable', never an empty finder", async () => {
    const refused = await load([], { loadFinderClients: vi.fn(async () => ({ access: "refused" })) });
    expect(refused.state).toEqual({ state: "unavailable" });
    const failed = await load([], { loadFinderClients: vi.fn(async () => ({ access: "granted", ok: false, reason: "read_failed" })) });
    expect(failed.state).toEqual({ state: "unavailable" });
  });
  it("above the cap no last-visit lookup is made at all", async () => {
    const { cap } = await load([]);
    const over = await load(many(cap + 1));
    expect(over.lastVisits).not.toHaveBeenCalled();
  });
});
describe("the Clients tab header and footnote follow the reference without dropping the explanation", () => {
  it("the header is the month then 'N clients with visits'; no tinted summary strip above the table", () => {
    const out = render([row(), row({ clientId: "c2", name: "Grace Hopper" })]);
    expect(out).toMatch(/<h2 id="stmt-clients"[^>]*>November 2026<\/h2><p[^>]*>2 clients with visits<\/p>/);
    expect(out.indexOf("2 clients with visits")).toBeLessThan(out.indexOf("<table"));
    expect(out).not.toMatch(/aria-live="polite"[^>]*>[^<]*13 clients/);
  });
  it("the Studio tab's finder results state no visit count at all (never 'unavailable', never zero)", async () => {
    const { finderOptionLine } = await import("@/lib/finance/statement-screen");
    expect(finderOptionLine({ monthLabel: "November 2026", monthVisitCount: null, sameNameAsAnother: false, lastVisit: undefined, lastVisitsLoaded: false, showMonthCount: false })).toBe("");
    expect(finderOptionLine({ monthLabel: "November 2026", monthVisitCount: null, sameNameAsAnother: true, lastVisit: undefined, lastVisitsLoaded: false, showMonthCount: false })).toBe("Same name as another client");
    expect(finderOptionLine({ monthLabel: "November 2026", monthVisitCount: null, sameNameAsAnother: false, lastVisit: undefined, lastVisitsLoaded: false })).toBe("Visit count for November 2026 unavailable");
  });
});
