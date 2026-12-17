import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0546_tax_rate_versions.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0546_tax_rate_versions.down.sql", "utf8");

describe("0546 tax rate versions release contract", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0546")).toBe(true);
  });
  it("wraps both directions in a transaction with a lock timeout", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });
  it("re-derives only the two bodies it replaces, pinned to the versions it was written against", () => {
    expect(up).toContain("e7337e71c4dc5c314b665dc73253ba27");
    expect(up).toContain("6b192462a7f685b69e4bf9de3e013766");
    expect(up.match(/create or replace function/g)).toHaveLength(2);
  });
  it("the new command is for signed-in owners only: revoked from public, anon and service_role", () => {
    expect(up).toMatch(/revoke all privileges on function public\.change_studio_tax_rate\(uuid, uuid, integer, date, boolean\) from public, anon, authenticated, service_role;/);
    expect(up).toMatch(/grant execute on function public\.change_studio_tax_rate\(uuid, uuid, integer, date, boolean\) to authenticated;/);
  });
  it("never assesses a silent zero when the visit date needs a tax it cannot determine (D-4 by hand)", () => {
    expect(up).toContain("'tax_history_unknown'");
    expect(up).toMatch(/create table public\.studio_tax_service_history/);
    expect(up).toMatch(/alter table public\.studio_tax_service_history enable row level security;/);
    expect(up).toMatch(/revoke all on public\.studio_tax_service_history from public, anon, authenticated, service_role;/);
    expect(down).toContain("drop table public.studio_tax_service_history;");
  });
  it("the rollback refuses once any version link exists, and otherwise restores the 0442 and 0446 bodies", () => {
    expect(down).toMatch(/replaces_studio_tax_id is not null/);
    expect(down).toMatch(/raise exception '0546 rollback/);
    expect(down).toContain("drop function public.change_studio_tax_rate(uuid, uuid, integer, date, boolean);");
    expect(down).toContain("drop column replaces_studio_tax_id");
  });
});
