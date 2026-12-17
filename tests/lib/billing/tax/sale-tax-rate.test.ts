import { describe, expect, it } from "vitest";
import {
  loadAppointmentSaleTax,
  saleTaxBreakdown,
  taxedTotalCents,
  type AppointmentSaleTax,
} from "@/lib/billing/tax/sale-tax-rate";
import { TAX_HISTORY_UNKNOWN_MESSAGE, TAX_TIMEZONE_MISSING_MESSAGE, TAX_UNAVAILABLE_MESSAGE } from "@/lib/billing/tax/refusal-messages";

const TAXED: AppointmentSaleTax = { kind: "taxed", label: "HST", rateMilliPct: 10000 };

describe("the tax on a price, added on top", () => {
  it("adds 10% to $80.00 to make $88.00", () => {
    expect(saleTaxBreakdown(8000, TAXED)).toEqual({ subtotalCents: 8000, taxCents: 800, totalCents: 8800, label: "HST" });
    expect(taxedTotalCents(8000, TAXED)).toBe(8800);
  });

  it("rounds half a cent up, as the database does", () => {
    expect(saleTaxBreakdown(5, TAXED).taxCents).toBe(1);
    expect(saleTaxBreakdown(15, TAXED).taxCents).toBe(2);
    expect(saleTaxBreakdown(4, TAXED).taxCents).toBe(0);
    expect(saleTaxBreakdown(1, { kind: "taxed", label: "HST", rateMilliPct: 13000 }).taxCents).toBe(0);
    expect(saleTaxBreakdown(200000, { kind: "taxed", label: "QST", rateMilliPct: 9975 }).taxCents).toBe(19950);
  });

  it("adds nothing when tax is off or the service is exempt", () => {
    expect(saleTaxBreakdown(8000, { kind: "off" })).toEqual({ subtotalCents: 8000, taxCents: 0, totalCents: 8000, label: null });
    expect(saleTaxBreakdown(8000, { kind: "taxed", label: null, rateMilliPct: null })).toEqual({
      subtotalCents: 8000, taxCents: 0, totalCents: 8000, label: null,
    });
  });
});

type Rpc = (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string } | null }>;
const admin = (rpc: Rpc) => ({ rpc }) as never;

describe("reading the tax for a visit", () => {
  it("is off, without asking for a rate, while the studio's tax is not active", async () => {
    const calls: string[] = [];
    const load = await loadAppointmentSaleTax(
      admin(async (name) => {
        calls.push(name);
        return { data: false, error: null };
      }),
      "studio-1",
      "appointment-1",
    );
    expect(load).toEqual({ kind: "off" });
    expect(calls).toEqual(["studio_tax_active"]);
  });

  it("returns the rate and label the database would use", async () => {
    const load = await loadAppointmentSaleTax(
      admin(async (name, args) => {
        if (name === "studio_tax_active") return { data: true, error: null };
        expect(args).toEqual({ p_studio_id: "studio-1", p_appointment_id: "appointment-1" });
        return { data: [{ result: "assessed", label: "HST", rate_milli_pct: 13000 }], error: null };
      }),
      "studio-1",
      "appointment-1",
    );
    expect(load).toEqual({ kind: "taxed", label: "HST", rateMilliPct: 13000 });
  });

  it("an exempt service is taxed at nothing, not off", async () => {
    const load = await loadAppointmentSaleTax(
      admin(async (name) =>
        name === "studio_tax_active"
          ? { data: true, error: null }
          : { data: [{ result: "assessed", label: null, rate_milli_pct: null }], error: null },
      ),
      "studio-1",
      "appointment-1",
    );
    expect(load).toEqual({ kind: "taxed", label: null, rateMilliPct: null });
  });

  it("refuses, never off, when tax is active and the rate cannot be read", async () => {
    const missing = await loadAppointmentSaleTax(
      admin(async (name) =>
        name === "studio_tax_active" ? { data: true, error: null } : { data: null, error: { code: "PGRST202" } },
      ),
      "studio-1",
      "appointment-1",
    );
    expect(missing).toEqual({ kind: "refused", message: TAX_UNAVAILABLE_MESSAGE });
    const noVisit = await loadAppointmentSaleTax(admin(async () => ({ data: true, error: null })), "studio-1", null);
    expect(noVisit).toEqual({ kind: "refused", message: TAX_UNAVAILABLE_MESSAGE });
    const tz = await loadAppointmentSaleTax(
      admin(async (name) =>
        name === "studio_tax_active"
          ? { data: true, error: null }
          : { data: [{ result: "timezone_missing", label: null, rate_milli_pct: null }], error: null },
      ),
      "studio-1",
      "appointment-1",
    );
    expect(tz).toEqual({ kind: "refused", message: TAX_TIMEZONE_MISSING_MESSAGE });
  });

  it("explains a visit whose date needs a tax Hone cannot determine (D-4), instead of showing no tax", async () => {
    const load = await loadAppointmentSaleTax(
      admin(async (name) =>
        name === "studio_tax_active"
          ? { data: true, error: null }
          : { data: [{ result: "tax_history_unknown", label: null, rate_milli_pct: null }], error: null },
      ),
      "studio-1",
      "appointment-1",
    );
    expect(load).toEqual({ kind: "refused", message: TAX_HISTORY_UNKNOWN_MESSAGE });
    expect(TAX_HISTORY_UNKNOWN_MESSAGE).toMatch(/before .* current tax started/);
  });

  it("refuses when it cannot tell whether tax is active", async () => {
    const load = await loadAppointmentSaleTax(admin(async () => ({ data: null, error: { code: "57014" } })), "studio-1", "appointment-1");
    expect(load).toEqual({ kind: "refused", message: TAX_UNAVAILABLE_MESSAGE });
  });
});
