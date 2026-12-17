import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 0524 (QA-P5-01, QA-P5-02): SOURCE contract. Behaviour is proved on a real database by
// tests/db/qa-recurring-break-horizon.db.test.ts and tests/db/qa-pd-p5-01-break-precedence.db.test.ts.

const UP = readFileSync("supabase/migrations/0524_recurring_break_extension_and_closures.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0524_recurring_break_extension_and_closures.down.sql", "utf8");
const PREDECESSORS = [
  ["0297_calendar_source_lock_order.sql", "materialize_recurring_break_rule"],
  ["0139_scoped_conflict_lookup_and_rule_guard.sql", "find_recurring_break_conflict"],
  ["0134_practitioner_capacity_foundation.sql", "sync_blockout_to_calendar_reservation"],
  ["0137_scoped_blocks_and_breaks.sql", "sync_timed_block_to_calendar_reservation"],
  ["0137_scoped_blocks_and_breaks.sql", "sync_recurring_break_occurrence_to_calendar_reservation"],
  ["0384_rematerialize_reservations_actual_end.sql", "rematerialize_studio_reservations"],
  ["0152_actual_overlap_hard_buffer_soft.sql", "sync_appointment_to_calendar_reservation"],
] as const;

function lastBody(sql: string, name: string): string {
  const starts = [...sql.matchAll(new RegExp(`\\ncreate or replace function public\\.${name}\\(`, "g"))];
  const from = starts.at(-1)!.index!;
  const open = sql.indexOf("$$", from) + 2;
  return sql.slice(open, sql.indexOf("$$", open));
}
const md5 = (s: string) => createHash("md5").update(s).digest("hex");

describe("0524 recurring break extension and closures", () => {
  it("opens its own transaction and arms lock_timeout inside it, in both directions", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';$/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("refuses to apply over any predecessor body other than the one on main", () => {
    for (const [file, name] of PREDECESSORS) {
      const prev = readFileSync(`supabase/migrations/${file}`, "utf8");
      expect(UP).toContain(`'${md5(lastBody(prev, name))}'`);
    }
  });

  it("rolls back to exactly the predecessor bodies", () => {
    for (const [file, name] of PREDECESSORS) {
      const prev = readFileSync(`supabase/migrations/${file}`, "utf8");
      expect(lastBody(DOWN, name)).toBe(lastBody(prev, name));
    }
    expect(DOWN).toMatch(/drop function public\.extend_recurring_break_rule\(uuid, date\);/);
    expect(DOWN).toMatch(/drop function public\.materialize_recurring_break_rule_core\(uuid, date, date, boolean\);/);
    expect(DOWN).not.toMatch(/delete from public\.studio_recurring_break_occurrences/);
  });

  it("grants the new commands per CLAUDE.md §5: helpers private, the cron command service-only", () => {
    for (const fn of [
      "materialize_recurring_break_rule_core(uuid, date, date, boolean)",
      "recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text[])",
      "write_break_reservations(uuid, uuid)",
    ]) {
      for (const role of ["public", "anon", "authenticated", "service_role"]) {
        expect(UP).toContain(`revoke execute on function public.${fn} from ${role};`);
      }
      expect(UP).not.toContain(`grant execute on function public.${fn}`);
    }
    for (const role of ["public", "anon", "authenticated"]) {
      expect(UP).toContain(`revoke execute on function public.extend_recurring_break_rule(uuid, date) from ${role};`);
    }
    expect(UP).toContain("grant execute on function public.extend_recurring_break_rule(uuid, date) to service_role;");
  });

  it("keeps the occurrence at the rule's range: nothing writes a trimmed time into the occurrence", () => {
    const inserts = [...UP.matchAll(/insert into public\.studio_recurring_break_occurrences[\s\S]*?values\s*\(([\s\S]*?)\)/g)].map((m) => m[1]);
    expect(inserts.length).toBeGreaterThan(0);
    for (const v of inserts) expect(v.trim().endsWith("v_iter, v_starts_at, v_ends_at")).toBe(true);
    expect(UP).not.toMatch(/update public\.studio_recurring_break_occurrences/);
  });

  it("regrows a released booking's break copies through the one writer, on the booking's old resource", () => {
    const appt = lastBody(UP, "sync_appointment_to_calendar_reservation");
    expect(appt).toContain("perform public.write_break_reservations(r.id, v_old_rk);");
    expect(appt).not.toMatch(/acquire_studio_capacity_lock|for (no key )?update/);
    expect(lastBody(UP, "rematerialize_studio_reservations")).toContain("perform public.write_break_reservations(r.id);");
    expect(lastBody(UP, "sync_recurring_break_occurrence_to_calendar_reservation")).toContain(
      "perform public.write_break_reservations(new.id);",
    );
  });

  it("only deletes break occurrences that have not begun", () => {
    const deletes = [...UP.matchAll(/delete from public\.studio_recurring_break_occurrences[\s\S]*?;/g)].map((m) => m[0]);
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toContain("o.starts_at > now()");
  });
});
