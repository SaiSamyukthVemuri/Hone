import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(p, "utf8");

describe("the page and 0301 count the same readings: live (not deleted) ones", () => {
  it("the page loads only live entries (migration 0114 voided passes are excluded)", () => {
    const q = read("lib/supabase/queries.ts");
    const at = q.indexOf('.from("electrolysis_entries")');
    expect(at).toBeGreaterThan(-1);
    expect(q.slice(at, at + 260)).toMatch(/\.is\("deleted_at", null\)/);
  });
  it("0301's legacy-readings read ignores soft-deleted entries", () => {
    const m = read("supabase/migrations/0301_session_block_machine_identity.sql");
    const at = m.indexOf("from public.electrolysis_entries e");
    expect(at).toBeGreaterThan(-1);
    expect(m.slice(at, at + 260)).toMatch(/e\.deleted_at is null/);
  });
  it("both read the same entry columns the host's lock lists", () => {
    const host = read("app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx");
    const m = read("supabase/migrations/0301_session_block_machine_identity.sql");
    for (const col of ["thermolysis_intensity_percent", "thermolysis_duration_seconds", "galvanic_ma", "galvanic_duration_seconds", "units_of_lye"]) {
      expect(host, `host lock lists ${col}`).toContain(`firstEntry?.${col} != null`);
      expect(m, `0301 lists ${col}`).toContain(`e.${col} is not null`);
    }
  });
});
