import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";
const UP = readFileSync("supabase/migrations/0564_practitioner_self_availability.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0564_practitioner_self_availability.down.sql", "utf8");
const ACTIONS = readFileSync("app/(app)/settings/availability/actions.ts", "utf8");
const code = (s: string) => s.replace(/--[^\n]*/g, "");
const topLevel = (s: string) => code(s).replace(/\$\$[\s\S]*?\$\$/g, "$$$$");
const body = (src: string, start: string) => src.slice(src.indexOf(start), src.indexOf("\n$$;", src.indexOf(start)) + 4);
const NEW = [
  "schedule_editor_allowed",
  "lock_studio_and_assert_schedule_editor",
  "save_weekly_availability_as",
  "create_recurring_break_rule_as",
  "update_recurring_break_rule_as",
  "delete_recurring_break_rule_as",
];
const REDEFINED = [
  "upsert_availability_day_locked",
  "delete_availability_day_locked",
  "upsert_availability_override_locked",
  "delete_availability_override_locked",
];
describe("0564 is shaped like a sealed migration", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0564")).toBe(true);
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
  it("only defines functions: no table, column, trigger, policy, index or data statement", () => {
    expect(topLevel(UP)).not.toMatch(/\b(create|alter|drop)\s+(table|trigger|policy|index|type)\b/i);
    expect(topLevel(UP)).not.toMatch(/\b(insert\s+into|update\s+public|delete\s+from)\b/i);
    const defined = [...code(UP).matchAll(/create or replace function public\.(\w+)/g)].map((m) => m[1]).sort();
    expect(defined).toEqual([...NEW, ...REDEFINED].sort());
  });
  it("every function is SECURITY DEFINER with a pinned search_path, and service_role only", () => {
    for (const fn of [...NEW, ...REDEFINED]) {
      const b = body(UP, `function public.${fn}(`);
      expect(b, fn).toMatch(/security definer/);
      expect(b, fn).toMatch(/set search_path = pg_catalog, pg_temp/);
      expect(UP, fn).toMatch(new RegExp(`'public\\.${fn}\\(`));
    }
    for (const verb of ["revoke execute on function %s from public", "revoke execute on function %s from anon", "revoke execute on function %s from authenticated", "grant execute on function %s to service_role"]) {
      expect(UP).toContain(verb);
    }
    expect(code(UP)).not.toMatch(/grant execute[^;]*to (anon|authenticated|public)/i);
  });
  it("the redefined writers use the editor preamble, not the owner-only one", () => {
    for (const fn of REDEFINED) {
      const b = code(body(UP, `function public.${fn}(`));
      expect(b, fn).not.toMatch(/lock_studio_and_assert_owner/);
      expect(b, fn).toMatch(/schedule_editor/);
    }
  });
  it("break update and delete authorize against the rule's EXISTING scope", () => {
    for (const fn of ["update_recurring_break_rule_as", "delete_recurring_break_rule_as"]) {
      const b = code(body(UP, `function public.${fn}(`));
      expect(b, fn).toMatch(/select r\.practitioner_id into v_existing/);
      expect(b, fn).toMatch(/schedule_editor_allowed\(p_studio_id, p_actor_practitioner_id, v_existing\)/);
    }
  });
  it("the by-id override delete authorizes against the row's own scope", () => {
    const b = code(body(UP, "function public.delete_availability_override_locked("));
    expect(b).toMatch(/select o\.practitioner_id into v_scope/);
    expect(b).toMatch(/schedule_editor_allowed\(p_studio_id, p_actor_practitioner_id, v_scope\)/);
  });
  it("the down file restores the owner-only writers and drops every new function", () => {
    for (const fn of REDEFINED) {
      expect(code(body(DOWN, `function public.${fn}(`)), fn).toMatch(/lock_studio_and_assert_owner/);
    }
    for (const fn of NEW) expect(DOWN, fn).toMatch(new RegExp(`drop function if exists public\\.${fn}\\(`));
  });
  it("the server actions call the actor-gated front doors, never the ungated break commands", () => {
    for (const fn of ["save_weekly_availability_as", "create_recurring_break_rule_as", "update_recurring_break_rule_as", "delete_recurring_break_rule_as"]) {
      expect(ACTIONS).toContain(`"${fn}"`);
    }
    for (const fn of ["create_recurring_break_rule_and_materialize", "update_recurring_break_rule_and_rematerialize", '"delete_recurring_break_rule"']) {
      expect(ACTIONS).not.toContain(fn.startsWith('"') ? fn : `"${fn}"`);
    }
  });
});
