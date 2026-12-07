import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 0400: follow-up to 0393/0394 (two Codex P2s on #1827). Source contract; behaviour is proved in tests/db/visit-payment-followup-0400.db.test.ts.
const UP = readFileSync("supabase/migrations/0400_visit_payment_followup.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0400_visit_payment_followup.down.sql", "utf8");
const M0394 = readFileSync("supabase/migrations/0394_visit_payment_commands.sql", "utf8");
const M0177 = readFileSync("supabase/migrations/0177_postcare_write_boundary.sql", "utf8");
const code = (s: string) => s.replace(/--[^\n]*/g, "");
/** Top-level statements only: the function bodies (between $$ markers) legitimately contain DML, a DO block's checks included. */
const topLevel = (s: string) => code(s).replace(/\$\$[\s\S]*?\$\$/g, "$$$$");
const body = (src: string, start: string) => src.slice(src.indexOf(start), src.indexOf("\n$$;", src.indexOf(start)) + 4);
const FLAG = "function public.flag_payment_refund_review(";
const HELPER = "create or replace function public.appointment_has_blocking_dependents(";

describe("0400 is shaped like a sealed migration", () => {
  it("opens its own transaction and arms lock_timeout inside it, up and down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });
  it("only replaces two functions: no table, column, trigger, policy, index or data statement", () => {
    const c = code(UP);
    expect(topLevel(UP)).not.toMatch(/\b(create|alter|drop)\s+(table|trigger|policy|index|type)\b/i);
    expect(topLevel(UP)).not.toMatch(/\b(insert\s+into|update\s+public|delete\s+from)\b/i);
    expect([...c.matchAll(/create or replace function (public\.\w+)/g)].map((m) => m[1]).sort()).toEqual(["public.appointment_has_blocking_dependents", "public.flag_payment_refund_review"]);
  });
  it("re-states every ACL verb by name: nothing for anon, public or authenticated, service_role only", () => {
    const c = code(UP);
    expect(c).toMatch(/revoke all privileges on function public\.flag_payment_refund_review\([^)]*\) from public, anon, authenticated, service_role;/);
    expect(c).toMatch(/grant execute on function public\.flag_payment_refund_review\([^)]*\) to service_role;/);
    expect(c).toMatch(/revoke execute on function public\.appointment_has_blocking_dependents\(uuid, uuid\)\s+from public, anon, authenticated;/);
    expect(c).toMatch(/grant execute on function public\.appointment_has_blocking_dependents\(uuid, uuid\)\s+to service_role;/);
    expect(c).not.toMatch(/grant [^;]*\bto (anon|public|authenticated)\b/);
  });
});

describe("0400 changes exactly what it says and nothing else", () => {
  it("the new flag function equals the 0394 one except the ordering block and its two declarations", () => {
    const strip = (s: string) =>
      s
        .replace(/create or replace function/, "create function")
        .replace("  v_new_rank integer;\n  v_old_rank integer;\n", "")
        .replace(/    -- 0400\. ORDER BY[\s\S]*?      update public\.payment_refund_reviews/, "    if v_review.resolved_at is null and p_event_created >= v_review.stripe_event_created then\n      update public.payment_refund_reviews");
    // The second 0400 block (terminal evidence kept when no review exists) replaces the 0394 early 'ignored' return and its three guards; put the 0394 text back to compare.
    const orig = body(M0394, "create " + FLAG);
    const tail0394 = orig.slice(orig.indexOf("  if p_stripe_refund_status in ('failed', 'canceled') then\n    return query select 'ignored'"), orig.indexOf("  insert into public.payment_refund_reviews (studio_id"));
    const restoreTail = (s: string) => s.replace(/  -- 0400\. A FAILED or CANCELED event with no review yet[\s\S]*?(?<=\n)(?=  insert into public\.payment_refund_reviews \(studio_id, attempt_id, appointment_id, stripe_refund_id, stripe_refund_status, amount_cents, currency,\n\s+stripe_event_id, stripe_event_created, reason_code\)\n)/, () => tail0394);
    expect(restoreTail(strip(body(UP, "create or replace " + FLAG)))).toBe(orig);
  });
  it("a terminal event with no review is stored CLOSED (no alert, no open review) unless Hone already knows the refund", () => {
    const f = code(body(UP, "create or replace " + FLAG));
    expect(f).toContain("set resolved_at = now(), closed_code = case p_stripe_refund_status when 'failed' then 'auto_failed' else 'auto_canceled' end");
    expect(f).toContain("case p_stripe_refund_status when 'failed' then 'auto_failed' else 'auto_canceled' end");
    const block = f.slice(f.lastIndexOf("if p_stripe_refund_status in ('failed', 'canceled') then"));
    expect(block.slice(0, block.indexOf("return query select 'ignored'"))).not.toContain("ops_alerts");
    expect(f.indexOf("a.refund_status = 'succeeded'")).toBeLessThan(f.lastIndexOf("if p_stripe_refund_status in ('failed', 'canceled') then"));
  });
  it("orders by (time, rank) and never lets an unsettled status replace a settled one", () => {
    const f = code(body(UP, "create or replace " + FLAG));
    expect(f).toContain("when 'pending' then 1 when 'requires_action' then 2 else 3");
    expect(f).toContain("not (v_old_rank = 3 and v_new_rank < 3)");
    expect(f).toContain("p_event_created > v_review.stripe_event_created");
    expect(f).toContain("p_event_created = v_review.stripe_event_created and v_new_rank > v_old_rank");
    expect(f).not.toContain("p_event_created >= v_review.stripe_event_created");
  });
  it("the new helper equals the 0177 one plus ONE payment_state check over the three split-payment sources, before manual_fee", () => {
    const strip = (s: string) => s.replace(/  -- 0400\. Split-payment money[\s\S]*?    return 'payment_state';\n  end if;\n\n(?=  -- A manual fee)/, "");
    expect(strip(body(UP, HELPER))).toBe(body(M0177, HELPER));
    const h = code(body(UP, HELPER));
    for (const t of ["public.visit_bills", "public.visit_external_payments", "public.payment_charge_attempts"]) expect(h).toContain(t);
    expect(h).toContain("superseded_at is null");
    expect(h).toContain("c.visit_bill_id is not null");
    expect(h.indexOf("public.visit_bills")).toBeLessThan(h.indexOf("manual_fee_charge_attempts"));
    expect(h.indexOf("'payment_state'")).toBeLessThan(h.indexOf("'manual_fee'"));
  });
});

describe("the rollback restores the 0394 and 0177 bodies verbatim and rewrites no data", () => {
  it("both bodies are byte-identical to the originals", () => {
    expect(body(DOWN, "create or replace " + FLAG)).toBe(body(M0394, "create " + FLAG).replace("create function", "create or replace function"));
    expect(body(DOWN, HELPER)).toBe(body(M0177, HELPER));
  });
  it("touches no table or row", () => {
    expect(topLevel(DOWN)).not.toMatch(/\b(insert\s+into|update\s+public|delete\s+from|drop\s|alter\s+table)\b/i);
  });
});
