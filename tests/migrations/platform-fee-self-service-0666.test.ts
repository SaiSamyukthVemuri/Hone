import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, isRepoMax } from "./helpers/migration-state";

// 0666: source contract. Behaviour is proved in tests/db/platform-fee-self-service-0666.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP = read(`supabase/migrations/${fileForVersion("0666")}`);
const DOWN = read("supabase/rollbacks/0666_platform_fee_self_service.down.sql");

describe("0666 a new studio opens the platform fee itself", () => {
  it("is the newest migration", () => expect(isRepoMax("0666")).toBe(true));
  it("both files run in their own transaction with a lock timeout", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(normalizeSql("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith(normalizeSql("commit;"))).toBe(true);
    }
  });
  const command = (sql: string, start: string) => sql.slice(sql.indexOf(start), sql.indexOf("$$;", sql.indexOf(start)));
  const SET = "function public.set_studio_platform_fee(";
  it("the new command writes only through the commands of 0597", () => {
    expect(UP.match(/create function/g)).toHaveLength(1);
    expect(command(UP, "create function public.open_studio_platform_fee(")).not.toMatch(/\b(insert into|delete from|update public)\b/);
  });
  it("set_studio_platform_fee is the one of 0597 plus a record of each stop, and the way back restores it", () => {
    const old = command(read(`supabase/migrations/${fileForVersion("0597")}`), SET);
    const kept = normalizeSql("insert into public.studio_platform_fee_stops (studio_id, actor, reason) values (p_studio_id, v_actor, v_reason);");
    const now = command(UP, SET);
    expect(now.split(kept)).toHaveLength(3);
    expect(normalizeSql(now.replaceAll(kept, ""))).toBe(normalizeSql(old));
    expect(command(DOWN, SET)).toBe(old);
  });
  it("the record of stops is closed to every role but reading by the server, and the way back keeps it", () => {
    expect(UP).toContain(normalizeSql("alter table public.studio_platform_fee_stops enable row level security;"));
    expect(UP).toContain(normalizeSql("revoke all on public.studio_platform_fee_stops from public, anon, authenticated, service_role;"));
    expect(DOWN).not.toMatch(/drop table|delete from/);
  });
  it("only the server may run it", () => {
    expect(UP).toContain(normalizeSql("revoke execute on function public.open_studio_platform_fee(uuid, uuid, integer, text) from public, anon, authenticated;"));
    expect(UP.match(/\bgrant\b[^;]*;/g)).toEqual([
      normalizeSql("grant select on public.studio_platform_fee_stops to service_role;"),
      normalizeSql("grant execute on function public.set_studio_platform_fee(uuid, boolean, integer, text, text, text, text, date) to service_role;"),
      normalizeSql("grant execute on function public.open_studio_platform_fee(uuid, uuid, integer, text) to service_role;")]);
  });
});
