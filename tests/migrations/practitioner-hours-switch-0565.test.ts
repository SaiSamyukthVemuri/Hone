import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";
const UP = readFileSync("supabase/migrations/0565_practitioner_hours_switch.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0565_practitioner_hours_switch.down.sql", "utf8");
const code = (s: string) => s.replace(/--[^\n]*/g, "");
const topLevel = (s: string) => code(s).replace(/\$\$[\s\S]*?\$\$/g, "$$$$");
const body = (src: string, name: string) => {
  const i = src.indexOf(`create or replace function public.${name}(`);
  return src.slice(i, src.indexOf("\n$$;", i) + 4);
};
const source = (file: string, name: string) => body(readFileSync(`supabase/migrations/${file}`, "utf8"), name);
const READERS: [string, string][] = [
  ["0152_actual_overlap_hard_buffer_soft.sql", "validate_appointment_availability"],
  ["0219_public_practitioner_selection.sql", "public_booking_slot_candidates_for_practitioner"],
  ["0222_public_practitioner_booking_command.sql", "validate_public_booking_slot_v2"],
  ["0171_public_reschedule_command_v2.sql", "validate_public_reschedule_slot"],
  ["0209_public_slot_candidate_buffer_window.sql", "public_reschedule_slot_candidates"],
  ["0135_practitioner_availability.sql", "guard_availability_practitioner_scope"],
  ["0150_single_row_schedule_writers_locked.sql", "validate_schedule_scope"],
];
describe("0565 is shaped like a sealed migration", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0565")).toBe(true);
  });
  it("says it must be applied before the application change ships", () => {
    expect(UP).toMatch(/^-- ORDER: apply this BEFORE the application change ships$/m);
  });
  it("opens its own transaction and arms lock_timeout inside it, up and down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });
  it("adds one column, OFF by default, and no table, trigger, policy, index or data statement", () => {
    expect(code(UP)).toMatch(/add column if not exists practitioner_hours_enabled boolean not null default false/);
    expect(topLevel(UP)).not.toMatch(/\b(create|drop)\s+(table|trigger|policy|index|type)\b/i);
    expect(topLevel(UP)).not.toMatch(/\b(insert\s+into|update\s+public|delete\s+from)\b/i);
  });
  it("each reader is its source verbatim except the window gate, which asks the one helper", () => {
    for (const [file, name] of READERS) {
      const before = source(file, name);
      const after = body(UP, name);
      expect(after, name).toMatch(/studio_practitioner_hours_on\(/);
      const normalise = (s: string) =>
        s
          .split("\n")
          .filter((l) => !/v_hours(_on)?\s+boolean;|v_hours(_on)? :=|-- 0565|-- eligibility and the collision resource stay on capacity\.|-- resource stays on capacity\.|-- owner's separate practitioner-hours switch is on|-- decides eligibility, the buffer scope and every resource key below\./.test(l))
          .join("\n")
          .replace(/v_hours_on/g, "v_cap_on")
          .replace(/studio_practitioner_hours_on\(/g, "studio_capacity_enabled(")
          .replace("if v_cap or (v_hours and p_practitioner_id is not null) then", "if v_cap then")
          .replace("if v_cap and p_service_id is not null and not exists (", "if p_service_id is not null and not exists (")
          .replace("if v_cap and not exists (", "if not exists (")
          .replace("practitioner hours (or capacity)", "practitioner capacity");
      expect(normalise(after), name).toBe(before);
    }
  });
  it("collision scope and resource keys still follow capacity, never the hours switch", () => {
    for (const [, name] of READERS) {
      expect(code(body(UP, name)), name).not.toMatch(/when not v_hours/);
    }
    expect(code(body(UP, "validate_appointment_availability"))).toMatch(/appointment_buffer_conflict\(\s*p_studio_id, p_practitioner_id, v_cap,/);
  });
  it("active membership and eligibility stay capacity rules in the internal validator (time-only moves of an inactive holder)", () => {
    const b = code(body(UP, "validate_appointment_availability"));
    expect(b).toMatch(/if v_cap and not exists \(\s*select 1 from public\.practitioners pr/);
    expect(b).toMatch(/if v_cap and p_service_id is not null and not exists \(/);
  });
  it("the reschedule membership gate reads the same window as the reschedule validator", () => {
    for (const name of ["validate_public_reschedule_slot", "public_reschedule_slot_candidates"]) {
      expect(code(body(UP, name)), name).toMatch(/v_hours_on := public\.studio_practitioner_hours_on\(p_studio_id\) and p_practitioner_id is not null;/);
    }
  });
  it("new functions are SECURITY DEFINER, pinned search_path, service_role only", () => {
    for (const fn of ["studio_practitioner_hours_on", "set_practitioner_hours_enabled"]) {
      const b = body(UP, fn);
      expect(b, fn).toMatch(/security definer/);
      expect(b, fn).toMatch(/set search_path = pg_catalog, pg_temp/);
    }
    for (const verb of ["from public", "from anon", "from authenticated", "to service_role"]) {
      expect(UP).toContain(`execute on function %s ${verb}`);
    }
    expect(code(UP)).not.toMatch(/grant execute[^;]*to (anon|authenticated|public)/i);
  });
  it("the switch is owner-only, through 0150's owner gate", () => {
    expect(code(body(UP, "set_practitioner_hours_enabled"))).toMatch(/lock_studio_and_assert_owner\(p_studio_id, p_actor_practitioner_id\)/);
  });
  it("the down file restores every reader verbatim and drops the switch", () => {
    for (const [file, name] of READERS) expect(body(DOWN, name), name).toBe(source(file, name));
    expect(code(DOWN)).toMatch(/drop function if exists public\.set_practitioner_hours_enabled\(/);
    expect(code(DOWN)).toMatch(/drop function if exists public\.studio_practitioner_hours_on\(/);
    expect(code(DOWN)).toMatch(/drop column if exists practitioner_hours_enabled/);
  });
});
