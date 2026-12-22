import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const up = readFileSync("supabase/migrations/0501_payment_receipts.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0501_payment_receipts.down.sql", "utf8");

describe("0501 payment receipts release contract", () => {
  it("wraps both directions in a transaction that arms its lock timeout", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
    expect(up.split("\n")[0]).toBe("-- ORDER: apply this BEFORE the application change ships");
  });

  it("revokes every receipt command from every role that must not call it, and grants only authenticated (§5)", () => {
    for (const fn of ["issue_payment_receipt(uuid, text, uuid)", "claim_payment_receipt_send(uuid, text, uuid)",
      "settle_payment_receipt_send(uuid, text, uuid, text, text)"]) {
      expect(up).toContain(`revoke all privileges on function public.${fn} from public, anon, service_role;`);
      expect(up).toContain(`grant execute on function public.${fn} to authenticated;`);
    }
    expect(up).toContain("revoke all privileges on function public.issue_client_payment_receipt(uuid, uuid, text, uuid) from public, anon, authenticated;");
    expect(up).toContain("grant execute on function public.issue_client_payment_receipt(uuid, uuid, text, uuid) to service_role;");
    expect(up).toContain("revoke all privileges on function public.list_client_payment_receipts(uuid, uuid) from public, anon, authenticated;");
    expect(up).toContain("grant execute on function public.list_client_payment_receipts(uuid, uuid) to service_role;");
    expect(up).toContain("revoke all privileges on function public.client_card_receipt_refunds(uuid, uuid, uuid) from public, anon, authenticated;");
    expect(up).toContain("grant execute on function public.client_card_receipt_refunds(uuid, uuid, uuid) to service_role;");
    for (const fn of ["payment_receipts_guard()", "payment_receipt_eligible(uuid, text, uuid)", "payment_receipt_snapshot(uuid, text, uuid)",
      "payment_receipt_current_state(uuid, text, uuid)", "payment_receipt_issue_core(uuid, text, uuid)",
      "payment_receipt_refunds(uuid, text, uuid)"]) {
      expect(up).toContain(`revoke all privileges on function public.${fn} from public, anon, authenticated, service_role;`);
      expect(up).not.toMatch(new RegExp(`grant execute on function public\\.${fn.replace(/[()]/g, "\\$&")}`));
    }
    expect(up).not.toMatch(/grant (insert|update|delete|all)/i);
  });

  it("the rollback drops every object the migration creates", () => {
    for (const name of up.matchAll(/create (?:function|table) public\.(\w+)/g)) {
      expect(down, name[1]).toMatch(new RegExp(`drop (?:function|table) if exists public\\.${name[1]}\\b`));
    }
  });

  it("freezes the snapshot: the guard compares it, and it is built in SQL, never passed in", () => {
    expect(up).toMatch(/new\.snapshot\)\s+is distinct from/);
    expect(up).not.toMatch(/p_snapshot/);
  });

  it("never touches a payment row: no statement writes a payment or ledger table", () => {
    expect(up).not.toMatch(/(update|insert into|delete from)\s+public\.(payment_charge_attempts|visit_external_payments|appointment_settlements|visit_bills|sale_tax_lines)/i);
  });
});
