import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { REQUIRED_REVOKES, grantedRoles, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0723")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0723_limit_on_numbers_bought.down.sql", "utf8");
const ARGS = "uuid, text, integer, boolean";

describe("0723 a limit on how many numbers Hone buys", () => {
  it("is one file in its own transaction, with the lock limit inside, up and down", () => {
    expect(countVersion("0723")).toBe(1);
    expect(isRepoMax("0723")).toBe(true);
    for (const f of [UP, DOWN]) expect(stripComments(f).replace(/\s+/g, " ").trim()).toMatch(/^begin; set local lock_timeout = '5s'; .* commit;$/);
  });
  it("only the server may ask, and nobody reaches the record", () => {
    expect(revokedRoles(stripComments(UP), "allow_studio_number_purchase", ARGS)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(stripComments(UP), "allow_studio_number_purchase", ARGS)).toEqual(["service_role"]);
    expect(UP).toContain("alter table public.studio_number_purchases enable row level security;");
    expect(UP).toContain("revoke all on table public.studio_number_purchases from public, anon, authenticated, service_role;");
  });
  it("takes the one lock of all purchases before it reads anything", () => {
    const body = UP.slice(UP.indexOf("as $$"), UP.indexOf("\n$$;"));
    expect(body.indexOf("from public.texting_limit_settings s for update")).toBeGreaterThan(0);
    expect(body.indexOf("for update")).toBeLessThan(body.indexOf("from public.studio_sms_senders"));
  });
});
