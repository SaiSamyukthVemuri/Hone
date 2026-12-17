import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0532_client_archive_upcoming_guard.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0532_client_archive_upcoming_guard.down.sql", "utf8");

describe("0532 client archive upcoming-visit guard release contract", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0532")).toBe(true);
  });

  it("is apply-first and wraps both directions in transactions with a lock timeout", () => {
    expect(up.split("\n")[0]).toBe("-- ORDER: apply this BEFORE the application change ships");
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("revokes both trigger functions from every caller role and grants nothing", () => {
    for (const fn of ["guard_client_archive_upcoming_visits", "lock_client_for_upcoming_visit"]) {
      expect(up).toContain(`revoke all on function public.${fn}() from public, anon, authenticated, service_role;`);
    }
    expect(up).not.toMatch(/\bgrant\b/i);
  });

  it("only locks the client for a booking and never refuses or changes it", () => {
    const lock = up.slice(up.indexOf("function public.lock_client_for_upcoming_visit"), up.indexOf("revoke all"));
    expect(lock).toMatch(/for share;/);
    expect(lock).not.toMatch(/raise|update |delete |insert /i);
  });

  it("the down file removes exactly what the forward file adds", () => {
    expect(down).toMatch(/drop trigger if exists upcoming_visit_locks_client on public\.appointments;/);
    expect(down).toMatch(/drop trigger if exists client_archive_requires_resolved_visits on public\.clients;/);
    expect(down).toMatch(/drop function if exists public\.lock_client_for_upcoming_visit\(\);/);
    expect(down).toMatch(/drop function if exists public\.guard_client_archive_upcoming_visits\(\);/);
  });
});
