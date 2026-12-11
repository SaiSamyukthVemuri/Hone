import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0448")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0448_sms_short_links.down.sql", "utf8");

describe("0448 SMS short links", () => {
  it("has one migration file and precedes the repository maximum", () => {
    expect(countVersion("0448")).toBe(1);
    expect(isRepoMax("0448")).toBe(false);
  });

  it("opens its own transaction and arms lock_timeout inside it, up and down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it.each([
    ["issue_sms_short_link", "text,uuid,text,timestamptz,text,text"],
    ["resolve_sms_short_link", "text"],
  ])("revokes %s from all four roles by name and grants service_role only", (fn, args) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, fn, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, fn, args)).toEqual(["service_role"]);
  });

  it("closes the table to every API role: RLS forced, no policy, no table grant", () => {
    const c = normalizeSql(stripComments(UP));
    expect(stripComments(UP)).not.toMatch(BLANKET_FUNCTION_GRANT);
    expect(c).toContain("alter table public.sms_short_links enable row level security;");
    expect(c).toContain("alter table public.sms_short_links force row level security;");
    expect(c).toContain("revoke all on public.sms_short_links from public,anon,authenticated,service_role;");
    expect(c).not.toMatch(/create policy/);
    expect(c).not.toMatch(/grant [a-z, ]+ on (table )?public\.sms_short_links/);
  });

  it("stores no short id and no destination in clear: only a sha256 hex hash and base64url ciphertext", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("check(id_hash ~ '^[0-9a-f]{64}$')");
    expect(c).toContain("check(ciphertext ~ '^[A-Za-z0-9_-]+$' and char_length(ciphertext)between 24 and 4096)");
    expect(c, "PostgreSQL regex repetition bounds stop at 255").not.toMatch(/\{\d+,\d{4,}\}/);
    expect(c).not.toMatch(/\b(token|url|path|phone|client_id|appointment_id)\b[^,;]*\btext\b/);
  });

  it("resolves only rows that have not expired, and issues only rows that expire in the future", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("and l.expires_at > now();");
    expect(c).toContain("p_expires_at <= now()then return false;");
  });

  it("the rollback drops both commands and the table", () => {
    const c = normalizeSql(stripComments(DOWN));
    expect(c).toContain("drop function if exists public.resolve_sms_short_link(text);");
    expect(c).toContain("drop function if exists public.issue_sms_short_link(text,uuid,text,timestamptz,text,text);");
    expect(c).toContain("drop table if exists public.sms_short_links;");
  });
});
