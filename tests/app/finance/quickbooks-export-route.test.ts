import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const h = vi.hoisted(() => ({ who: vi.fn(), jurisdiction: vi.fn(), read: vi.fn(), salesTax: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: h.who }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: h.jurisdiction }));
vi.mock("@/lib/finance/quickbooks-read", () => ({ loadQuickbooksExport: h.read }));
vi.mock("@/lib/finance/quickbooks-sales-tax-read", () => ({ loadQuickbooksSalesTax: h.salesTax }));
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { GET } from "@/app/(app)/financials/statement/export.csv/route";

const studio = { id: "22222222-2222-4222-8222-222222222222", name: "Studio One", timezone: "America/Denver" };
const owner = { practitioner: { id: "p1", role: "owner" }, studio };
const range = { startLocal: "2026-03-01", endLocalInclusive: "2026-03-31", endLocalExclusive: "2026-04-01" };
const row = { localDate: "2026-03-05", type: "Payment", cents: 4500, clientName: "Ada", serviceName: "Electrolysis", method: "cash", reference: "set-1" };
const call = (qs = "?from=2026-03-01&to=2026-03-31") => GET(new NextRequest(`http://localhost/financials/statement/export.csv${qs}`));
beforeEach(() => {
  h.who.mockReset().mockResolvedValue(owner);
  h.jurisdiction.mockReset().mockResolvedValue({ ok: true, jurisdiction: { country: "US", currency: "usd" } });
  h.read.mockReset().mockResolvedValue({ access: "granted", ok: true, range, currency: "usd", rows: [row] });
  h.salesTax.mockReset().mockResolvedValue({ access: "granted", ok: true, range, currency: "usd", rows: [] });
});

describe("the QuickBooks CSV route", () => {
  it("an owner gets a private, non-sniffable CSV attachment named for the range", async () => {
    const r = await call();
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(r.headers.get("content-disposition")).toBe('attachment; filename="quickbooks-payments-2026-03-01-to-2026-03-31.csv"');
    expect(r.headers.get("cache-control")).toBe("no-store, private");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await r.text()).toBe("Date,Description,Amount,Client,Service,Method,Stripe fee,Reference,Currency\r\n03/05/2026,Payment - Ada - Electrolysis,45.00,Ada,Electrolysis,Cash,,set-1,USD\r\n");
    expect(h.read).toHaveBeenCalledWith(owner.practitioner, studio, "usd", "2026-03-01", "2026-03-31");
  });
  it("a US studio's file is MM/DD/YYYY and a Canadian studio's is DD/MM/YYYY", async () => {
    h.read.mockResolvedValue({ access: "granted", ok: true, range, currency: "usd", rows: [{ ...row, localDate: "2026-04-03" }] });
    expect((await (await call()).text()).split("\r\n")[1]).toMatch(/^04\/03\/2026,/);
    h.jurisdiction.mockResolvedValue({ ok: true, jurisdiction: { country: "CA", currency: "cad" } });
    h.read.mockResolvedValue({ access: "granted", ok: true, range, currency: "cad", rows: [{ ...row, localDate: "2026-04-03" }] });
    expect((await (await call()).text()).split("\r\n")[1]).toMatch(/^03\/04\/2026,/);
  });
  it("the form names the exact date format the file uses", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { QuickbooksExportForm } = await import("@/app/(app)/financials/statement/quickbooks-export-form");
    const html = (dateFormat: "MM/DD/YYYY" | "DD/MM/YYYY") => renderToStaticMarkup(createElement(QuickbooksExportForm, { studioId: studio.id, startLocal: "2026-04-01", endLocalExclusive: "2026-05-01", dateFormat }));
    expect(html("MM/DD/YYYY")).toContain("Dates are written MM/DD/YYYY. When QuickBooks asks for the date format, choose MM/DD/YYYY.");
    expect(html("DD/MM/YYYY")).toContain("Dates are written DD/MM/YYYY. When QuickBooks asks for the date format, choose DD/MM/YYYY.");
  });
  it("a non-owner is refused with nothing read", async () => {
    for (const role of ["practitioner", "assistant", "receptionist"]) {
      h.who.mockResolvedValue({ practitioner: { id: "p2", role }, studio });
      const r = await call();
      expect(r.status, role).toBe(403);
      expect(r.headers.get("content-type") ?? "").not.toMatch(/csv/);
    }
    expect(h.jurisdiction).not.toHaveBeenCalled();
    expect(h.read).not.toHaveBeenCalled();
  });
  it("signed out is 403, a tab opened for another studio is 409, an identity outage is 503", async () => {
    h.who.mockRejectedValue(new IdentityRefusalError("no-active-practitioner", "none"));
    expect((await call()).status).toBe(403);
    h.who.mockRejectedValue(new IdentityRefusalError("studio-switched", "other"));
    expect((await call()).status).toBe(409);
    h.who.mockRejectedValue(new Error("connection terminated"));
    expect((await call()).status).toBe(503);
    expect(h.read).not.toHaveBeenCalled();
  });
  it("a repeated from/to is passed on as missing, so the read refuses it", async () => {
    await call("?from=2026-03-01&from=2026-03-02&to=2026-03-31");
    expect(h.read).toHaveBeenCalledWith(owner.practitioner, studio, "usd", undefined, "2026-03-31");
  });
  it("a bad range is 400, too many visits is 422, a failed read or a file that does not reconcile is 503; none is a file", async () => {
    const cases: [unknown, number][] = [
      [{ access: "granted", ok: false, reason: "bad_request" }, 400],
      [{ access: "granted", ok: false, reason: "too_many_appointments" }, 422],
      [{ access: "granted", ok: false, reason: "read_failed" }, 503],
      [{ access: "granted", ok: false, reason: "currency_unknown" }, 503],
      [{ access: "refused" }, 403],
    ];
    for (const [result, status] of cases) {
      h.read.mockResolvedValueOnce(result);
      const r = await call();
      expect(r.status, JSON.stringify(result)).toBe(status);
      expect(r.headers.get("content-type") ?? "").not.toMatch(/csv/);
    }
    h.read.mockRejectedValueOnce(new Error("export does not reconcile with the statement"));
    const r = await call();
    expect(r.status).toBe(503);
    expect(await r.text()).not.toMatch(/reconcile|Ada/);
  });
});

