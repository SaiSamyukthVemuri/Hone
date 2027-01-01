import { describe, expect, it } from "vitest";
import { previewCommissions, type PayrollStatement } from "../lib/payroll/commission-preview";

const period = { studioId: "studio", currency: "cad", start: "2026-12-01", end: "2026-12-31" } as const;
const first: PayrollStatement = {
  studio_id: "studio", currency: "cad", practitioner_id: "a", id: "first",
  period_start: "2026-12-01", period_end: "2026-12-15", due_cents: 1234,
  finalized_at: "2026-12-16T00:00:00Z", carried_into: null, payment: null,
};
const second = { ...first, id: "second", period_start: "2026-12-16", period_end: "2026-12-31",
  finalized_at: "2027-01-01T00:00:00Z", due_cents: 567 };

describe("commission payroll preview", () => {
  it("orders frozen balances by practitioner and period without returning payment details", () => {
    const rows = Object.freeze([{ ...first, id: "third", practitioner_id: "b" }, second, first]);
    expect(previewCommissions(period, rows)).toEqual({
      ok: true, period, totalCents: 3035,
      lines: [
        { practitionerId: "a", statementIds: ["first", "second"], dueCents: 1801 },
        { practitionerId: "b", statementIds: ["third"], dueCents: 1234 },
      ],
    });
  });

  it("leaves settlements and negative carry to the commissions ledger", () => {
    expect(previewCommissions(period, [
      { ...first, payment: { id: "paid" } },
      { ...second, due_cents: -70 },
      { ...first, id: "carry", due_cents: -90, carried_into: "second" },
      { ...first, id: "zero", due_cents: 0 },
      { ...first, id: "old", period_start: "2026-11-01", period_end: "2026-11-30" },
    ])).toEqual({ ok: true, period, totalCents: 0, lines: [] });
  });

  it("rejects mixed studios and currencies without a partial result", () => {
    for (const change of [{ studio_id: "other" }, { currency: "usd" as const }]) {
      expect(previewCommissions(period, [first, { ...second, ...change }]))
        .toEqual({ ok: false, reason: "scope-mismatch" });
    }
  });

  it("rejects duplicate IDs even when one copy is already paid", () => {
    expect(previewCommissions(period, [{ ...first, payment: { id: "paid" } }, first]))
      .toEqual({ ok: false, reason: "duplicate" });
  });

  it("never prorates a statement or counts the same day twice", () => {
    expect(previewCommissions({ ...period, end: "2026-12-29" }, [first, second]))
      .toEqual({ ok: false, reason: "split-period" });
    expect(previewCommissions(period, [first, { ...second, period_start: first.period_end }]))
      .toEqual({ ok: false, reason: "overlap" });
  });

  it("rejects invalid dates, missing finalization, fractional cents and unsafe totals", () => {
    expect(previewCommissions({ ...period, start: "2026-11-31" }, []))
      .toEqual({ ok: false, reason: "invalid-period" });
    for (const change of [{ finalized_at: "" }, { due_cents: 0.5 }, { period_end: "2026-13-01" }]) {
      expect(previewCommissions(period, [{ ...first, ...change }]))
        .toEqual({ ok: false, reason: "invalid-statement" });
    }
    expect(previewCommissions(period, [first, { ...second, due_cents: Number.MAX_SAFE_INTEGER }]))
      .toEqual({ ok: false, reason: "overflow" });
  });
});
