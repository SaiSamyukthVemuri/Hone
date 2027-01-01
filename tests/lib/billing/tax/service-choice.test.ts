import { describe, expect, it } from "vitest";
import { serviceTaxRows, taxPreview, type ServiceChoiceRow, type ServiceRow } from "@/lib/billing/tax/service-choice";
import type { StudioTaxRow } from "@/lib/billing/tax/settings-card";

const TORONTO = "America/Toronto";
const NOW = new Date("2026-12-07T15:00:00Z");
const hst: StudioTaxRow = { id: "t-hst", label: "HST", rate_milli_pct: 10000, effective_from: "2026-01-01", effective_to: null };
const qst: StudioTaxRow = { id: "t-qst", label: "QST", rate_milli_pct: 9975, effective_from: "2027-01-01", effective_to: null };
const ended: StudioTaxRow = { id: "t-old", label: "Old tax", rate_milli_pct: 5000, effective_from: "2025-01-01", effective_to: "2026-06-30" };
const facial: ServiceRow = { id: "svc-1", name: "Facial", price_cents: 8000 };
const peel: ServiceRow = { id: "svc-2", name: "Peel", price_cents: 12345 };

describe("taxPreview (Sam, 7 Dec: tax is always added on top)", () => {
  it("reads exactly '$80.00 + $8.00 HST = $88.00', with the tax's own label", () => {
    expect(taxPreview(8000, hst)).toBe("$80.00 + $8.00 HST = $88.00");
  });
  it("rounds a half cent up: 50 cents at 13% is 6.5 cents, shown as 7", () => {
    expect(taxPreview(50, { id: "t-13", label: "HST", rate_milli_pct: 13000 })).toBe("$0.50 + $0.07 HST = $0.57");
  });
  it("rounds a half cent up where half-to-even would round down: $2.50 at 5% is 12.5 cents, shown as 13", () => {
    expect(taxPreview(250, { id: "t-5", label: "GST", rate_milli_pct: 5000 })).toBe("$2.50 + $0.13 GST = $2.63");
  });
});

describe("serviceTaxRows", () => {
  it("a taxed service shows its tax and the added-on-top preview", () => {
    const choices: ServiceChoiceRow[] = [{ service_id: "svc-1", choice: "named_tax", studio_tax_id: "t-hst" }];
    expect(serviceTaxRows([facial], choices, [hst], NOW, TORONTO)).toEqual([
      { serviceId: "svc-1", name: "Facial", decided: true, taxId: "t-hst", endedLabel: null, preview: "$80.00 + $8.00 HST = $88.00", starts: null },
    ]);
  });
  it("a service with no stored choice is undecided, as set_studio_tax_collection's services_undecided rule counts it; an exempt one is decided and not taxed", () => {
    const choices: ServiceChoiceRow[] = [{ service_id: "svc-2", choice: "exempt", studio_tax_id: null }];
    expect(serviceTaxRows([facial, peel], choices, [hst], NOW, TORONTO)).toEqual([
      { serviceId: "svc-1", name: "Facial", decided: false, taxId: null, endedLabel: null, preview: null, starts: null },
      { serviceId: "svc-2", name: "Peel", decided: true, taxId: null, endedLabel: null, preview: null, starts: null },
    ]);
  });
  it("a service taxed with a tax that starts later says when it starts", () => {
    const choices: ServiceChoiceRow[] = [{ service_id: "svc-1", choice: "named_tax", studio_tax_id: "t-qst" }];
    expect(serviceTaxRows([facial], choices, [qst], NOW, TORONTO)[0]).toMatchObject({ taxId: "t-qst", starts: "Starts Jan 1, 2027" });
  });
  it("a service pointed at a tax that has ended names that tax, so Not taxed can still be chosen", () => {
    const choices: ServiceChoiceRow[] = [{ service_id: "svc-1", choice: "named_tax", studio_tax_id: "t-old" }];
    expect(serviceTaxRows([facial], choices, [ended], NOW, TORONTO)[0]).toMatchObject({ decided: true, taxId: null, endedLabel: "Old tax", preview: null });
  });
  it("a service with no price is listed without a preview", () => {
    const choices: ServiceChoiceRow[] = [{ service_id: "svc-1", choice: "named_tax", studio_tax_id: "t-hst" }];
    expect(serviceTaxRows([{ ...facial, price_cents: null }], choices, [hst], NOW, TORONTO)[0]).toMatchObject({ taxId: "t-hst", preview: null });
  });
});
