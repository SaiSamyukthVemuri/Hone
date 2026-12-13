import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

// 0477 (HON-255): SOURCE contract for the claim change and its down file. Behaviour is proved on a real database by
// tests/db/hon255-visit-charge-claim.db.test.ts.

const PREV = readFileSync("supabase/migrations/0187_appointment_settlement.sql", "utf8");
const UP = readFileSync("supabase/migrations/0477_visit_charge_claim_once.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0477_visit_charge_claim_once.down.sql", "utf8");
const claimBody = (sql: string) =>
  sql.match(/\ncreate or replace function public\.claim_session_payment_charge_attempt\([\s\S]*?\nas \$\$([\s\S]*?)\$\$;\n/)![1];
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const BLOCK_START = "  -- 0477 (HON-255). ONE CARD CHARGE PER UNBILLED VISIT";
const CLAIM_UPDATE = "  -- Claim. The conditional UPDATE on status='ready' is the second";

describe("0477 is shaped like a sealed migration", () => {
  it("opens its own transaction and arms lock_timeout inside it", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout = '5s'"));
    }
  });
  // The current maximum's own test may pin this; it is the one place, and it moves on with the next migration (CLAUDE.md section 2).
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0477")).toBe(true);
  });
});

describe("0477 up: the 0187 claim body plus exactly one refusal before the claim update", () => {
  it("adds one block, placed after every short-circuit and right before the ready -> pending_stripe update", () => {
    const prev = claimBody(PREV);
    const next = claimBody(UP);
    const start = next.indexOf(BLOCK_START);
    const end = next.indexOf(CLAIM_UPDATE);
    expect(start).toBeGreaterThan(next.indexOf("'already_pending'::text"));
    expect(start).toBeGreaterThan(next.indexOf("'already_succeeded'::text"));
    expect(next.slice(0, start) + next.slice(end)).toBe(prev);
  });
  it("refuses with the existing not_ready result, never a new result code", () => {
    const next = claimBody(UP);
    const block = next.slice(next.indexOf(BLOCK_START), next.indexOf(CLAIM_UPDATE));
    expect([...block.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1])).toEqual(["not_ready"]);
    expect(block).toContain("v_row.visit_bill_id is null");
    expect(block).toContain("v_row.charge_reason = 'session_payment'");
  });
  it("guards on the 0187 body's md5 before the replace, and on its own body's md5 after", () => {
    const guard = UP.indexOf(`<> '${md5(claimBody(PREV))}'`);
    const replace = UP.indexOf("create or replace function public.claim_session_payment_charge_attempt(");
    const after = UP.indexOf(`<> '${md5(claimBody(UP))}'`);
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(replace);
    expect(after).toBeGreaterThan(replace);
  });
  it("grants the helper to nobody and the claim to service_role only", () => {
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(UP).toContain(`revoke all privileges on function public.visit_card_money_elsewhere(uuid, uuid, uuid, boolean) from ${role};`);
    }
    expect(UP).not.toMatch(/grant [^;]*visit_card_money_elsewhere/);
    for (const role of ["public", "anon", "authenticated"]) {
      expect(UP).toContain(`revoke execute on function public.claim_session_payment_charge_attempt(uuid, uuid, text) from ${role};`);
    }
    expect(UP.match(/^grant .*$/gm)).toEqual([
      "grant execute on function public.claim_session_payment_charge_attempt(uuid, uuid, text) to service_role;",
    ]);
  });
});

describe("0477 down", () => {
  it("restores the 0187 claim body byte for byte and checks it after the replace", () => {
    expect(claimBody(DOWN)).toBe(claimBody(PREV));
    expect(DOWN.indexOf(`<> '${md5(claimBody(UP))}'`)).toBeLessThan(DOWN.indexOf("create or replace function"));
    expect(DOWN.lastIndexOf(`<> '${md5(claimBody(PREV))}'`)).toBeGreaterThan(DOWN.indexOf("create or replace function"));
  });
  it("drops the helper and keeps the claim service_role only", () => {
    expect(DOWN).toContain("drop function public.visit_card_money_elsewhere(uuid, uuid, uuid, boolean);");
    expect(DOWN).toContain("grant execute on function public.claim_session_payment_charge_attempt(uuid, uuid, text) to service_role;");
  });
});
