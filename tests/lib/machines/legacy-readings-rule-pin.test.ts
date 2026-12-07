import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The page decides whether an area "holds legacy readings" from the entries it loads, and 0301 decides it from
// the entries in the database. The two lists must follow ONE rule: live (not deleted) readings. A soft-deleted entry is not a reading
// to either. If one side changes, this fails and the other must be looked at.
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
});
