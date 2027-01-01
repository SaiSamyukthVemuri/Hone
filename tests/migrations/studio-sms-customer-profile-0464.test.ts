import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0464")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0464_studio_sms_customer_profile.down.sql", "utf8");
const C = stripComments(UP);
const flat = C.replace(/\s+/g, " ");

describe("0464 a studio's own Twilio secondary customer profile", () => {
  it("has a unique version and the expected filename, and opens its own transaction with lock_timeout inside it, up and down", () => {
    expect(fileForVersion("0464")).toBe("0464_studio_sms_customer_profile.sql");
    expect(countVersion("0464")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("the writer is revoked from all four roles by name and granted to service_role only", () => {
    expect(revokedRoles(C, "record_studio_sms_customer_profile", "uuid,text,text,timestamptz")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(C, "record_studio_sms_customer_profile", "uuid,text,text,timestamptz")).toEqual(["service_role"]);
    expect(C).not.toMatch(BLANKET_FUNCTION_GRANT);
  });

  it("the table has RLS on, no policy, every privilege revoked from every role, and service_role may only read it", () => {
    expect(flat).toContain("alter table public.studio_sms_customer_profiles enable row level security;");
    expect(C).not.toMatch(/create policy/i);
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(flat).toContain(`revoke all on table public.studio_sms_customer_profiles from ${role};`);
    }
    expect(C.match(/^grant .* on table public\.studio_sms_customer_profiles to .*;$/gm)).toEqual([
      "grant select on table public.studio_sms_customer_profiles to service_role;",
    ]);
  });

  it("holds one profile per studio and per profile id, only a Twilio BU id whose customer id ends in it, and only known statuses", () => {
    expect(flat).toContain("studio_id uuid primary key references public.studios (id) on delete cascade");
    expect(flat).toContain("constraint studio_sms_customer_profiles_sid_unique unique (customer_profile_sid)");
    expect(flat).toContain("check (customer_profile_sid ~ '^BU[0-9a-fA-F]{32}$')");
    expect(flat).toContain("and right(customer_id, 34) = customer_profile_sid");
    expect(flat).toContain("check (status in ('draft', 'pending_review', 'in_review', 'approved', 'rejected'))");
  });

  it("the writer is security definer with a pinned search_path, never replaces a studio's profile with another, and never takes another studio's", () => {
    const fn = C.slice(C.indexOf("create or replace function public.record_studio_sms_customer_profile("), C.indexOf("\n$$;"));
    expect(fn).toContain("security definer");
    expect(fn).toContain("set search_path = pg_catalog, pg_temp");
    expect(fn).toContain("if v_held <> v_sid then\n      return 'profile_changed';");
    expect(fn).toContain("return 'profile_taken';");
    expect(fn).not.toMatch(/delete from/i);
  });

  it("checks its own grants before committing", () => {
    expect(UP.indexOf("0464 self-check")).toBeGreaterThan(UP.indexOf("grant execute on function public.record_studio_sms_customer_profile"));
    expect(UP.indexOf("0464 self-check")).toBeLessThan(UP.lastIndexOf("commit;"));
  });

  it("the rollback refuses while any studio holds a profile, then drops exactly what 0464 added", () => {
    expect(DOWN).toContain("0464 down refused: a studio holds a customer profile");
    expect(DOWN.indexOf("0464 down refused")).toBeLessThan(DOWN.indexOf("drop "));
    expect(stripComments(DOWN).match(/^drop .*;$/gm)).toEqual([
      "drop function if exists public.record_studio_sms_customer_profile(uuid, text, text, timestamptz);",
      "drop table if exists public.studio_sms_customer_profiles;",
    ]);
  });
});
