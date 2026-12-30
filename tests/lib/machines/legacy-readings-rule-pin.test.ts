import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(p, "utf8");
describe("the page and 0301 count the same readings: live (not deleted) ones", () => {
  it("the page loads only live entries (migration 0114 voided passes are excluded)", () => {
    const q = read("lib/supabase/queries.ts");
    const start = q.indexOf("export async function getSessionWithBlocks(");
    expect(start).toBeGreaterThan(-1);
    const end = q.indexOf(".maybeSingle()", start);
    expect(end).toBeGreaterThan(start);
    const chart = q.slice(start, end);
    expect(chart).toContain("passes:electrolysis_entries(*)");
    expect(chart).toContain("pass_total:electrolysis_entries(count)");
    expect(chart).toContain('.is("passes.deleted_at", null)');
    expect(chart).toContain('.is("pass_total.deleted_at", null)');
  });
  it("0301's legacy-readings read ignores soft-deleted entries", () => {
    const m = read("supabase/migrations/0301_session_block_machine_identity.sql");
    const at = m.indexOf("from public.electrolysis_entries e");
    expect(at).toBeGreaterThan(-1);
    expect(m.slice(at, at + 260)).toMatch(/e\.deleted_at is null/);
  });
});
