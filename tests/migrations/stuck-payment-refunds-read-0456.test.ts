import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { STUCK_REFUND_EVENT, STUCK_REFUND_REASON_NOT_SENT, STUCK_REFUND_REASON_UNSETTLED } from "@/lib/billing/stuck-refund-sweep";
import { isRepoMax } from "./helpers/migration-state";

// 0456 (HON-123): SOURCE contract. Behaviour is proved on a real database by tests/db/stuck-payment-refunds-0456.db.test.ts.

const UP = readFileSync("supabase/migrations/0456_stuck_payment_refunds_read.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0456_stuck_payment_refunds_read.down.sql", "utf8");
const code = (s: string) => s.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
const U = code(UP);
const D = code(DOWN);

describe("0456 is shaped like a sealed migration", () => {
  it("opens its own transaction and arms lock_timeout inside it", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout = '5s'"));
    }
  });
  // The current maximum's own test may pin this; it is the one place, and it moves on with the next migration (CLAUDE.md section 2).
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0456")).toBe(true);
  });
});

describe("0456 up", () => {
  it("adds one read-only function and changes no table, policy or table grant", () => {
    expect([...U.matchAll(/create (or replace )?function/g)]).toHaveLength(1);
    expect(U).toMatch(/create function public\.list_stuck_payment_refunds\(p_requested_before timestamptz, p_limit integer\)/);
    expect(U).toMatch(/language sql stable security definer set search_path = pg_catalog, pg_temp/);
    expect(U).not.toMatch(/\b(insert|update|delete)\b[^;]*\bpublic\./i);
    expect(U).not.toMatch(/alter table|create policy|drop policy|grant [a-z, ]+ on (table )?public\./i);
  });
  it("returns no free-text column", () => {
    const sel = U.slice(U.indexOf("select r.id"), U.indexOf("from public.payment_refunds"));
    expect(sel).not.toMatch(/reason|failure_message|note/);
  });
  it("skips a refund already alerted for its current stuck reason, using the sweep's own event and reason names", () => {
    const skip = U.slice(U.indexOf("not exists"), U.indexOf("order by"));
    expect(skip).toMatch(/from public\.ops_alerts a/);
    expect(skip).toContain(`a.event = '${STUCK_REFUND_EVENT}'`);
    expect(skip).toContain("a.safe_details->>'payment_refund_id' = r.id::text");
    expect(skip).toContain(`case when nullif(r.stripe_refund_id, '') is null then '${STUCK_REFUND_REASON_NOT_SENT}' else '${STUCK_REFUND_REASON_UNSETTLED}' end`);
  });
  it("revokes EXECUTE from public, anon, authenticated and service_role by name, then grants service_role only", () => {
    const fn = "public.list_stuck_payment_refunds(timestamptz, integer)";
    expect(U).toContain(`revoke all privileges on function ${fn} from public, anon, authenticated, service_role;`);
    expect(U).toContain(`grant execute on function ${fn} to service_role;`);
    expect([...U.matchAll(/^grant /gm)]).toHaveLength(1);
    expect(U.indexOf("revoke all privileges")).toBeLessThan(U.indexOf("grant execute"));
  });
});

describe("0456 down", () => {
  it("drops only the function", () => {
    expect(D).toMatch(/drop function if exists public\.list_stuck_payment_refunds\(timestamptz, integer\);/);
    expect([...D.matchAll(/\bdrop\b/g)]).toHaveLength(1);
  });
});
