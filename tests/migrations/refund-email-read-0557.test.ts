import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

// 0557 (HON-311): source contract. Behaviour is proved on a real database by tests/db/refund-email-read-0557.db.test.ts.
const up = readFileSync("supabase/migrations/0557_refund_settled_at_and_email_read.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0557_refund_settled_at_and_email_read.down.sql", "utf8");
const READS = ["read_payment_refund_for_email(uuid, uuid)", "read_payment_refund_ids_for_email(uuid, text[])"];

describe("0557 refund settlement time and the refund email's read", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0557")).toBe(true);
  });

  it("orders its apply before the application and wraps both directions in a transaction", () => {
    expect(up).toContain("-- ORDER: apply BEFORE the application change ships");
    for (const f of [up, down]) {
      expect(f.indexOf("begin;")).toBeGreaterThanOrEqual(0);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout = '5s'"));
      expect(f.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("revokes each read from every role by name and grants it to service_role only", () => {
    for (const fn of READS) {
      expect(up).toContain(`revoke all privileges on function public.${fn} from public, anon, authenticated, service_role;`);
      expect(up).toContain(`grant execute on function public.${fn} to service_role;`);
      expect(up).not.toMatch(new RegExp(`grant execute on function public\\.${fn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} to (anon|authenticated)`));
    }
    expect(up).toContain("revoke all privileges on function public.payment_refunds_settled_at() from public, anon, authenticated, service_role;");
  });

  it("never returns the refund reason or any free text", () => {
    const body = up.slice(up.indexOf("create function public.read_payment_refund_for_email"), up.indexOf("create function public.read_payment_refund_ids_for_email"));
    expect(body).not.toMatch(/\breason\b|\bnote\b|failure_message/);
  });

  it("names the stamp trigger so it fires after payment_refunds_guard_trg", () => {
    expect(up).toContain("create trigger payment_refunds_settled_at_trg before insert or update on public.payment_refunds");
    expect("payment_refunds_guard_trg" < "payment_refunds_settled_at_trg").toBe(true);
  });

  it("the rollback drops both reads, the trigger, its function and the column", () => {
    for (const s of [
      "drop function public.read_payment_refund_ids_for_email(uuid, text[]);",
      "drop function public.read_payment_refund_for_email(uuid, uuid);",
      "drop trigger payment_refunds_settled_at_trg on public.payment_refunds;",
      "drop function public.payment_refunds_settled_at();",
      "alter table public.payment_refunds drop column settled_at;",
    ]) expect(down).toContain(s);
  });
});
