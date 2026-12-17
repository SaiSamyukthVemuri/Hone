import { describe, expect, it } from "vitest";
import { computeServiceLineTax } from "@/lib/billing/tax/engine";
import {
  adoptCreated,
  applyToAll,
  draftStorageKey,
  initialDraft,
  normalizeTaxName,
  parseStoredDraft,
  priceWithTax,
  rateErrors,
  reconcileDraft,
  type TaxSetupDraft,
} from "@/lib/billing/tax/setup-draft";

const NEW_HST = { kind: "new", key: "r1", label: "HST", ratePercent: "13", effectiveFrom: "2027-01-01" } as const;
const SERVICES = [
  { serviceId: "svc-1", name: "Facial", priceCents: 8000, choice: null },
  { serviceId: "svc-2", name: "Peel", priceCents: null, choice: null },
] as const;

function draft(over: Partial<TaxSetupDraft> = {}): TaxSetupDraft {
  return { schema: 1, step: 2, rates: [NEW_HST], registration: "", ratesConfirmed: true, assignments: {}, ...over };
}

describe("normalizeTaxName", () => {
  it.each([
    ["hst", "HST"],
    ["gst", "GST"],
    ["pst", "PST"],
    ["qst", "QST"],
    ["tvq", "TVQ"],
    ["vat", "VAT"],
    ["gst/pst", "GST/PST"],
    ["Ontario hst", "Ontario HST"],
    ["  gst  ", "GST"],
    ["sales tax", "sales tax"],
    ["Sales Tax", "Sales Tax"],
    ["hosting", "hosting"],
    ["vatican", "vatican"],
  ])("%s becomes %s", (raw, expected) => {
    expect(normalizeTaxName(raw)).toBe(expected);
  });
});

describe("priceWithTax", () => {
  it("uses the engine's own rounding for the before and after prices", () => {
    const engine = computeServiceLineTax({
      priceCents: 4999,
      choice: { kind: "named_tax", pricingMode: "exclusive", tax: { studioTaxId: "x", name: "HST", rateMilliPct: 13_000, registrationNumber: null } },
    });
    expect(engine.ok).toBe(true);
    if (!engine.ok) return;
    expect(priceWithTax(4999, 13_000)).toEqual({ beforeCents: 4999, taxCents: engine.value.taxCents, afterCents: engine.value.totalCents });
    expect(priceWithTax(4999, 13_000)).toEqual({ beforeCents: 4999, taxCents: 650, afterCents: 5649 });
  });

  it("rounds a half cent up, as receipts do (Sam, 7 Dec: tax is always added on top)", () => {
    expect(priceWithTax(50, 13_000)).toEqual({ beforeCents: 50, taxCents: 7, afterCents: 57 });
    expect(priceWithTax(250, 5000)).toEqual({ beforeCents: 250, taxCents: 13, afterCents: 263 });
  });

  it("returns null for a missing price or an unusable rate", () => {
    expect(priceWithTax(null, 13_000)).toBeNull();
    expect(priceWithTax(8000, null)).toBeNull();
  });
});

describe("rateErrors", () => {
  it("accepts a complete rate list", () => {
    expect(rateErrors(draft(), "CA")).toEqual({});
  });

  it("names each problem on its own field", () => {
    const errors = rateErrors(
      draft({ rates: [{ kind: "new", key: "r1", label: " ", ratePercent: "45", effectiveFrom: "" }], ratesConfirmed: false }),
      "CA",
    );
    expect(errors).toEqual({
      "r1.label": "Enter a tax name of up to 50 characters.",
      "r1.rate": "Enter a rate between 0.001% and 30%, with up to three decimals.",
      "r1.effectiveFrom": "Enter the date the tax starts.",
      confirm: "Confirm that the rates are correct before you continue.",
    });
  });

  it("requires at least one rate", () => {
    expect(rateErrors(draft({ rates: [] }), "CA")).toEqual({ rates: "Add at least one tax rate." });
  });

  it("checks a Canadian registration number only when one is entered", () => {
    expect(rateErrors(draft({ registration: "123456789RT0001" }), "CA")).toEqual({});
    expect(rateErrors(draft({ registration: "12345" }), "CA")).toEqual({
      registration: "Enter your GST/HST number like 123456789RT0001, or leave it blank.",
    });
    expect(rateErrors(draft({ registration: "WA-12345" }), "US")).toEqual({});
  });
});