describe("PD-P17-02: the date basis", () => {
  it("basis=transaction asks the read for the transaction-date export and names the file for it", async () => {
    const r = await call("?from=2026-03-01&to=2026-03-31&basis=transaction");
    expect(r.status).toBe(200);
    expect(h.read).toHaveBeenCalledWith(owner.practitioner, studio, "usd", "2026-03-01", "2026-03-31", undefined, { dateBasis: "transaction" });
    expect(r.headers.get("content-disposition")).toBe('attachment; filename="quickbooks-payments-by-transaction-date-2026-03-01-to-2026-03-31.csv"');
  });
  it("basis=visit, or no basis, is the visit-date export exactly as before", async () => {
    for (const qs of ["?from=2026-03-01&to=2026-03-31&basis=visit", "?from=2026-03-01&to=2026-03-31"]) {
      h.read.mockClear();
      const r = await call(qs);
      expect(r.headers.get("content-disposition")).toBe('attachment; filename="quickbooks-payments-2026-03-01-to-2026-03-31.csv"');
      expect(h.read).toHaveBeenCalledWith(owner.practitioner, studio, "usd", "2026-03-01", "2026-03-31");
    }
  });
  it("an unknown or repeated basis is 400 with nothing read", async () => {
    for (const qs of ["?from=2026-03-01&to=2026-03-31&basis=payment", "?from=2026-03-01&to=2026-03-31&basis=visit&basis=transaction"]) {
      h.read.mockClear();
      expect((await call(qs)).status, qs).toBe(400);
      expect(h.read).not.toHaveBeenCalled();
    }
  });
  it("the form offers both dates, visit date chosen by default", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { QuickbooksExportForm } = await import("@/app/(app)/financials/statement/quickbooks-export-form");
    const out = renderToStaticMarkup(createElement(QuickbooksExportForm, { studioId: studio.id, startLocal: "2026-04-01", endLocalExclusive: "2026-05-01", dateFormat: "MM/DD/YYYY" }));
    const radios = (out.match(/<input type="radio"[^>]*>/g) ?? []).map((t) => ({ name: /name="([^"]*)"/.exec(t)?.[1], value: /value="([^"]*)"/.exec(t)?.[1], checked: /\bchecked=""/.test(t) }));
    expect(radios).toEqual([{ name: "basis", value: "visit", checked: true }, { name: "basis", value: "transaction", checked: false }]);
    expect(out).toContain("Visit date");
    expect(out).toContain("Transaction date");
  });
});

