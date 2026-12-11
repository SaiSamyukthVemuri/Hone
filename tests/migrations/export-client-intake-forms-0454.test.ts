import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

// 0454 (HON-224): SOURCE contract for the export audit map change and its down file. Behaviour is proved on a real database by
// tests/db/export-client-intake-forms.db.test.ts (an export that writes client_intake_forms.csv is recorded by the audit command).

const PREV = readFileSync("supabase/migrations/0386_export_treatment_setup_readings.sql", "utf8");
const UP = readFileSync("supabase/migrations/0454_export_client_intake_forms.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0454_export_client_intake_forms.down.sql", "utf8");
const body = (sql: string) => sql.match(/\nas \$\$([\s\S]*?)\$\$;\n/)![1];
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const ENTRY = '"client_intake_forms":"client_intake_forms.csv"';

describe("0454 is shaped like a sealed migration", () => {
  it("opens its own transaction and arms lock_timeout inside it", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout = '5s'"));
    }
  });
  // The current maximum's own test may pin this; it is the one place, and it moves on with the next migration (CLAUDE.md section 2).
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0454")).toBe(true);
  });
});

describe("0454 up: the 0386 body plus exactly one map entry", () => {
  it("the new body is the 0386 body with only the client_intake_forms entry added", () => {
    expect(body(UP)).toBe(body(PREV).replace('"treatment_setup_readings":"treatment_setup_readings.csv"}', `"treatment_setup_readings":"treatment_setup_readings.csv",${ENTRY}}`));
    expect(body(UP)).not.toBe(body(PREV));
  });
  it("guards on the 0386 body's md5 before the replace, and checks the new body's md5 after", () => {
    const guard = UP.indexOf(`md5(p.prosrc) = '${md5(body(PREV))}'`);
    const replace = UP.indexOf("create or replace function public.record_studio_export_audit_governed(");
    const after = UP.indexOf(`md5(p.prosrc) = '${md5(body(UP))}'`);
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(replace);
    expect(after).toBeGreaterThan(replace);
  });
  it("keeps the function service_role only: revokes from all four roles by name, grants only service_role", () => {
    expect(UP).toMatch(/revoke all on function public\.record_studio_export_audit_governed\([^)]*\) from public, anon, authenticated, service_role;/);
    expect(UP.match(/^grant /gm)).toHaveLength(1);
    expect(UP).toMatch(/^grant execute on function public\.record_studio_export_audit_governed\([^)]*\) to service_role;$/m);
    expect(UP).toMatch(/security definer set search_path = '' set lock_timeout = '5s'/);
  });
  it("changes nothing but that one function", () => {
    expect(UP).not.toMatch(/\b(create|alter|drop) (table|policy|index|trigger)\b/i);
    expect(UP.match(/create or replace function/g)).toHaveLength(1);
  });
});

describe("0454 down restores the 0386 body", () => {
  it("guards on the 0454 body and restores the 0386 body byte for byte", () => {
    expect(DOWN.indexOf(`md5(p.prosrc) = '${md5(body(UP))}'`)).toBeGreaterThan(-1);
    expect(body(DOWN)).toBe(body(PREV));
    expect(DOWN).toContain(`md5(p.prosrc) = '${md5(body(PREV))}'`);
    expect(DOWN).toMatch(/^grant execute on function public\.record_studio_export_audit_governed\([^)]*\) to service_role;$/m);
  });
});
