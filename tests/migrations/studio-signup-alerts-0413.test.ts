import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, versionsAbove } from "./helpers/migration-state";

// 0413 (HON-84): the once-per-studio signup alert record. Source contract; behaviour is proved in
// tests/db/studio-signup-alerts.db.test.ts and tests/db/signup-alert-delivery.db.test.ts.
const UP = readFileSync(`supabase/migrations/${fileForVersion("0413")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0413_studio_signup_alerts.down.sql", "utf8");
const C = stripComments(UP);
const N = normalizeSql(C);

const SERVICE_COMMANDS: ReadonlyArray<[string, string]> = [
  ["claim_owner_signup_alerts", "uuid"],
  ["claim_studio_signup_alert", "uuid"],
  ["claim_due_signup_alerts", "integer,uuid[]"],
  ["record_studio_signup_alert_result", "uuid,uuid,text"],
];

describe("0413 studio signup alerts", () => {
  it("precedes 0416 in a single file and arms lock_timeout inside its transaction, up and down", () => {
    expect(versionsAbove("0413")).toContain("0416");
    expect(fileForVersion("0413")).toBe("0413_studio_signup_alerts.sql");
    expect(countVersion("0413")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("keys the record on the studio, with a random delivery key and no browser or service_role table access", () => {
    expect(N).toContain("studio_id uuid primary key references public.studios(id)on delete cascade");
    expect(N).toContain("delivery_key uuid not null default gen_random_uuid()");
    expect(N).toContain("alter table public.studio_signup_alerts enable row level security;");
    expect(N).toContain("revoke all on table public.studio_signup_alerts from public,anon,authenticated,service_role;");
    expect(N).not.toMatch(/grant [^;]*on (table )?public\.studio_signup_alerts/);
  });

  it("locks practitioners, backfills studios that already have an active owner as preexisting, THEN creates the trigger", () => {
    const lock = N.indexOf("lock table public.practitioners in share row exclusive mode;");
    const backfill = N.indexOf("'preexisting'", lock);
    const trigger = N.indexOf("create trigger practitioners_note_studio_owner_activation");
    expect(lock).toBeGreaterThan(-1);
    expect(backfill).toBeGreaterThan(lock);
    expect(trigger).toBeGreaterThan(backfill);
    expect(N).toMatch(/p\.role = 'owner' and p\.active and p\.user_id is not null/);
  });

  it("revokes each service command from all four roles by name and grants it to service_role only", () => {
    for (const [fn, args] of SERVICE_COMMANDS) {
      expect(revokedRoles(C, fn, args), fn).toEqual(REQUIRED_REVOKES);
      expect(grantedRoles(C, fn, args), fn).toEqual(["service_role"]);
    }
    expect(revokedRoles(C, "note_studio_owner_activation", "")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(C, "note_studio_owner_activation", "")).toEqual([]);
    expect(C).not.toMatch(BLANKET_FUNCTION_GRANT);
  });

  it("every function is security definer with a pinned search_path", () => {
    const defs = C.match(/create or replace function[\s\S]*?\$\$;/g) ?? [];
    expect(defs).toHaveLength(5);
    for (const d of defs) {
      expect(d).toMatch(/security definer/);
      expect(d).toMatch(/set search_path = pg_catalog, pg_temp/);
    }
  });

  it("bounds stale-claim recovery by the provider's 24-hour key window, measured from the FIRST attempt (Codex P2 on #1955)", () => {
    expect(N).toContain("first_attempted_at timestamptz");
    expect(N).toContain("first_attempted_at = coalesce(a.first_attempted_at,now())");
    // Every claim path: reclaim a stale 'sending' only inside the window; past it, unconfirmed (never re-sent).
    expect(N.match(/a\.first_attempted_at > now\(\)- interval '23 hours'/g)?.length).toBeGreaterThanOrEqual(3);
    expect(N.match(/set status = 'unconfirmed'/g)?.length).toBeGreaterThanOrEqual(1);
  });

  it("the sweep is capped at 50 per run, and an optional studio scope only ever narrows it", () => {
    expect(N).toContain("limit greatest(1,least(coalesce(p_limit,1),50))");
    expect(N).toContain("p_studio_ids uuid[] default null");
    expect(N).toContain("and(p_studio_ids is null or s.studio_id = any(p_studio_ids))");
  });

  it("the down file drops the trigger, the five functions and the table", () => {
    const d = normalizeSql(stripComments(DOWN));
    expect(d).toContain("drop trigger if exists practitioners_note_studio_owner_activation on public.practitioners;");
    for (const fn of ["note_studio_owner_activation()", "claim_owner_signup_alerts(uuid)", "claim_studio_signup_alert(uuid)", "record_studio_signup_alert_result(uuid,uuid,text)", "claim_due_signup_alerts(integer,uuid[])"]) {
      expect(d).toContain(`drop function if exists public.${fn};`);
    }
    expect(d).toContain("drop table if exists public.studio_signup_alerts;");
  });
});