describe("F27-01: sales tax by sale, a separate report", () => {
  const sale = { localDate: "2026-03-05", type: "Sale", clientName: "Ada", serviceName: "Electrolysis", label: "Sales tax", rateMilliPct: 7250,
    netCents: 8000, taxCents: 580, grossCents: 8580, reference: null };
  it("report=sales_tax downloads one row per sale with its tax, named for the range", async () => {
    h.salesTax.mockResolvedValue({ access: "granted", ok: true, range, currency: "usd", rows: [sale] });
    const r = await call("?from=2026-03-01&to=2026-03-31&report=sales_tax");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toBe('attachment; filename="quickbooks-sales-tax-2026-03-01-to-2026-03-31.csv"');
    expect(await r.text()).toBe("Date,Type,Client,Service,Tax,Tax rate,Net,Tax amount,Gross,Reference,Currency\r\n03/05/2026,Sale,Ada,Electrolysis,Sales tax,7.25%,80.00,5.80,85.80,,USD\r\n");
    expect(h.salesTax).toHaveBeenCalledWith(owner.practitioner, studio, "usd", "2026-03-01", "2026-03-31");
    expect(h.read).not.toHaveBeenCalled();
  });
  it("without report, the payment exports are read exactly as before", async () => {
    await call();
    expect(h.salesTax).not.toHaveBeenCalled();
    expect(h.read).toHaveBeenCalledTimes(1);
  });
  it("an unknown or repeated report, or a report with a date basis, is 400 with nothing read", async () => {
    for (const qs of ["&report=tax", "&report=sales_tax&report=sales_tax", "&report=sales_tax&basis=transaction"]) {
      expect((await call(`?from=2026-03-01&to=2026-03-31${qs}`)).status, qs).toBe(400);
    }
    expect(h.salesTax).not.toHaveBeenCalled();
    expect(h.read).not.toHaveBeenCalled();
  });
  it("a refused, bad, too large or failed read is never a file", async () => {
    for (const [res, status] of [
      [{ access: "refused" }, 403], [{ access: "granted", ok: false, reason: "bad_request" }, 400],
      [{ access: "granted", ok: false, reason: "too_many_rows" }, 422], [{ access: "granted", ok: false, reason: "read_failed" }, 503],
    ] as const) {
      h.salesTax.mockResolvedValue(res);
      const r = await call("?from=2026-03-01&to=2026-03-31&report=sales_tax");
      expect(r.status).toBe(status);
      expect(r.headers.get("content-type") ?? "").not.toMatch(/csv/);
    }
    h.salesTax.mockRejectedValue(new Error("does not reconcile"));
    expect((await call("?from=2026-03-01&to=2026-03-31&report=sales_tax")).status).toBe(503);
  });
  it("the statement offers the sales tax export as its own form", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { QuickbooksSalesTaxForm } = await import("@/app/(app)/financials/statement/quickbooks-export-form");
    const html = renderToStaticMarkup(createElement(QuickbooksSalesTaxForm, { studioId: studio.id, startLocal: "2026-04-01", endLocalExclusive: "2026-05-01", dateFormat: "MM/DD/YYYY" }));
    expect(html).toContain('name="report" value="sales_tax"');
    expect(html).toContain("One row per sale with its tax");
  });
});
