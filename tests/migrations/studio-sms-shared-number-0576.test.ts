import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0576")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0576_studio_sms_shared_number_requests.down.sql", "utf8");
const FIRST = readFileSync(`supabase/migrations/${fileForVersion("0429")}`, "utf8");
const C = stripComments(UP);
const flat = C.replace(/\s+/g, " ");
const TABLE = "studio_sms_shared_number_requests";
const writer = (sql: string) => {
  const from = sql.indexOf("create or replace function public.record_studio_sms_sender_owner_consent(");
  return stripComments(sql.slice(from, sql.indexOf("\n$$;", from))).replace(/\s+/g, " ");
};

describe("0576 a Canadian studio's request for Hone's shared number", () => {
  it("has a unique version and the expected filename, and opens its own transaction with lock_timeout inside it, up and down", () => {
    expect(fileForVersion("0576")).toBe("0576_studio_sms_shared_number_requests.sql");
    expect(countVersion("0576")).toBe(1);
    expect(isRepoMax("0576")).toBe(true);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f.trimEnd().endsWith("commit;")).toBe(true);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it.each([
    ["request_studio_sms_shared_number", "uuid,uuid,text,text,text,boolean,boolean,text,text"],
    ["decide_studio_sms_shared_number", "uuid,text,text,text"],
    ["studio_sms_shared_number_state", "uuid"],
    ["record_studio_sms_sender_owner_consent", "uuid,uuid,text,text,text,boolean,boolean,text,text,text"],
  ])("%s is revoked from all four roles by name and granted to service_role only", (name, args) => {
    expect(revokedRoles(C, name, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(C, name, args)).toEqual(["service_role"]);
    expect(C).not.toMatch(BLANKET_FUNCTION_GRANT);
  });

  it("the table has RLS forced, no policy, and no privilege for any API role", () => {
    expect(flat).toContain(`alter table public.${TABLE} enable row level security;`);
    expect(flat).toContain(`alter table public.${TABLE} force row level security;`);
    expect(C).not.toMatch(/create policy/i);
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(flat).toContain(`revoke all on table public.${TABLE} from ${role};`);
    }
    expect(C).not.toMatch(new RegExp(`^grant .* on table public\\.${TABLE} `, "m"));
  });

  it("the 0429 consent writer changes only by accepting 'shared', and the way down restores it", () => {
    expect(writer(UP)).toContain("'shared'");
    expect(writer(UP).replace(/, 'shared'/g, "")).toBe(writer(FIRST));
    expect(writer(DOWN)).toBe(writer(FIRST));
  });

  it("checks itself before committing", () => {
    expect(UP.indexOf("0576 self-check")).toBeGreaterThan(UP.lastIndexOf("grant execute on function"));
    expect(UP.indexOf("0576 self-check")).toBeLessThan(UP.lastIndexOf("commit;"));
  });

  it("the rollback refuses before it drops anything", () => {
    expect(DOWN.indexOf("0576 rollback refused")).toBeGreaterThan(0);
    expect(DOWN.indexOf("0576 rollback refused")).toBeLessThan(DOWN.search(/^drop /m));
  });
});
