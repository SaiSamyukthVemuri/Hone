import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0501_payment_receipts.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0501_payment_receipts.down.sql", "utf8");

describe("0501 payment receipts release contract", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0501")).toBe(true);
  });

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
    for (const fn of ["payment_receipts_guard()", "payment_receipt_eligible(uuid, text, uuid)"]) {
      expect(up).toContain(`revoke all privileges on function public.${fn} from public, anon, authenticated, service_role;`);
      expect(up).not.toMatch(new RegExp(`grant execute on function public\\.${fn.replace(/[()]/g, "\\$&")}`));
    }
    expect(up).not.toMatch(/grant (insert|update|delete|all)/i);
  });

  it("never touches a payment row: no statement writes a payment or ledger table", () => {
    expect(up).not.toMatch(/(update|insert into|delete from)\s+public\.(payment_charge_attempts|visit_external_payments|appointment_settlements|visit_bills|sale_tax_lines)/i);
  });
});
