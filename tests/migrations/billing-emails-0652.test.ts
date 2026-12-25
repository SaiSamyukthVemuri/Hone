import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { countVersion, fileForVersion, versionsAbove } from "./helpers/migration-state";

// 0652: source contract. Behaviour is proved in tests/db/billing-emails-0652.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP = read(`supabase/migrations/${fileForVersion("0652")}`);
const DOWN = read("supabase/rollbacks/0652_billing_emails_at_once.down.sql");
const COMMANDS = ["public.owe_hone_renewal_notice(uuid,text,timestamptz)", "public.claim_hone_purchase_notice(uuid,text)", "public.hone_billing_invoice_known(uuid,text,boolean)"];

describe("0652 billing emails at once", () => {
  it("exists once, and only the texting limits follow it", () => expect([countVersion("0652"), versionsAbove("0652")]).toEqual([1, ["0660"]]));

  it("both files run in their own transaction with a lock timeout", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(normalizeSql("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("adds three commands, for the server only, and changes no saved row", () => {
    expect(UP.match(/create function public\.\w+/g)).toHaveLength(3);
    for (const command of COMMANDS) {
      expect(UP).toContain(normalizeSql(`revoke all on function ${command} from public, anon, authenticated, service_role;`));
      expect(UP).toContain(normalizeSql(`grant execute on function ${command} to service_role;`));
      expect(DOWN).toContain(normalizeSql(`drop function ${command};`));
    }
    expect(UP).not.toMatch(/\b(delete from|drop table|create table)\b/);
  });
});
