import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const rpc = vi.fn();
const select = vi.fn();
const filters = vi.fn();
const order = vi.fn();
const limit = vi.fn();
const session = vi.hoisted(() => vi.fn());
const jurisdiction = vi.hoisted(() => vi.fn());
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: jurisdiction }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: session }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/billing/studio-country-server", () => ({ loadStudioCountryView: async () => ({ saved: null, hasPrices: false, blocked: null }) }));
vi.mock("@/components/settings/unsaved-changes", () => ({ useUnsavedChangesGuard: () => {} }));
vi.mock("@/app/(app)/settings/payments/country-actions", () => ({ saveStudioCountryAction: vi.fn() }));
vi.mock("@/app/(app)/settings/payments/tax-actions", () => ({ enableTaxesFromSetupAction: vi.fn(), disableTaxCollectionAction: vi.fn(), createStudioTaxAction: vi.fn(), endStudioTaxAction: vi.fn(), withdrawStudioTaxAction: vi.fn(), setServiceTaxAction: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      let studioId: unknown;
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => { filters(table, c, v); if (c === "studio_id") studioId = v; return q; },
        order: (...args: unknown[]) => { order(table, ...args); return q; },
        limit: (n: number) => { limit(table, n); return q; },
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(select(table, studioId)).then(resolve, reject),
      };
      return q;
    },
  }),
}));

import { taxCardRows, type StudioTaxRow } from "@/lib/billing/tax/settings-card";
import { loadTaxCardRows } from "@/lib/billing/tax/settings-card-server";
import { TaxesCard } from "@/app/(app)/settings/payments/TaxesCard";

const TORONTO = "America/Toronto";
const startsJan1: StudioTaxRow = { id: "t-hst", label: "HST", rate_milli_pct: 13000, effective_from: "2027-01-01", effective_to: null };
const current: StudioTaxRow = { id: "t-cur", label: "Studio tax", rate_milli_pct: 9975, effective_from: "2026-01-01", effective_to: null };

describe("taxCardRows", () => {
  it("a tax that starts in the future shows its start date in the settings date format", () => {
    expect(taxCardRows([startsJan1], new Date("2026-12-07T15:00:00Z"), TORONTO)).toEqual([
      { id: "t-hst", label: "HST", rate: "13%", rateMilliPct: 13000, effectiveFrom: "2027-01-01", starts: "Starts Jan 1, 2027", withdrawable: true },
    ]);
  });

  it("a tax already in effect shows nothing extra", () => {
    expect(taxCardRows([current], new Date("2026-12-07T15:00:00Z"), TORONTO)).toEqual([{ id: "t-cur", label: "Studio tax", rate: "9.975%", rateMilliPct: 9975, effectiveFrom: "2026-01-01", starts: null, withdrawable: false }]);
  });

  it("the start day is judged in the studio's timezone, not UTC", () => {
    const lateDec31Toronto = new Date("2027-01-01T04:30:00Z");
    const earlyJan1Toronto = new Date("2027-01-01T05:30:00Z");
    expect(taxCardRows([startsJan1], lateDec31Toronto, TORONTO)[0].starts).toBe("Starts Jan 1, 2027");
    expect(taxCardRows([startsJan1], earlyJan1Toronto, TORONTO)[0].starts).toBeNull();
    expect(taxCardRows([startsJan1], lateDec31Toronto, "Pacific/Auckland")[0].starts).toBeNull();
  });

  it("a tax starting today has no 'Starts' note but can still be withdrawn; one that started yesterday cannot (review P3)", () => {
    const now = new Date("2026-12-07T15:00:00Z");
    expect(taxCardRows([{ ...current, effective_from: "2026-12-07" }], now, TORONTO)[0]).toMatchObject({ starts: null, withdrawable: true });
    expect(taxCardRows([{ ...current, effective_from: "2026-12-06" }], now, TORONTO)[0]).toMatchObject({ starts: null, withdrawable: false });
  });

  it("an ended tax is left out; one ending today is still listed", () => {
    const now = new Date("2026-12-07T15:00:00Z");
    expect(taxCardRows([{ ...current, effective_to: "2026-12-06" }], now, TORONTO)).toEqual([]);
    expect(taxCardRows([{ ...current, effective_to: "2026-12-07" }], now, TORONTO)).toHaveLength(1);
  });
});