describe("initialDraft and applyToAll", () => {
  it("starts on step 1 with one empty rate and every service unassigned", () => {
    const d = initialDraft({ rates: [], services: SERVICES, newKey: () => "r1" });
    expect(d.step).toBe(1);
    expect(d.rates).toEqual([{ kind: "new", key: "r1", label: "", ratePercent: "", effectiveFrom: "" }]);
    expect(d.assignments).toEqual({});
  });

  it("keeps earlier saved rates and service choices from a previous setup", () => {
    const d = initialDraft({
      rates: [{ id: "t-hst", label: "HST", rateMilliPct: 13_000, effectiveFrom: "2026-01-01" }],
      services: [{ serviceId: "svc-1", name: "Facial", priceCents: 8000, choice: "t-hst" }, { serviceId: "svc-2", name: "Peel", priceCents: null, choice: "exempt" }],
      newKey: () => "r1",
    });
    expect(d.rates).toEqual([{ kind: "existing", id: "t-hst", label: "HST", rateMilliPct: 13_000, effectiveFrom: "2026-01-01" }]);
    expect(d.assignments).toEqual({ "svc-1": "t-hst", "svc-2": "exempt" });
  });

  it("applies one rate to every service", () => {
    expect(applyToAll(draft(), SERVICES, "r1").assignments).toEqual({ "svc-1": "r1", "svc-2": "r1" });
  });
});

describe("stored drafts", () => {
  it("scopes the key to the studio and the signed-in person", () => {
    expect(draftStorageKey("studio-a", "user-1")).toBe("hone:tax-setup:v1:studio-a:user-1");
    expect(draftStorageKey("studio-a", "user-2")).not.toBe(draftStorageKey("studio-a", "user-1"));
  });

  it("round-trips a valid draft and rejects anything else", () => {
    const d = draft({ assignments: { "svc-1": "r1" } });
    expect(parseStoredDraft(JSON.stringify(d))).toEqual(d);
    expect(parseStoredDraft(null)).toBeNull();
    expect(parseStoredDraft("{not json")).toBeNull();
    expect(parseStoredDraft(JSON.stringify({ ...d, schema: 2 }))).toBeNull();
    expect(parseStoredDraft(JSON.stringify({ ...d, step: 7 }))).toBeNull();
    expect(parseStoredDraft(JSON.stringify({ ...d, rates: [{ kind: "new" }] }))).toBeNull();
  });

  it("drops saved rates and services the server no longer has", () => {
    const stored = draft({
      rates: [NEW_HST, { kind: "existing", id: "gone", label: "GST", rateMilliPct: 5000, effectiveFrom: "2026-01-01" }],
      assignments: { "svc-1": "gone", "svc-2": "r1", "svc-old": "r1" },
    });
    const live = reconcileDraft(stored, { rates: [], services: SERVICES });
    expect(live.rates).toEqual([NEW_HST]);
    expect(live.assignments).toEqual({ "svc-2": "r1" });
  });

  it("sends a restored draft back to the rates step, unconfirmed, when a saved rate it relied on is gone", () => {
    const gone = { kind: "existing" as const, id: "gone", label: "GST", rateMilliPct: 5000, effectiveFrom: "2026-01-01" };
    const onlyGone = reconcileDraft(draft({ step: 3, ratesConfirmed: true, rates: [gone], assignments: { "svc-1": "gone" } }), { rates: [], services: SERVICES });
    expect(onlyGone).toMatchObject({ step: 2, ratesConfirmed: false, rates: [], assignments: {} });
    const someGone = reconcileDraft(draft({ step: 4, ratesConfirmed: true, rates: [NEW_HST, gone] }), { rates: [], services: SERVICES });
    expect(someGone).toMatchObject({ step: 2, ratesConfirmed: false, rates: [NEW_HST] });
    const intact = draft({ step: 3, ratesConfirmed: true, rates: [NEW_HST, gone] });
    expect(reconcileDraft(intact, { rates: [{ id: "gone" } as never], services: SERVICES })).toMatchObject({ step: 3, ratesConfirmed: true });
    const early = draft({ step: 1, rates: [gone] });
    expect(reconcileDraft(early, { rates: [], services: SERVICES }).step).toBe(1);
  });
});

describe("adoptCreated", () => {
  it("turns rates the server created into saved rates and repoints their services", () => {
    const d = draft({ rates: [NEW_HST, { kind: "new", key: "r2", label: "GST", ratePercent: "5", effectiveFrom: "2027-01-01" }], assignments: { "svc-1": "r1", "svc-2": "r2" } });
    const next = adoptCreated(d, { r1: "t-hst" });
    expect(next.rates[0]).toEqual({ kind: "existing", id: "t-hst", label: "HST", rateMilliPct: 13_000, effectiveFrom: "2027-01-01" });
    expect(next.rates[1]).toEqual(d.rates[1]);
    expect(next.assignments).toEqual({ "svc-1": "t-hst", "svc-2": "r2" });
  });
});

describe("initialDraft registration", () => {
  it("starts from the studio's saved registration number", () => {
    expect(initialDraft({ rates: [], services: [], registration: "123456789RT0001", newKey: () => "r1" }).registration).toBe("123456789RT0001");
  });
});
