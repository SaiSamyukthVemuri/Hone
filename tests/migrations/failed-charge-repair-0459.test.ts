import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

// 0459 (HON-196): SOURCE contract for the migration and its down file. Behaviour is proved on a real database by
// tests/db/failed-charge-repair-0459.db.test.ts; this file pins what a database run cannot see in a diff.

const UP_PATH = "supabase/migrations/0459_failed_charge_repair.sql";
const DOWN_PATH = "supabase/rollbacks/0459_failed_charge_repair.down.sql";
const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : "");
const UP = read(UP_PATH);
const DOWN = read(DOWN_PATH);
const code = (s: string) => s.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
const U = code(UP);
const D = code(DOWN);
const GUARD_0438 = readFileSync("supabase/migrations/0438_charge_attempt_status_transitions.sql", "utf8");

describe("0459 is shaped like a sealed migration", () => {
  // The current maximum's own test may pin this; it is the one place, and it moves on with the next migration (CLAUDE.md section 2).
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0459")).toBe(true);
  });
  it("both files exist", () => {
    expect(existsSync(UP_PATH), UP_PATH).toBe(true);
    expect(existsSync(DOWN_PATH), DOWN_PATH).toBe(true);
  });
  it("opens its own transaction and arms lock_timeout inside it", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout = '5s'"));
    }
  });
  it("says in its header that it applies only after 0438 is on production, and refuses to run without 0438's guard", () => {
    expect(UP.slice(0, 1500)).toMatch(/APPLY AFTER 0438/);
    expect(U.indexOf("0459 refuses to run")).toBeGreaterThan(-1);
    expect(U.indexOf("0459 refuses to run")).toBeLessThan(U.indexOf("create table"));
    expect(U).toContain("to_regprocedure('public.payment_charge_attempts_status_transition_guard()')");
  });
});

describe("0459 up", () => {
  it("never disables the guard trigger, never uses replica mode, and never edits 0438", () => {
    expect(U).not.toMatch(/disable trigger/i);
    expect(U).not.toMatch(/session_replication_role/i);
    expect(U).not.toMatch(/drop trigger/i);
    expect(GUARD_0438).toContain("create function public.payment_charge_attempts_status_transition_guard()");
  });
  it("the replacement guard keeps every 0438 move and adds failed -> succeeded only with a same-transaction repair row", () => {
    const fn = U.slice(U.indexOf("create or replace function public.payment_charge_attempts_status_transition_guard()"));
    expect(fn).toContain("(old.status = 'ready' and new.status in ('pending_stripe', 'succeeded', 'failed', 'cancelled', 'blocked'))");
    expect(fn).toContain("(old.status = 'pending_stripe' and new.status in ('succeeded', 'failed'))");
    expect(fn).toMatch(/old\.status = 'failed' and new\.status = 'succeeded'\s+and exists \(select 1 from public\.payment_charge_repairs r where r\.attempt_id = new\.id and r\.txid = pg_catalog\.txid_current\(\)\)/);
  });
  it("revokes by name: the guard from every API role, the command from public, anon and authenticated, granted to service_role only", () => {
    expect(U).toMatch(/revoke all privileges on function public\.payment_charge_attempts_status_transition_guard\(\) from public, anon, authenticated, service_role;/);
    expect(U).toMatch(/revoke all privileges on function public\.repair_failed_charge_as_paid\(uuid, uuid, text, jsonb\) from public, anon, authenticated;/);
    expect(U).toMatch(/grant execute on function public\.repair_failed_charge_as_paid\(uuid, uuid, text, jsonb\) to service_role;/);
  });
  it("the audit table is closed to every client role and read-only for service_role", () => {
    expect(U).toMatch(/alter table public\.payment_charge_repairs enable row level security;/);
    expect(U).toMatch(/revoke all on table public\.payment_charge_repairs from public, anon, authenticated, service_role;/);
    expect(U).toMatch(/grant select on table public\.payment_charge_repairs to service_role;/);
    expect(U).not.toMatch(/create policy/i);
  });
  it("the command takes the appointment lock before the row lock (the 0187 order)", () => {
    const fn = U.slice(U.indexOf("create function public.repair_failed_charge_as_paid"));
    expect(fn.indexOf("pg_advisory_xact_lock(public.appointment_settlement_lock_key(")).toBeGreaterThan(-1);
    expect(fn.indexOf("pg_advisory_xact_lock(public.appointment_settlement_lock_key(")).toBeLessThan(fn.indexOf("for update"));
  });
  it("cannot commit a half state", () => {
    const after = U.slice(U.indexOf("$after$"));
    for (const needle of ["0459 refuses to commit", "service_role", "anon", "authenticated"]) expect(after).toContain(needle);
  });
});

describe("0459 down (emergency only)", () => {
  it("restores the 0438 guard body exactly, and refuses while any repair is recorded", () => {
    const body = (s: string) => {
      const i = s.indexOf("as $$");
      return s.slice(i, s.indexOf("$$;", i + 5) + 3).replace(/\s+/g, " ");
    };
    const downFn = D.slice(D.indexOf("create or replace function public.payment_charge_attempts_status_transition_guard()"));
    expect(body(downFn)).toBe(body(GUARD_0438.slice(GUARD_0438.indexOf("create function public.payment_charge_attempts_status_transition_guard()"))));
    expect(D.indexOf("0459 down refuses to run")).toBeLessThan(D.indexOf("drop function"));
    expect(D).toMatch(/from public\.payment_charge_repairs/);
    expect(DOWN.slice(0, 900)).toMatch(/EMERGENCY ONLY/);
  });
});
