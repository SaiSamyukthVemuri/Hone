import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const read = (p: string) => readFileSync(p, "utf8");
const up = read("supabase/migrations/0622_part_paid_balance.sql");
const down = read("supabase/rollbacks/0622_part_paid_balance.down.sql");
const code = (sql: string) => sql.replace(/^\s*--.*$/gm, "");
const body = (sql: string, name: string) => {
  const m = sql.match(new RegExp(`function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`));
  expect(m, name).not.toBeNull();
  return m![0];
};
const CURRENT = [
  ["record_visit_external_payment", "supabase/migrations/0394_visit_payment_commands.sql"],
  ["request_payment_refund", "supabase/migrations/0461_tax_reversal.sql"],
  ["appointment_has_blocking_settlement", "supabase/migrations/0187_appointment_settlement.sql"],
  ["payment_receipt_snapshot", "supabase/migrations/0501_payment_receipts.sql"],
  ["preserve_settlement_fee_adjustment", "supabase/migrations/0446_sale_tax.sql"],
] as const;

describe("0622 part-paid balance release contract", () => {
  it("is the newest migration", () => expect(isRepoMax("0622")).toBe(true));

  it("wraps both directions in a transaction that arms its lock timeout, and declares apply-first order", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
    expect(up.split("\n")[0]).toBe("-- ORDER: apply this BEFORE the application change ships");
  });

  it.each(CURRENT)("the undo puts %s back exactly as it was", (name, file) => {
    expect(body(down, name)).toBe(body(read(file), name));
  });

  it("changes only the split-payments gate in the two commands", () => {
    for (const [name, file] of CURRENT.slice(0, 2)) {
      expect(body(up, name).replace("public.visit_takes_bill_payments(p_studio_id, p_appointment_id)", "public.platform_rollout_enabled_for('split_payments', p_studio_id)")).toBe(body(read(file), name));
    }
  });

  it("changes only which fee a correction without a price adjustment keeps", () => {
    const kept = "    else\n      new.quoted_amount_cents := coalesce(previous.quoted_amount_cents, new.quoted_amount_cents);\n";
    const now = body(up, "preserve_settlement_fee_adjustment");
    expect(now).toContain(kept);
    expect(now.replace(kept, "")).toBe(body(read("supabase/migrations/0446_sale_tax.sql"), "preserve_settlement_fee_adjustment"));
  });

  it("never writes a recorded payment, a studio setting or a rollout, and names every role it revokes", () => {
    const sql = code(up);
    expect(sql).not.toMatch(/\b(update|insert into|delete from)\s+public\.(appointment_settlements|platform_rollouts|platform_rollout_studios|studios|studio_tax)/i);
    expect(sql).toContain("revoke all privileges on function public.ensure_visit_balance_bill(uuid, uuid, integer, boolean) from public, anon, service_role;");
    expect(sql.match(/\bgrant\b[^;]*;/gi)).toEqual(["grant execute on function public.ensure_visit_balance_bill(uuid, uuid, integer, boolean) to authenticated;"]);
  });

  it("the undo refuses while a balance bill exists", () => {
    expect(down.indexOf("0622 rollback: balance bills exist")).toBeGreaterThan(0);
    expect(down.indexOf("0622 rollback: balance bills exist")).toBeLessThan(down.indexOf("create or replace function"));
  });
});
