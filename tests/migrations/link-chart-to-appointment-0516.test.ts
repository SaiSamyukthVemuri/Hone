import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0516_link_chart_to_appointment.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0516_link_chart_to_appointment.down.sql", "utf8");
const body = up.slice(up.indexOf("as $$"), up.lastIndexOf("$$;"));

describe("0516 link a standalone chart to an appointment (HELD)", () => {
  it("is the only migration that carries its number", () => {
    expect(countVersion("0516")).toBe(1);
    expect(fileForVersion("0516")).toBe("0516_link_chart_to_appointment.sql");
  });

  it("wraps both directions in a transaction with a lock timeout", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("is callable by signed-in users only, and checks the owner inside", () => {
    for (const role of ["public", "anon", "service_role"]) {
      expect(up).toContain(`revoke execute on function public.link_chart_to_appointment(uuid, uuid, uuid) from ${role};`);
    }
    expect(up).toContain("grant execute on function public.link_chart_to_appointment(uuid, uuid, uuid) to authenticated;");
    expect(body).toMatch(/p\.user_id = auth\.uid\(\) and p\.active and p\.role = 'owner'/);
    expect(up).toMatch(/security definer\s+set search_path = pg_catalog, public/);
  });

  it("takes start_session's coalesce lock, then the visit's settlement lock, before any row lock", () => {
    const coalesce = body.indexOf("pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(");
    const settlement = body.indexOf("pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id))");
    expect(coalesce).toBeGreaterThan(0);
    expect(coalesce).toBeLessThan(settlement);
    expect(settlement).toBeLessThan(body.indexOf("for update"));
  });

  it("never relinks a chart, never gives a visit a second chart, and refuses a chart with a card attempt", () => {
    expect(body).toContain("'linked_elsewhere'");
    expect(body).toContain("'appointment_has_chart'");
    expect(body).toContain("'chart_has_card_attempt'");
    expect(body).toContain("'different_client'");
    expect(body).toContain("'different_practitioner'");
    expect(body).toContain("'chart_finalized'");
    expect(body).toMatch(/where s\.id = p_session_id and s\.studio_id = p_studio_id and s\.appointment_id is null;/);
    expect(body).not.toMatch(/delete from|update public\.appointments/i);
  });

  it("rolls back by dropping only the command", () => {
    expect(down).toContain("drop function if exists public.link_chart_to_appointment(uuid, uuid, uuid);");
    expect(down).not.toMatch(/update|delete/i);
  });
});
