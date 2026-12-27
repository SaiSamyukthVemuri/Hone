import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ finder: vi.fn(), jurisdiction: vi.fn(), directory: vi.fn(), studioView: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { id: "p1", role: "owner" }, studio: { id: "s1", name: "Synthetic", timezone: "UTC" } }),
}));
vi.mock("@/app/(app)/financials/statements/finder-data", () => ({ loadFinderState: h.finder }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: h.jurisdiction }));
vi.mock("@/lib/finance/statement-directory-read", () => ({ loadStatementDirectory: h.directory }));
vi.mock("@/lib/finance/statement-read", () => ({ loadStatementView: h.studioView }));
vi.mock("@/app/(app)/financials/statements/clients-view", () => ({ ClientsView: () => null }));
vi.mock("@/app/(app)/financials/statement/statement-view", () => ({ StatementView: () => null }));
vi.mock("@/app/(app)/financials/statements/statements-chrome", () => ({ StatementsTabs: () => null }));

const { default: ClientsPage } = await import("@/app/(app)/financials/statements/page");
const { default: StudioPage } = await import("@/app/(app)/financials/statement/page");
const clientsPage = () => ClientsPage({ searchParams: Promise.resolve({ month: "2026-11" }) });
const studioPage = () => StudioPage({ searchParams: Promise.resolve({ month: "2026-11" }) });
const settle = () => new Promise((r) => setTimeout(r, 0));
const cad = { ok: true, jurisdiction: { currency: "cad", country: "CA" } };

beforeEach(() => {
  vi.resetAllMocks();
  h.finder.mockResolvedValue({ state: "ok", clients: [], lastVisits: null });
  h.jurisdiction.mockResolvedValue(cad);
  h.directory.mockResolvedValue({ access: "granted", ok: false, reason: "read_failed" });
  h.studioView.mockResolvedValue({ ok: false, reason: "read_failed" });
});

describe("the statements client search loads alongside the figures", () => {
  it.each([
    ["Clients", clientsPage],
    ["Studio", studioPage],
  ])("%s: the search list is requested before the first figure arrives", async (_name, open) => {
    let release: () => void = () => {};
    h.jurisdiction.mockReturnValue(new Promise((r) => { release = () => r(cad); }));
    const page = open();
    await settle();
    expect(h.jurisdiction).toHaveBeenCalledTimes(1);
    expect(h.finder).toHaveBeenCalledTimes(1);
    release();
    await page;
    expect(h.finder).toHaveBeenCalledTimes(1);
  });
  it.each([["Clients", clientsPage], ["Studio", studioPage]])("%s: a search list that throws still fails the page, even when it fails first", async (_name, open) => {
    h.finder.mockRejectedValue(new Error("no session"));
    h.jurisdiction.mockImplementation(async () => { await settle(); return cad; });
    await expect(open()).rejects.toThrow("no session");
  });
  it.each([["Clients", clientsPage], ["Studio", studioPage]])("%s: a month read that throws first still fails the page", async (_name, open) => {
    h.jurisdiction.mockRejectedValue(new Error("month failed"));
    h.finder.mockImplementation(async () => { await settle(); return { state: "ok", clients: [], lastVisits: null }; });
    await expect(open()).rejects.toThrow("month failed");
  });
  it("the studio's currency is still known before the month is read", async () => {
    await clientsPage();
    expect(h.directory.mock.calls[0][2]).toBe("cad");
    await studioPage();
    expect(h.studioView.mock.calls[0][3]).toBe("cad");
  });
});
