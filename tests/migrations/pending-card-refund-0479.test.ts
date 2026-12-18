import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const replace = "create or replace function public.request_payment_refund(";
const predecessor = readdirSync("supabase/migrations")
  .filter((name) => /^\d{4}_.*\.sql$/.test(name) && name < "0479_")
  .sort()
  .filter((name) => readFileSync(`supabase/migrations/${name}`, "utf8").includes(replace))
  .at(-1)!;
const previous = readFileSync(`supabase/migrations/${predecessor}`, "utf8");
const up = readFileSync("supabase/migrations/0479_refuse_second_pending_card_refund.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0479_refuse_second_pending_card_refund.down.sql", "utf8");
const body = (sql: string) => sql.match(/create or replace function public\.request_payment_refund\([\s\S]*?\nas \$\$([\s\S]*?)\$\$;/)![1];
const hash = (value: string) => createHash("md5").update(value).digest("hex");

describe("0479 replaces only the card refund command", () => {
  it("refuses a second nonlegacy pending refund under the lock after validation, before any write", () => {
    const updated = body(up);
    const pending = /  if p_attempt_id is not null and exists \(\n    select 1 from public\.payment_refunds r\n     where r\.attempt_id = p_attempt_id and r\.status = 'pending_stripe' and not r\.legacy\n  \) then\n    return query select 'refund_pending'::text, null::uuid, null::text, null::uuid; return;\n  end if;\n/;
    expect(updated).toMatch(pending);
    expect(updated.replace(pending, "")).toBe(body(previous));
    const at = updated.search(pending);
    expect(updated.indexOf("pg_advisory_xact_lock")).toBeLessThan(at);
    expect(updated.indexOf("'already_requested'")).toBeLessThan(at);
    expect(updated.indexOf("'exceeds_refundable'")).toBeLessThan(at);
    expect(updated.indexOf("visit_bill_supersede")).toBeGreaterThan(at);
    expect(updated.indexOf("insert into public.payment_refunds")).toBeGreaterThan(at);
  });

  it("builds on the last migration below it that replaced the command, keeping its taxed price reduction", () => {
    expect(predecessor).toBe("0461_tax_reversal.sql");
    expect(body(up)).toContain("reversed_tax_cents");
    expect(body(up)).not.toContain("'tax_reduction_unsupported'");
  });

  it("guards the exact predecessor and read-back, and its rollback restores the predecessor body", () => {
    const oldHash = hash(body(previous));
    const newHash = hash(body(up));
    expect(body(down)).toBe(body(previous));
    for (const [file, before, after] of [[up, oldHash, newHash], [down, newHash, oldHash]]) {
      expect(file.indexOf(`is distinct from '${before}'`)).toBeGreaterThanOrEqual(0);
      expect(file.indexOf(`is distinct from '${before}'`)).toBeLessThan(file.indexOf(replace));
      expect(file.indexOf(`is distinct from '${after}'`)).toBeGreaterThan(file.indexOf(replace));
      expect(file).toMatch(/^begin;$/m);
      expect(file).toMatch(/^commit;$/m);
      expect(file).not.toMatch(/^(grant|revoke|drop|alter)\b/im);
    }
  });
});
