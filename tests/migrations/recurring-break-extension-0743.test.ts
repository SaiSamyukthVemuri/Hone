import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";


const UP = readFileSync("supabase/migrations/0743_recurring_break_extension_and_closures.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0743_recurring_break_extension_and_closures.down.sql", "utf8");
const PREDECESSORS = [
  ["0297_calendar_source_lock_order.sql", "materialize_recurring_break_rule"],
  ["0139_scoped_conflict_lookup_and_rule_guard.sql", "find_recurring_break_conflict"],
  ["0134_practitioner_capacity_foundation.sql", "sync_blockout_to_calendar_reservation"],
  ["0137_scoped_blocks_and_breaks.sql", "sync_timed_block_to_calendar_reservation"],
  ["0137_scoped_blocks_and_breaks.sql", "sync_recurring_break_occurrence_to_calendar_reservation"],
  ["0384_rematerialize_reservations_actual_end.sql", "rematerialize_studio_reservations"],
  ["0152_actual_overlap_hard_buffer_soft.sql", "sync_appointment_to_calendar_reservation"],
  ["0220_receptionist_scheduling.sql", "cancel_appointment_core"],
] as const;

function bodies(sql: string, name: string): string[] {
  return [...sql.matchAll(new RegExp(`\\ncreate (?:or replace )?function public\\.${name}\\(`, "g"))].map((m) => {
    const quote = sql.slice(m.index!).match(/\$\w*\$/)![0];
    const open = sql.indexOf(quote, m.index!) + quote.length;
    return sql.slice(open, sql.indexOf(quote, open));
  });
}
const lastBody = (sql: string, name: string): string => bodies(sql, name).at(-1)!;
const BODY_0137 = lastBody(readFileSync("supabase/migrations/0137_scoped_blocks_and_breaks.sql", "utf8"), "rematerialize_studio_reservations");
const md5 = (s: string) => createHash("md5").update(s).digest("hex");

describe("0743 recurring break extension and closures", () => {
  it("opens its own transaction and arms lock_timeout inside it, in both directions", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';$/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("refuses to apply over any predecessor body other than the one on main", () => {
    for (const [file, name] of PREDECESSORS) {
      const prev = readFileSync(`supabase/migrations/${file}`, "utf8");
      const accepted = name === "rematerialize_studio_reservations" ? `${md5(lastBody(prev, name))} ${md5(BODY_0137)}` : md5(lastBody(prev, name));
      expect(UP).toContain(`'${accepted}'`);
    }
  });

  it("rolls back to exactly the predecessor bodies", () => {
    for (const [file, name] of PREDECESSORS) {
      const prev = readFileSync(`supabase/migrations/${file}`, "utf8");
      expect(bodies(DOWN, name)).toEqual(
        name === "rematerialize_studio_reservations" ? [lastBody(prev, name), BODY_0137] : [lastBody(prev, name)],
      );
    }
    expect(DOWN).toMatch(/drop function public\.extend_recurring_break_rule\(uuid, date\);/);
    expect(DOWN).toMatch(/drop function public\.materialize_recurring_break_rule_core\(uuid, date, date, boolean\);/);
    expect(DOWN).toMatch(/drop function public\.recurring_break_resources\(uuid, uuid\);/);
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(DOWN).toContain(`revoke execute on function public.cancel_appointment_core(text, uuid, uuid, uuid, text) from ${role};`);
    }
    expect(DOWN).not.toMatch(/delete from public\.studio_recurring_break_occurrences/);
  });

  it("grants the new commands per CLAUDE.md §5: helpers private, the cron command service-only", () => {
    for (const fn of [
      "materialize_recurring_break_rule_core(uuid, date, date, boolean)",
      "recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text[])",
      "write_break_reservations(uuid, uuid)",
      "recurring_break_resources(uuid, uuid)",
      "cancel_appointment_core(text, uuid, uuid, uuid, text)",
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
    const inserts = [...UP.matchAll(/insert into public\.studio_recurring_break_occurrences[\s\S]*?returning id/g)].map((m) => m[0]);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toContain("x.day, x.starts_at, x.ends_at");
    expect(inserts[0]).toContain("(d::date + v_rule.start_local_time) at time zone v_studio_tz as starts_at");
    expect(inserts[0]).toContain("(d::date + v_rule.end_local_time) at time zone v_studio_tz as ends_at");
    expect(UP).not.toMatch(/update public\.studio_recurring_break_occurrences/);
  });

  it("regrows a released booking's break copies through the one writer, on the booking's old resource", () => {
    const appt = lastBody(UP, "sync_appointment_to_calendar_reservation");
    expect(appt).toContain("perform public.write_break_reservations(r.id, v_old_rk);");
    expect(appt).not.toMatch(/acquire_studio_capacity_lock/);
    expect(lastBody(UP, "rematerialize_studio_reservations")).toContain("perform public.write_break_reservations(r.id);");
    expect(lastBody(UP, "sync_recurring_break_occurrence_to_calendar_reservation")).toContain(
      "perform public.write_break_reservations(new.id);",
    );
  });

  it("replaces a break copy inside one exception block, so a blocked insert keeps the old copy", () => {
    expect(lastBody(UP, "write_break_reservations")).toMatch(
      /begin\s+delete from public\.studio_calendar_reservations r\s[^;]*;\s+if v_best_s is not null then\s+insert into [^;]*;\s+end if;\s+exception when exclusion_violation then/,
    );
  });

  it("looks up overlaps through the exclusion constraint's range index", () => {
    for (const name of ["write_break_reservations", "recurring_break_scope_overlaps_reservation"]) {
      const body = lastBody(UP, name);
      expect(body).toContain("tstzrange(r.starts_at, r.ends_at, '[)') && tstzrange(");
      expect(body).not.toMatch(/r\.starts_at < /);
    }
  });

  it("takes the studio, then the breaks, before it frees a visit's time", () => {
    const appt = lastBody(UP, "sync_appointment_to_calendar_reservation");
    const order = ["from public.studios s where s.id = old.studio_id for key share", "perform 1 from public.studio_recurring_break_occurrences o", "delete from public.studio_calendar_reservations"];
    const at = order.map((s) => appt.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((x, y) => x - y));
  });

  it("changes only the locks of the staff cancel", () => {
    const before = lastBody(readFileSync("supabase/migrations/0220_receptionist_scheduling.sql", "utf8"), "cancel_appointment_core");
    const after = lastBody(UP, "cancel_appointment_core");
    const locks = /  -- Studio row, capacity lock[\s\S]*?perform public\.acquire_studio_capacity_lock\(p_studio_id\);\n/;
    expect(after).toMatch(/for no key update;\n  perform public\.acquire_studio_capacity_lock\(p_studio_id\);\n  select \* into v_appt/);
    expect(after.replace(locks, "")).toBe(before);
  });

  it("only deletes break occurrences that have not begun", () => {
    const deletes = [...UP.matchAll(/delete from public\.studio_recurring_break_occurrences[\s\S]*?;/g)].map((m) => m[0]);
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toContain("o.starts_at > now()");
  });
});
