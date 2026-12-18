import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0551_owner_client_delivery_failures.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0551_owner_client_delivery_failures.down.sql", "utf8");
const body = up.slice(up.indexOf("as $$"), up.lastIndexOf("$$;"));

describe("0551 owner client delivery failures", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0551")).toBe(true);
  });

  it("wraps both directions in a transaction with a lock timeout", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql).toMatch(/^commit;\s*$/m);
    }
  });

  it("refuses anyone but the studio owner before reading", () => {
    expect(body).toMatch(/if auth\.uid\(\) is null or p_studio_id is null or p_client_id is null\s+or not public\.is_studio_owner\(p_studio_id\) then\s+raise exception 'not the owner of this studio' using errcode = '42501';/);
    expect(up).toMatch(/security definer\s+set search_path = pg_catalog, pg_temp/);
  });

  it("scopes to the client (and appointment) before the only limit", () => {
    const scope = body.indexOf("a.client_id = p_client_id");
    const limit = body.indexOf("limit 200");
    expect(scope).toBeGreaterThan(0);
    expect(limit).toBeGreaterThan(scope);
    expect(body.match(/\blimit\b/g)).toHaveLength(1);
    expect(body).toMatch(/p_appointment_id is null or a\.id = p_appointment_id/);
  });

  it("keeps the latest failure per incident (channel, purpose, failure class), as 0236 does, so a US carrier block is not hidden by a later failure of another purpose", () => {
    expect(body).toMatch(/select distinct on \(t\.appointment_id, t\.channel, t\.purpose, t\.failure_class\) t\.\*/);
  });

  it("is callable by authenticated only, revoked by name from every other role", () => {
    expect(up).toMatch(/revoke all on function public\.owner_client_delivery_failures\(uuid, uuid, uuid\)\s+from public, anon, authenticated, service_role;/);
    expect(up).toMatch(/grant execute on function public\.owner_client_delivery_failures\(uuid, uuid, uuid\) to authenticated;/);
  });

  it("changes no table, policy, row or the 0236 read", () => {
    expect(up).not.toMatch(/^\s*(create table|alter table|create policy|alter policy|insert into|update |delete from)/im);
    expect(body).not.toMatch(/owner_delivery_incidents/);
    expect(down).toMatch(/drop function if exists public\.owner_client_delivery_failures\(uuid, uuid, uuid\);/);
  });
});
