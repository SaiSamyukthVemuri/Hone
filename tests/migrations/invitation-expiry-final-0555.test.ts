import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0555_invitation_expiry_final.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0555_invitation_expiry_final.down.sql", "utf8");

describe("0555 an expired invitation stays expired (HON-300)", () => {
  it("is the repository maximum", () => {
    expect(isRepoMax("0555")).toBe(true);
  });

  it("opens its own transaction with a lock timeout, in both directions", () => {
    for (const file of [up, down]) {
      expect(file).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
      expect(file.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("names its order: after 0447 and 0481", () => {
    expect(up).toMatch(/^-- ORDER: .*0447.*0481/m);
  });

  it("guards the predecessor solo-impact body before replacing it, and reads the new body back", () => {
    const definition = up.indexOf("create or replace function public.my_hone_solo_impact(");
    expect(up.indexOf("c1be954a6d716032a2b953b557bbfed5")).toBeGreaterThan(up.indexOf("begin;"));
    expect(up.indexOf("c1be954a6d716032a2b953b557bbfed5")).toBeLessThan(definition);
    const restore = down.indexOf("create or replace function public.my_hone_solo_impact(");
    expect(down.indexOf("c1be954a6d716032a2b953b557bbfed5")).toBeGreaterThan(restore);
  });

  it("lists only unexpired invitations in the solo impact", () => {
    const start = up.indexOf("create or replace function public.my_hone_solo_impact(");
    const body = up.slice(start, up.indexOf("$$;", up.indexOf("$$", start) + 2));
    expect(body).toMatch(/i\.status='pending' and i\.expires_at > now\(\)/);
  });

  it("refuses moving the expiry of an invitation that has already expired, for every caller", () => {
    expect(up).toMatch(/create trigger pending_invitations_expiry_final\s+before update of expires_at on public\.pending_invitations/);
    expect(up).toMatch(/old\.status = 'pending' and old\.expires_at <= now\(\)/);
    expect(up).toMatch(/revoke all privileges on function public\.pending_invitations_expiry_final\(\) from public, anon, authenticated, service_role;/);
    expect(down).toMatch(/drop trigger pending_invitations_expiry_final on public\.pending_invitations;/);
    expect(down).toMatch(/drop function public\.pending_invitations_expiry_final\(\);/);
  });

  it("keeps the solo impact's callers unchanged", () => {
    expect(up).toMatch(/revoke all on function public\.my_hone_solo_impact\(uuid\) from public, anon, authenticated, service_role;\ngrant execute on function public\.my_hone_solo_impact\(uuid\) to authenticated;/);
  });
});
