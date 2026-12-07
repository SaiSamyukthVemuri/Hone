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
  it("rounds the tax half up to the cent", () => {
    expect(taxPreview(12345, qst)).toBe("$123.45 + $12.31 QST = $135.76");
  });
});

describe("serviceTaxRows", () => {
  it("a taxed service shows its tax and the added-on-top preview", () => {
    const choices: ServiceChoiceRow[] = [{ service_id: "svc-1", choice: "named_tax", studio_tax_id: "t-hst" }];
    expect(serviceTaxRows([facial], choices, [hst], NOW, TORONTO)).toEqual([
      { serviceId: "svc-1", name: "Facial", taxId: "t-hst", preview: "$80.00 + $8.00 HST = $88.00", starts: null },
    ]);
  });
  it("a service with no choice, or exempt, is not taxed and shows no preview", () => {
    const choices: ServiceChoiceRow[] = [{ service_id: "svc-2", choice: "exempt", studio_tax_id: null }];
    expect(serviceTaxRows([facial, peel], choices, [hst], NOW, TORONTO)).toEqual([
      { serviceId: "svc-1", name: "Facial", taxId: null, preview: null, starts: null },
      { serviceId: "svc-2", name: "Peel", taxId: null, preview: null, starts: null },
    ]);
  });
  it("a service taxed with a tax that starts later says when it starts", () => {
    const choices: ServiceChoiceRow[] = [{ service_id: "svc-1", choice: "named_tax", studio_tax_id: "t-qst" }];
    expect(serviceTaxRows([facial], choices, [qst], NOW, TORONTO)[0]).toMatchObject({ taxId: "t-qst", starts: "Starts Jan 1, 2027" });
  });
  it("a service pointed at a tax that has ended reads as not taxed", () => {
    const choices: ServiceChoiceRow[] = [{ service_id: "svc-1", choice: "named_tax", studio_tax_id: "t-old" }];
    expect(serviceTaxRows([facial], choices, [ended], NOW, TORONTO)[0]).toMatchObject({ taxId: null, preview: null });
  });
  it("a service with no price is listed without a preview", () => {
    const choices: ServiceChoiceRow[] = [{ service_id: "svc-1", choice: "named_tax", studio_tax_id: "t-hst" }];
    expect(serviceTaxRows([{ ...facial, price_cents: null }], choices, [hst], NOW, TORONTO)[0]).toMatchObject({ taxId: "t-hst", preview: null });
  });
});
