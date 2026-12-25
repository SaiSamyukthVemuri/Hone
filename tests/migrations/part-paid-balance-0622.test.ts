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
  ["appointment_settlements_visit_bill_guard", "supabase/migrations/0394_visit_payment_commands.sql"],
  ["visit_external_payments_guard", "supabase/migrations/0393_visit_payment_ledger.sql"],
  ["visit_bill_reduction_tax", "supabase/migrations/0461_tax_reversal.sql"],
  ["payment_refund_sale_tax", "supabase/migrations/0461_tax_reversal.sql"],
  ["list_client_payment_receipts", "supabase/migrations/0501_payment_receipts.sql"],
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
    expect(body(down, name).replace(/^create or replace/, "create")).toBe(body(read(file), name).replace(/^create or replace/, "create"));
  });

  it("changes only the split-payments gate in the two commands", () => {
    for (const [name, file] of CURRENT.slice(0, 2)) {
      expect(body(up, name).replace("public.visit_takes_bill_payments(p_studio_id, p_appointment_id)", "public.platform_rollout_enabled_for('split_payments', p_studio_id)")).toBe(body(read(file), name));
    }
  });

  it("changes three things about a corrected record: the fee it keeps, a payment that never happened, and the day it was received", () => {
    let now = body(up, "preserve_settlement_fee_adjustment");
    for (const [added, before] of [
      ["    else\n      new.quoted_amount_cents := coalesce(previous.quoted_amount_cents, new.quoted_amount_cents);\n", ""],
      ["\n       or new.received_at is distinct from old.received_at", ""],
      ["      -- Zero is only ever a payment that never happened (correct_visit_payment).\n", ""],
      ["v_amount < 0\n         or (v_amount = 0 and not (new.method like 'paid\\_%' and new.supersedes_id::text = coalesce(current_setting('hone.payment_correction', true), '')))", "v_amount <= 0"],
      ["  if tg_op = 'INSERT' and new.received_at is not null\n     and (new.supersedes_id is null or new.supersedes_id::text is distinct from nullif(current_setting('hone.payment_correction', true), '')) then\n    raise exception 'appointment_settlements: received_at is written only by a correction' using errcode = 'check_violation';\n  end if;\n", ""],
    ]) {
      expect(now.split(added), added).toHaveLength(2);
      now = now.replace(added, before);
    }
    expect(now).toBe(body(read("supabase/migrations/0446_sale_tax.sql"), "preserve_settlement_fee_adjustment"));
  });

  it("never writes a recorded payment, a studio setting or a rollout, and names every role it revokes", () => {
    const sql = code(up);
    expect(sql).not.toMatch(/\bdelete from\b/i);
    expect(sql.match(/\bupdate public\.(appointment_settlements|visit_external_payments|visit_bills)\b[^;]*;/g)).toEqual([
      "update public.visit_external_payments x set state = 'voided', voided_by_practitioner_id = actor, void_reason = v_reason where x.id = e.id;",
      "update public.appointment_settlements s set superseded_at = now(), superseded_by_settlement_id = v_new where s.id = t.id;",
      "update public.visit_bills x set superseded_at = now(), superseded_by_id = v_new_bill where x.id = b.id;",
    ]);
    expect(sql).not.toMatch(/\b(update|insert into|delete from)\s+public\.(platform_rollouts|platform_rollout_studios|studios|studio_tax)/i);
    expect(sql).toContain("revoke all privileges on function public.ensure_visit_balance_bill(uuid, uuid, integer, boolean, uuid) from public, anon, service_role;");
    expect(sql).toContain("revoke all privileges on function public.correct_visit_payment(uuid, uuid, uuid, text, integer, text, uuid) from public, anon, service_role;");
    expect(sql).toContain("revoke all privileges on function public.record_balance_payment(uuid, uuid, integer, boolean, text, integer, uuid, text) from public, anon, service_role;");
    expect(sql).toContain("revoke all privileges on function public.payment_charge_attempts_shown_balance() from public, anon, authenticated, service_role;");
    expect(sql.match(/\bgrant\b[^;]*;/gi)).toEqual([
      "grant execute on function public.ensure_visit_balance_bill(uuid, uuid, integer, boolean, uuid) to authenticated;",
      "grant execute on function public.correct_visit_payment(uuid, uuid, uuid, text, integer, text, uuid) to authenticated;",
      "grant execute on function public.record_balance_payment(uuid, uuid, integer, boolean, text, integer, uuid, text) to authenticated;",
    ]);
  });

  it("raises one limit, to Stripe's largest payment, in the same places the undo lowers it", () => {
    const names = (sql: string) => sql.match(/v_names text\[\] := array\[([\s\S]*?)\];/)![1].match(/'(\w+)'/g);
    expect(names(up)).toEqual(names(down));
    expect(code(up).match(/drop constraint \w+_(amount|amount_cents|total|reference|quoted_amount|taxable_cents|adjustment)\w*;/g)).toHaveLength(10);
    expect(up).toContain("replace(pg_get_functiondef(f.oid), '200000', '99999999')");
    expect(down).toContain("replace(pg_get_functiondef(f.oid), '99999999', '200000')");
    expect(down).toContain("0622 rollback: amounts above $2,000 exist");
  });

  it("the undo refuses while a balance bill exists", () => {
    expect(down.indexOf("0622 rollback: balance bills exist")).toBeGreaterThan(0);
    expect(down.indexOf("0622 rollback: balance bills exist")).toBeLessThan(down.indexOf("create or replace function"));
  });
});
