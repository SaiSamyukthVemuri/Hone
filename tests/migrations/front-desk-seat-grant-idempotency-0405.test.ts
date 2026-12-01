import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

// 0405: a seat grant is idempotent on an exact operation key. SOURCE contract; the behaviour (six overlapping calls, one grant) is proved on a real
// database by tests/db/front-desk-seat-grant-idempotency.db.test.ts.

const UP = readFileSync("supabase/migrations/0405_front_desk_seat_grant_idempotency.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0405_front_desk_seat_grant_idempotency.down.sql", "utf8");
const code = (s: string) => s.replace(/--[^\n]*/g, "");

describe("0405 is shaped like a sealed migration", () => {
  it("is the repository's newest migration (this file is the current maximum's own test)", () => expect(isRepoMax("0405")).toBe(true));
  it("opens its own transaction and arms lock_timeout inside it, in the up and the down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });
  it("writes no row: no insert, update or delete outside the replaced function's own body", () => {
    const outside = code(UP).replace(/create function public\.admin_grant_front_desk_seats[\s\S]*?\n\$\$;/, "");
    expect(outside).not.toMatch(/\b(insert into|update public\.|delete from)\b/i);
  });
});

describe("the key is exact and the lookup happens under the studio lock", () => {
  const body = code(UP).slice(code(UP).indexOf("create function public.admin_grant_front_desk_seats"));
  it("takes the studio seat lock BEFORE it looks the key up, and looks the key up before it validates or inserts", () => {
    const lock = body.indexOf("pg_advisory_xact_lock");
    const lookup = body.indexOf("g.operation_key = p_operation_key");
    expect(lock).toBeGreaterThan(-1);
    expect(lookup).toBeGreaterThan(lock);
    expect(body.indexOf("insert into public.studio_front_desk_seats")).toBeGreaterThan(lookup);
    expect(body.indexOf("the expiry must be in the future")).toBeGreaterThan(lookup);
  });
  it("compares all five stored fields, and refuses a key reused for a different grant with 23505", () => {
    for (const f of ["v_prev.seats = p_seats", "v_prev.source = p_source", "v_prev.reason = btrim(p_reason)", "v_prev.expires_at is not distinct from p_expires_at", "v_prev.granted_by_admin = btrim(p_actor_email)"]) {
      expect(body).toContain(f);
    }
    expect(body).toMatch(/already used for a different grant' using errcode = '23505'/);
  });
  it("has no time window anywhere", () => {
    expect(code(UP)).not.toMatch(/interval|clock_timestamp|now\(\) - |granted_at\s*>/i);
  });
  it("is unique per studio and key, only where a key exists", () => {
    expect(code(UP)).toMatch(/create unique index studio_front_desk_seats_operation_key_idx on public\.studio_front_desk_seats \(studio_id, operation_key\) where operation_key is not null/);
  });
});

describe("the replaced function's EXECUTE set is restated exactly", () => {
  it("drops the seven-argument form, revokes from public, anon, authenticated AND service_role by name, then grants service_role only", () => {
    expect(code(UP)).toContain("drop function public.admin_grant_front_desk_seats(uuid, integer, text, text, timestamptz, uuid, text);");
    const sig = "public.admin_grant_front_desk_seats(uuid, integer, text, text, timestamptz, uuid, text, uuid)";
    expect(code(UP)).toContain(`revoke all privileges on function ${sig} from public, anon, authenticated, service_role;`);
    expect(code(UP)).toContain(`grant execute on function ${sig} to service_role;`);
    expect(code(UP).match(/grant execute on function public\.admin_grant/g)).toHaveLength(1);
  });
});

describe("the down restores 0390 and refuses to erase keys", () => {
  it("refuses while any grant carries a key, then restores the seven-argument function and its grants", () => {
    expect(DOWN).toMatch(/where operation_key is not null\) then\s+raise exception '0405 down: grants carry an operation key; refusing' using errcode = '55000'/);
    expect(DOWN).toContain("create function public.admin_grant_front_desk_seats(");
    expect(DOWN).toContain("drop column operation_key");
    expect(DOWN).toContain("to service_role;");
  });
});
