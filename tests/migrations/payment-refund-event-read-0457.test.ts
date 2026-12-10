import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

// 0457 (HON-122): SOURCE contract. Behaviour is proved on a real database by tests/db/payment-refund-event-read-0457.db.test.ts.

const UP = readFileSync("supabase/migrations/0457_payment_refund_event_read.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0457_payment_refund_event_read.down.sql", "utf8");
const code = (s: string) => s.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
const U = code(UP);
const D = code(DOWN);

describe("0457 is shaped like a sealed migration", () => {
  it("opens its own transaction and arms lock_timeout inside it", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout = '5s'"));
    }
  });
  // The current maximum's own test may pin this; it is the one place, and it moves on with the next migration (CLAUDE.md section 2).
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0457")).toBe(true);
  });
});

describe("0457 up", () => {
  it("adds one read-only function and changes no table, policy or table grant", () => {
    expect([...U.matchAll(/create (or replace )?function/g)]).toHaveLength(1);
    expect(U).toMatch(/create function public\.read_payment_refund_for_event\(p_refund_id uuid, p_stripe_refund_id text\)/);
    expect(U).toMatch(/language sql stable security definer set search_path = pg_catalog, pg_temp/);
    expect(U).not.toMatch(/\b(insert|update|delete)\b[^;]*\bpublic\./i);
    expect(U).not.toMatch(/alter table|create policy|drop policy|grant [a-z, ]+ on (table )?public\./i);
  });
  it("returns no free-text column", () => {
    const sel = U.slice(U.indexOf("select r.id"), U.indexOf("from public.payment_refunds"));
    expect(sel).not.toMatch(/reason|failure_message|note/);
  });
  it("revokes EXECUTE from public, anon, authenticated and service_role by name, then grants service_role only", () => {
    const fn = "public.read_payment_refund_for_event(uuid, text)";
    expect(U).toContain(`revoke all privileges on function ${fn} from public, anon, authenticated, service_role;`);
    expect(U).toContain(`grant execute on function ${fn} to service_role;`);
    expect([...U.matchAll(/^grant /gm)]).toHaveLength(1);
    expect(U.indexOf("revoke all privileges")).toBeLessThan(U.indexOf("grant execute"));
  });
});

describe("0457 down", () => {
  it("drops only the function", () => {
    expect(D).toMatch(/drop function if exists public\.read_payment_refund_for_event\(uuid, text\);/);
    expect([...D.matchAll(/\bdrop\b/g)]).toHaveLength(1);
  });
});
