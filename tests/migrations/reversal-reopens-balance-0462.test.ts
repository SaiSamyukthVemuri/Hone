import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

// 0462 (Sam, 12 Dec 2026; HON-128, HON-236; liability rule 12 Dec): SOURCE contract. Behaviour is proved on a real database by tests/db/reversal-reopens-balance-0462.db.test.ts.

const PREV = readFileSync("supabase/migrations/0394_visit_payment_commands.sql", "utf8");
const UP = readFileSync("supabase/migrations/0462_reversal_reopens_balance.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0462_reversal_reopens_balance.down.sql", "utf8");
const POSITION = /create (?:or replace )?function public\.visit_payment_position\(p_studio uuid, p_appointment uuid\)[\s\S]*?\nas \$\$([\s\S]*?)\$\$;\n/;
const body = (sql: string) => sql.match(POSITION)![1];
const md5 = (s: string) => createHash("md5").update(s).digest("hex");

describe("0462 is shaped like a sealed migration", () => {
  it("opens its own transaction and arms lock_timeout inside it", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout = '5s'"));
    }
  });
  // The current maximum's own test may pin this; it is the one place, and it moves on with the next migration (CLAUDE.md section 2).
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0462")).toBe(true);
  });
  it("depends on nothing held: it names no tax object", () => {
    expect(UP).not.toMatch(/sale_tax|studio_tax|reversed_tax_cents|request_payment_refund|finish_payment_refund/);
  });
});

describe("0462 up: one rule changes in visit_payment_position", () => {
  it("the new body is the 0394 body with a stamped reversal added to the succeeded price reductions", () => {
    const before = body(PREV);
    const after = body(UP);
    expect(after).not.toBe(before);
    expect(after.replace(/\n {4}-- Refunds that SUCCEEDED[^\n]*\n {4}--[^\n]*\n/, "\n").replace("(pr.kind = 'price_reduction' or pr.reversal_decision = 'client_owes')", "pr.kind = 'price_reduction'"))
      .toBe(before.replace(/\n {4}-- Price reductions that SUCCEEDED[^\n]*\n/, "\n"));
    expect(after).toMatch(/\(pr\.kind = 'price_reduction' or pr\.reversal_decision = 'client_owes'\) and pr\.status = 'succeeded'/);
    expect(after).not.toMatch(/paid_by_insurer|payer_unknown/);
  });
  it("guards on the 0394 body's md5 before the replace, and checks the new body's md5 after", () => {
    const guard = UP.indexOf(`md5(p.prosrc) = '${md5(body(PREV))}'`);
    const replace = UP.indexOf("create or replace function public.visit_payment_position(");
    const after = UP.indexOf(`md5(p.prosrc) = '${md5(body(UP))}'`);
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(replace);
    expect(after).toBeGreaterThan(replace);
  });
  it("every existing row is NULL (no decision, reopens nothing, asks nothing): the column is added with no default and no row write", () => {
    expect(UP).toMatch(/add column reversal_decision text,\n/);
    expect(UP.indexOf("add column reversal_decision")).toBeLessThan(UP.indexOf("create trigger payment_refunds_reversal_decision_trg"));
    const writes = [...UP.matchAll(/update public\.payment_refunds/g)].map((m) => m.index!);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toBeGreaterThan(UP.indexOf("create function public.decide_payment_reversal("));
  });
  it("LIABILITY RULE: an owner-recorded Hone reversal is stamped payer_unknown on insert, never client_owes; only the owner's command decides", () => {
    expect(UP).toContain("new.reversal_decision := case when new.kind = 'payment_reversal' and new.source = 'hone' and not new.legacy then 'payer_unknown' end;");
    expect(UP).not.toMatch(/:= [^;]*'client_owes'/);
    expect(UP).toContain("if old.reversal_decision is null or old.reversal_decision not in ('payer_unknown', 'paid_by_insurer')");
    expect(UP).toMatch(/before insert or update on public\.payment_refunds/);
    expect(UP).toMatch(/update public\.payment_refunds set reversal_decision = p_decision, reversal_decided_by_practitioner_id = actor where id = r\.id;/);
  });
  it("the trigger and visit_payment_position are internal; decide_payment_reversal is owner only: revoked from every role, granted to authenticated", () => {
    expect(UP).toContain("revoke all privileges on function public.payment_refunds_reversal_decision() from public, anon, authenticated, service_role;");
    expect(UP).toContain("revoke all privileges on function public.visit_payment_position(uuid, uuid) from public, anon, authenticated, service_role;");
    expect(UP).toContain("revoke all privileges on function public.decide_payment_reversal(uuid, uuid, text) from public, anon, authenticated, service_role;");
    expect([...UP.matchAll(/\bgrant\b[^;]*;/gi)].map((m) => m[0])).toEqual(["grant execute on function public.decide_payment_reversal(uuid, uuid, text) to authenticated;"]);
    expect(UP).toMatch(/actor := public\.session_actor_practitioner\(p_studio_id\);\n  if not public\.is_studio_owner\(p_studio_id\) then/);
  });
});

describe("0462 down", () => {
  it("restores the 0394 body byte for byte and refuses once any reversal has reopened a balance", () => {
    expect(body(DOWN)).toBe(body(PREV));
    expect(DOWN.indexOf("where reversal_decided_at is not null")).toBeLessThan(DOWN.indexOf("drop column reversal_decision"));
    expect(DOWN).toContain("drop function public.decide_payment_reversal(uuid, uuid, text);");
    expect(DOWN).toContain(`md5(p.prosrc) = '${md5(body(UP))}'`);
  });
});
