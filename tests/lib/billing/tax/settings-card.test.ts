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
vi.mock("@/app/(app)/settings/payments/tax-actions", () => ({ confirmTaxCollectionAction: vi.fn(), createStudioTaxAction: vi.fn(), endStudioTaxAction: vi.fn(), withdrawStudioTaxAction: vi.fn(), setServiceTaxAction: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      let studioId: unknown;
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => { filters(table, c, v); if (c === "studio_id") studioId = v; return q; },
        or: (condition: string) => { filters(table, "or", condition); return q; },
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
      { id: "t-hst", label: "HST", rate: "13%", starts: "Starts Jan 1, 2027", withdrawable: true },
    ]);
  });

  it("a tax already in effect shows nothing extra", () => {
    expect(taxCardRows([current], new Date("2026-12-07T15:00:00Z"), TORONTO)).toEqual([{ id: "t-cur", label: "Studio tax", rate: "9.975%", starts: null, withdrawable: false }]);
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
    expect(rows).toEqual({ collection: "off", version: 0, registration: null, rows: [{ id: "t-hst", label: "HST", rate: "13%", starts: "Starts Jan 1, 2027", withdrawable: true }], services: [] });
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
    expect(view?.services).toEqual([{ serviceId: "svc-1", name: "Facial", decided: true, taxId: "t-hst", preview: "$80.00 + $8.00 HST = $88.00", starts: null, endedLabel: null }]);
    expect(select).toHaveBeenCalledWith("services", "studio-1");
    expect(select).toHaveBeenCalledWith("studio_tax_services", "studio-1");
  });

  it("lists public and enabled staff services, the set set_studio_tax_collection's services_undecided rule checks (review P2)", async () => {
    filters.mockReset();
    rpc.mockResolvedValue({ data: true, error: null });
    select.mockImplementation(async () => ({ data: [], error: null }));
    await loadTaxCardRows({ practitioner: { role: "owner" }, studio: { id: "studio-1", timezone: TORONTO } });
    expect(filters.mock.calls.filter(([table]) => table === "services")).toEqual([["services", "studio_id", "studio-1"], ["services", "or", "active.eq.true,staff_booking.eq.enabled"]]);
  });

  it("returns nothing when a required read fails", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    select.mockImplementation(async (table: string) => (table === "services" ? { data: null, error: { code: "x" } } : { data: [], error: null }));
    expect(await loadTaxCardRows({ practitioner: { role: "owner" }, studio: { id: "studio-1", timezone: TORONTO } })).toBeNull();
  });
});