describe("loadTaxCardRows", () => {
  const studio = { id: "studio-1", timezone: TORONTO };
  const owner = { role: "owner" };
  beforeEach(() => {
    rpc.mockReset();
    select.mockReset();
    filters.mockReset();
    select.mockImplementation(async (table: string) => ({ data: table === "studio_taxes" ? [startsJan1] : [], error: null }));
  });

  it("returns nothing and reads no tax when the studio_taxes rollout is off", async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    expect(await loadTaxCardRows({ practitioner: owner, studio })).toBeNull();
    expect(rpc).toHaveBeenCalledWith("platform_rollout_enabled_for", { p_key: "studio_taxes", p_studio: "studio-1" });
    expect(select).not.toHaveBeenCalled();
  });

  it("returns nothing when the rollout check fails", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect(await loadTaxCardRows({ practitioner: owner, studio })).toBeNull();
  });

  it("returns nothing to a practitioner who is not the owner, before any read", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    expect(await loadTaxCardRows({ practitioner: { role: "practitioner" }, studio })).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });

  it("lists the studio's own taxes for the owner when the rollout is on", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    const rows = await loadTaxCardRows({ practitioner: owner, studio, now: new Date("2026-12-07T15:00:00Z") });
    expect(select).toHaveBeenCalledWith("studio_taxes", "studio-1");
    expect(rows).toEqual({ collection: "off", version: 0, registration: null, rows: [{ id: "t-hst", label: "HST", rate: "13%", rateMilliPct: 13000, effectiveFrom: "2027-01-01", starts: "Starts Jan 1, 2027", withdrawable: true }], services: [] });
  });
});

describe("loadTaxCardRows services", () => {
  it("joins the studio's services, their choices and taxes into the per-service preview", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    const hst: StudioTaxRow = { id: "t-hst", label: "HST", rate_milli_pct: 10000, effective_from: "2026-01-01", effective_to: null };
    select.mockImplementation(async (table: string) => ({
      data: table === "studio_taxes" ? [hst]
        : table === "studio_tax_settings" ? [{ collection: "on" }]
        : table === "services" ? [{ id: "svc-1", name: "Facial", price_cents: 8000 }]
        : [{ service_id: "svc-1", choice: "named_tax", studio_tax_id: "t-hst" }],
      error: null,
    }));
    const view = await loadTaxCardRows({ practitioner: { role: "owner" }, studio: { id: "studio-1", timezone: TORONTO }, now: new Date("2026-12-07T15:00:00Z") });
    expect(view?.services).toEqual([{ serviceId: "svc-1", name: "Facial", priceCents: 8000, decided: true, taxId: "t-hst", starts: null }]);
    expect(select).toHaveBeenCalledWith("services", "studio-1");
    expect(select).toHaveBeenCalledWith("studio_tax_services", "studio-1");
  });

  it("lists only active services, the set set_studio_tax_collection's services_undecided rule checks (review P2)", async () => {
    filters.mockReset();
    rpc.mockResolvedValue({ data: true, error: null });
    select.mockImplementation(async () => ({ data: [], error: null }));
    await loadTaxCardRows({ practitioner: { role: "owner" }, studio: { id: "studio-1", timezone: TORONTO } });
    expect(filters.mock.calls.filter(([table]) => table === "services")).toEqual([["services", "studio_id", "studio-1"], ["services", "active", true]]);
  });

  it("returns nothing when a required read fails", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    select.mockImplementation(async (table: string) => (table === "services" ? { data: null, error: { code: "x" } } : { data: [], error: null }));
    expect(await loadTaxCardRows({ practitioner: { role: "owner" }, studio: { id: "studio-1", timezone: TORONTO } })).toBeNull();
  });
});

