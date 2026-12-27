import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";
import { shiftYearMonth } from "@/lib/finance/statement-period";
import { readRevenueBook } from "@/lib/practice-finance/repository";
import { CA, STUDIO, US, fakeSupabase, syntheticMonth, type Rows } from "./fixtures/synthetic-month";

const months = Array.from({ length: 24 }, (_, i) => shiftYearMonth("2025-01", i));

function recording(rows: Rows) {
  const db = fakeSupabase(() => rows) as SupabaseClient;
  const calls = vi.spyOn(db, "from");
  return { db, appointments: () => calls.mock.calls.filter(([table]) => table === "appointments").length };
}

function owner(timezone: string) {
  return { practitioner: { id: "p1", role: "owner" }, studio: { id: STUDIO, timezone, name: "Synthetic" } };
}

for (const region of [CA, US]) {
  it(`reads the entire Books window once and agrees with monthly statements in ${region.timezone}`, async () => {
    const rows = syntheticMonth(region);
    const who = owner(region.timezone);
    const baseline = recording(rows);
    const single = [];
    for (const month of months) single.push(await readRevenueBook(who, region.currency, [month], baseline.db));
    expect(baseline.appointments()).toBe(24);
    const batch = recording(rows);
    const actual = await readRevenueBook(who, region.currency, months, batch.db);
    expect(actual.entries.length).toBeGreaterThan(0);
    expect(actual).toEqual({ months: single.flatMap(b => b.months), entries: single.flatMap(b => b.entries) });
    expect(batch.appointments()).toBe(1);
  });
}

it("falls back to independent monthly caps when a shared read could be truncated", async () => {
  const rows = syntheticMonth(CA);
  const visit = rows.appointments[0];
  rows.appointments.push(...Array.from({ length: 1000 }, (_, i) => ({ ...visit, id: "excess" + i, starts_at: "2026-10-15T10:30:00Z" })));
  const who = owner(CA.timezone);
  const { db } = recording(rows);
  const actual = await readRevenueBook(who, "cad", ["2026-10", "2026-11"], db);
  const oct = await readRevenueBook(who, "cad", ["2026-10"], db);
  const nov = await readRevenueBook(who, "cad", ["2026-11"], db);
  expect(nov.entries.length).toBeGreaterThan(0);
  expect(actual).toEqual({ months: [...oct.months, ...nov.months], entries: nov.entries });
});

it("never opens a shared read for non-owners", async () => {
  const who = owner(CA.timezone);
  who.practitioner.role = "receptionist";
  const db = { from: vi.fn(() => { throw new Error("refused"); }) };
  await readRevenueBook(who, "cad", months, db as unknown as SupabaseClient);
  expect(db.from).not.toHaveBeenCalled();
});