describe("TaxesCard", () => {
  it("renders the start date next to a future tax and nothing extra next to a current one", () => {
    const html = renderToStaticMarkup(createElement(TaxesCard, {
      rows: [{ id: "t-hst", label: "HST", rate: "13%", starts: "Starts Jan 1, 2027", withdrawable: true }, { id: "t-cur", label: "Studio tax", rate: "9.975%", starts: null, withdrawable: false }],
      services: [],
    }));
    expect(html).toContain("HST");
    expect(html).toContain("Starts Jan 1, 2027");
    expect(html.match(/Starts [A-Z][a-z]{2} \d/g)).toHaveLength(1);
    expect(html).toContain("9.975%");
  });

  it("offers Withdraw on a tax that has not started and End on one in effect", () => {
    const html = renderToStaticMarkup(createElement(TaxesCard, {
      rows: [{ id: "t-hst", label: "HST", rate: "13%", starts: "Starts Jan 1, 2027", withdrawable: true }, { id: "t-cur", label: "Studio tax", rate: "9.975%", starts: null, withdrawable: false }],
      services: [],
    }));
    expect(html.match(/>Withdraw</g)).toHaveLength(1);
    expect(html.indexOf(">Withdraw<")).toBeLessThan(html.indexOf("Studio tax"));
    expect(html.indexOf(">End<")).toBeGreaterThan(html.indexOf("Studio tax"));
  });

  it("offers Withdraw, not End, on a tax that starts today (review P3)", () => {
    const html = renderToStaticMarkup(createElement(TaxesCard, {
      rows: [{ id: "t-today", label: "Starts today tax", rate: "5%", starts: null, withdrawable: true }],
      services: [],
    }));
    expect(html).toContain(">Withdraw<");
    expect(html).not.toContain(">End<");
  });

  it("says there is no current tax when the only tax has ended, and offers no service choice", () => {
    const service = { serviceId: "svc-1", name: "Facial", decided: true, taxId: null, endedLabel: "HST", preview: null, starts: null };
    const html = renderToStaticMarkup(createElement(TaxesCard, { rows: [], services: [service] }));
    expect(html).not.toContain("Facial");
    expect(html).toContain("No current taxes.");
    expect(html).not.toContain("No taxes set up.");
  });

  it("lists no services before the first tax is added", () => {
    const service = { serviceId: "svc-1", name: "Facial", decided: false, taxId: null, endedLabel: null, preview: null, starts: null };
    const html = renderToStaticMarkup(createElement(TaxesCard, { rows: [], services: [service] }));
    expect(html).toContain("No taxes set up.");
    expect(html).not.toContain("Facial");
  });

  it("offers End only on a tax already in effect, and always offers Add a tax", () => {
    const html = renderToStaticMarkup(createElement(TaxesCard, {
      rows: [{ id: "t-hst", label: "HST", rate: "13%", starts: "Starts Jan 1, 2027", withdrawable: true }, { id: "t-cur", label: "Studio tax", rate: "9.975%", starts: null, withdrawable: false }],
      services: [],
    }));
    expect(html.match(/>End</g)).toHaveLength(1);
    expect(html).toContain('data-testid="new-tax-form"');
    expect(html).toContain('name="rate"');
  });

  it("lists each service with Not taxed or a tax, and shows the added-on-top preview (no 'included' option anywhere)", () => {
    const html = renderToStaticMarkup(createElement(TaxesCard, {
      rows: [{ id: "t-hst", label: "HST", rate: "10%", starts: null, withdrawable: false }],
      services: [
        { serviceId: "svc-1", name: "Facial", decided: true, taxId: "t-hst", preview: "$80.00 + $8.00 HST = $88.00", starts: null, endedLabel: null },
        { serviceId: "svc-2", name: "Peel", decided: true, taxId: null, preview: null, starts: null, endedLabel: null },
      ],
    }));
    expect(html).toContain("Facial");
    expect(html).toContain("$80.00 + $8.00 HST = $88.00");
    expect(html.match(/<option value="exempt"( selected="")?>Not taxed<\/option>/g)).toHaveLength(2);
    expect(html).toMatch(/<option value="exempt" selected="">Not taxed<\/option>/);
    expect(html).toMatch(/<option value="t-hst" selected="">HST \(10%\)<\/option>/);
    expect(html).not.toContain("Choose");
    expect(html).not.toMatch(/includ/i);
  });

  it("a service with no stored choice shows a disabled 'Choose…' placeholder, not a decided 'Not taxed' (review P2)", () => {
    const html = renderToStaticMarkup(createElement(TaxesCard, {
      rows: [{ id: "t-hst", label: "HST", rate: "10%", starts: null, withdrawable: false }],
      services: [{ serviceId: "svc-1", name: "Facial", decided: false, taxId: null, preview: null, starts: null, endedLabel: null }],
    }));
    expect(html).toMatch(/<option value="" disabled="" selected="">Choose…<\/option>/);
    expect(html).toMatch(/<option value="exempt">Not taxed<\/option>/);
    expect(html).not.toMatch(/selected="">Not taxed/);
  });

  it("the add form asks the owner to confirm the rate, with a required box (Sam, 7 Dec (b))", () => {
    const html = renderToStaticMarkup(createElement(TaxesCard, { rows: [], services: [] }));
    expect(html).toContain("Check that the rate is correct");
    const box = html.match(/<input[^>]*name="rate_confirmed"[^>]*>/)?.[0] ?? "";
    expect(box).toContain('type="checkbox"');
    expect(box).toContain('required=""');
    expect(html).toContain("I&#x27;ve confirmed this rate");
  });

  it("says when no tax is set up", () => {
    expect(renderToStaticMarkup(createElement(TaxesCard, { rows: [], services: [] }))).toContain("No taxes set up");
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
    expect(await render()).not.toContain("new-tax-form");
    expect(select).not.toHaveBeenCalled();
  });

  it("keeps setup distinct from collection when settings are missing", async () => {
    const html = await render();
    expect(html).toContain("Tax collection is off");
    expect(html).toContain("new-tax-form");
  });

  it("reads only the latest collection state in the owner's studio and previews the saved rate", async () => {
    select.mockImplementation(async (table: string) => ({
      data: table === "studio_tax_settings" ? [{ collection: "on" }]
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
    expect(html).toContain("HST (13%)");
    expect(html).toContain("$100.00 + $13.00 HST = $113.00");
  });

  it("HON-90: a studio without a country is sent to Country & currency instead of the collection form", async () => {
    const ready = async (table: string) => ({
      data: table === "studio_tax_settings" ? [{ collection: "off", version: 1 }]
        : table === "studio_taxes" ? [startsJan1]
        : table === "services" ? [{ id: "s1", name: "Treatment", price_cents: 10000 }]
        : [{ service_id: "s1", choice: "named_tax", studio_tax_id: "t-hst" }],
      error: null,
    });
    select.mockImplementation(ready);
    expect(await render()).toContain("Enable tax collection");
    jurisdiction.mockResolvedValue({ ok: false, reason: "missing" });
    const html = await render();
    expect(html).toContain("country-currency-prompt");
    expect(html).toContain("Set your studio&#x27;s country and currency before you turn on tax collection.");
    expect(html).toContain('href="/settings/payments/country"');
    expect(html).not.toContain("Enable tax collection");
    expect(html).toContain("new-tax-form");
    jurisdiction.mockResolvedValue({ ok: false, reason: "read_failed" });
    expect(await render()).not.toContain("country-currency-prompt");
  });

  it("does not claim a collection state or show the editor on a failed settings read", async () => {
    select.mockImplementation(async (table: string) => table === "studio_tax_settings"
      ? { data: null, error: { code: "x" } } : { data: [], error: null });
    const html = await render();
    expect(html).not.toContain("new-tax-form");
    expect(html).not.toContain("Tax collection is");
  });
});
