import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, isRepoMax } from "./helpers/migration-state";

// 0669: source contract. Behaviour is proved in tests/db/platform-fee-notice-0669.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const BEFORE = read(`supabase/migrations/${fileForVersion("0607")}`);
const UP = read(`supabase/migrations/${fileForVersion("0669")}`);
const DOWN = read("supabase/rollbacks/0669_platform_fee_notice.down.sql");
const functionIn = (sql: string, name: string) => {
  const from = sql.indexOf(`function public.${name}(`);
  return sql.slice(from, sql.indexOf("end $$;", from));
};

describe("0669 the notice before the platform fee", () => {
  it("is the newest migration, and both files run in their own transaction with a lock timeout", () => {
    expect(isRepoMax("0669")).toBe(true);
    for (const sql of [UP, DOWN]) expect(sql.trim()).toMatch(/^begin;\s*set local lock_timeout = '5s';[\s\S]*commit;$/);
  });
  it("the worker's claim and the delivery command differ from 0607 only in the kinds, and the way back restores both", () => {
    const back = (sql: string) => sql.replace(/kind not in ?\(\s*'terms_notice', ?'platform_fee_notice'\s*\)/, "kind <> 'terms_notice'").replace(/kind in ?\(\s*'terms_notice', ?'platform_fee_notice'\s*\)/, "kind = 'terms_notice'").replace(/\s+/g, "");
    for (const name of ["claim_studio_message", "record_terms_notice_delivery"]) {
      const before = functionIn(BEFORE, name).replace(/\s+/g, "");
      expect(functionIn(UP, name).replace(/\s+/g, ""), name).not.toBe(before);
      expect(back(functionIn(UP, name)), name).toBe(before);
      expect(functionIn(DOWN, name).replace(/\s+/g, ""), name).toBe(before);
    }
  });
  it("never switches a fee on, writes the setting only through the command of 0597, and no scheduled job starts it", () => {
    expect([...UP.matchAll(/set_studio_platform_fee\((\w+), ?(\w+)/g)].map((m) => m[2])).toEqual(["false", "false"]);
    expect(UP).not.toMatch(/(insert into|update|delete from) public\.studio_platform_fee/);
    expect(UP).not.toMatch(/\b(cron|create trigger|create policy)\b/);
  });
  it("stops unless the claim is exactly the text of 0607, so it never takes away what a later file added", () => {
    const raw = readFileSync(`supabase/migrations/${fileForVersion("0607")}`, "utf8");
    const from = raw.indexOf("$$", raw.indexOf("function public.claim_studio_message(")) + 2;
    expect(UP).toContain(createHash("md5").update(raw.slice(from, raw.indexOf("$$", from))).digest("hex"));
  });
  it("only the server may call its commands", () => {
    const n = normalizeSql;
    for (const command of ["queue_platform_fee_notice(uuid, integer, text, jsonb, uuid, text)", "record_platform_fee_notice(uuid, boolean, uuid, text)"]) {
      expect(UP).toContain(n(`revoke all on function public.${command} from public, anon, authenticated, service_role;`));
      expect(UP).toContain(n(`grant execute on function public.${command} to service_role;`));
    }
    expect(UP).not.toContain(n("grant execute on function public.platform_fee_notice_owners"));
  });
});
