import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0749")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0749_undo_outcome_fee_guard.down.sql", "utf8");
const M0400 = readFileSync("supabase/migrations/0400_visit_payment_followup.sql", "utf8");
const START = "create or replace function public.appointment_has_blocking_dependents(";
const body = (s: string) => s.slice(s.indexOf(START), s.indexOf("\n$$;", s.indexOf(START)) + 4);

describe("0749 refuses an undo while a cancellation or no-show fee is held", () => {
  it("is one transaction with a lock timeout, up and down, and states its rights by role", () => {
    expect(countVersion("0749")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f.match(/^(begin|commit);$/gm)).toEqual(["begin;", "commit;"]);
      expect(f.indexOf("\nbegin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
      for (const role of ["public", "anon", "authenticated"]) {
        expect(f).toContain(`revoke execute on function public.appointment_has_blocking_dependents(uuid, uuid) from ${role};`);
      }
      expect(stripComments(f).match(/^grant .*$/gm)).toEqual(["grant execute on function public.appointment_has_blocking_dependents(uuid, uuid) to service_role;"]);
    }
  });
  it("adds one check to the 0400 body and changes nothing else; the rollback restores it byte for byte", () => {
    expect(body(UP).replace(/  -- 0749\.[\s\S]*?  end if;\n\n/, "")).toBe(body(M0400));
    expect(body(DOWN)).toBe(body(M0400));
  });
});