describe("TaxesCard", () => {
  const HST = { id: "t-hst", label: "HST", rate: "13%", rateMilliPct: 13000, effectiveFrom: "2027-01-01", starts: "Starts Jan 1, 2027", withdrawable: true };
  const CUR = { id: "t-cur", label: "Studio tax", rate: "9.975%", rateMilliPct: 9975, effectiveFrom: "2026-01-01", starts: null, withdrawable: false };
  const card = (props: Partial<Parameters<typeof TaxesCard>[0]> = {}) =>
    renderToStaticMarkup(createElement(TaxesCard, { rows: [HST, CUR], services: [], currency: "cad", version: 3, ...props }));

  it("puts the collection status first, with the action that turns it off", () => {
    const html = card();
    expect(html.indexOf("Tax collection is on")).toBeLessThan(html.indexOf("Tax rates"));
    expect(html).toContain(">Turn off tax collection<");
  });

  it("renders the start date next to a future tax and nothing extra next to a current one", () => {
    const html = card();
    expect(html).toContain("Starts Jan 1, 2027");
    expect(html.match(/Starts [A-Z][a-z]{2} \d/g)).toHaveLength(1);
    expect(html).toContain("9.975%");
  });

  it("offers Withdraw on a tax that has not started and End on one in effect", () => {
    const html = card();
    expect(html.match(/>Withdraw</g)).toHaveLength(1);
    expect(html.indexOf(">Withdraw<")).toBeLessThan(html.indexOf("Studio tax"));
    expect(html.indexOf(">End<")).toBeGreaterThan(html.indexOf("Studio tax"));
  });

  it("the add form asks the owner to confirm the rate, with a required box (Sam, 7 Dec (b))", () => {
    const html = card();
    expect(html).toContain('data-testid="new-tax-form"');
    expect(html).toContain("Check that the rate is correct");
    const box = html.match(/<input[^>]*name="rate_confirmed"[^>]*>/)?.[0] ?? "";
    expect(box).toContain('type="checkbox"');
    expect(box).toContain('required=""');
  });

  it("shows each service's price before and after tax in the studio's currency, with no 'included' option", () => {
    const html = card({
      rows: [{ ...CUR, id: "t-hst", label: "HST", rate: "10%", rateMilliPct: 10000 }],
      services: [
        { serviceId: "svc-1", name: "Facial", priceCents: 8000, decided: true, taxId: "t-hst", starts: null },
        { serviceId: "svc-2", name: "Peel", priceCents: 5000, decided: true, taxId: null, starts: null },
      ],
      currency: "usd",
    });
    expect(html).toContain("$80.00 USD");
    expect(html).toContain("$88.00 USD");
    expect(html).toContain("$50.00 USD");
    expect(html).not.toContain("CAD");
    expect(html).toMatch(/<option value="exempt" selected="">Not taxed<\/option>/);
    expect(html).toMatch(/<option value="t-hst" selected="">HST \(10%\)<\/option>/);
    expect(html).not.toMatch(/includ/i);
  });
});

describe("Settings → Payments → Taxes", () => {
  const studio = { id: "studio-1", timezone: TORONTO };
  beforeEach(() => {
    rpc.mockReset().mockResolvedValue({ data: true, error: null });
    session.mockResolvedValue({ practitioner: { role: "owner" }, studio });
    select.mockReset().mockResolvedValue({ data: [], error: null });
    jurisdiction.mockReset().mockResolvedValue({ ok: true, jurisdiction: { country: "CA", currency: "cad" } });
  });

  async function render() {
    const { default: page } = await import("@/app/(app)/settings/payments/taxes/page");
    return renderToStaticMarkup(await page());
  }

  it("rejects direct access before rollout or data reads for staff", async () => {
    session.mockResolvedValue({ practitioner: { role: "practitioner" }, studio });
    expect(await render()).toContain("Only the studio owner");
    expect(rpc).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });

  it("hides the editor on direct access when the rollout is off", async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    const html = await render();
    expect(html).not.toContain("tax-setup");
    expect(html).not.toContain("new-tax-form");
    expect(select).not.toHaveBeenCalled();
  });

  it("starts the guided setup, with collection shown as off, when the studio has never turned taxes on", async () => {
    const html = await render();
    expect(html).toContain('data-testid="tax-setup"');
    expect(html).toContain("Tax collection is off");
    expect(html).toContain(">Enable tax collection<");
    expect(html).not.toContain("new-tax-form");
  });

  it("shows the management screen, never the setup, once collection is on", async () => {
    select.mockImplementation(async (table: string) => ({
      data: table === "studio_tax_settings" ? [{ collection: "on", version: 4 }]
        : table === "studio_taxes" ? [{ ...startsJan1, effective_from: "2020-01-01" }]
        : table === "services" ? [{ id: "s1", name: "Treatment", price_cents: 10000 }]
        : [{ service_id: "s1", choice: "named_tax", studio_tax_id: "t-hst" }],
      error: null,
    }));
    const html = await render();
    expect(select).toHaveBeenCalledWith("studio_tax_settings", studio.id);
    expect(order).toHaveBeenCalledWith("studio_tax_settings", "version", { ascending: false });
    expect(limit).toHaveBeenCalledWith("studio_tax_settings", 1);
    expect(html).toContain("Tax collection is on");
    expect(html).not.toContain('data-testid="tax-setup"');
    expect(html).toContain("HST (13%)");
    expect(html).toContain("$100.00 CAD");
    expect(html).toContain("$113.00 CAD");
  });

  it("HON-90: a studio without a country still starts setup; the country step comes inline after Enable", async () => {
    jurisdiction.mockResolvedValue({ ok: false, reason: "missing" });
    const html = await render();
    expect(html).toContain(">Enable tax collection<");
    expect(html).not.toContain("currency unknown");
  });

  it("does not claim a collection state or show the editor on a failed settings read", async () => {
    select.mockImplementation(async (table: string) => table === "studio_tax_settings"
      ? { data: null, error: { code: "x" } } : { data: [], error: null });
    const html = await render();
    expect(html).not.toContain("tax-setup");
    expect(html).not.toContain("Tax collection is");
  });
});
