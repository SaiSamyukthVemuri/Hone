import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { versionsAbove, countVersion } from "./helpers/migration-state";

const UP = readFileSync("supabase/migrations/0547_chart_write_preconditions.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0547_chart_write_preconditions.down.sql", "utf8");
const FORMS = [
  "set_next_session_note(uuid, uuid, text, text)",
  "set_session_performer(uuid, uuid, uuid, uuid)",
  "edit_session_started_at(uuid, uuid, timestamptz, timestamptz)",
  "set_session_treatment_plan(uuid, uuid, uuid, uuid)",
  "set_treatment_image_note(uuid, uuid, text, text)",
];

describe("0547 chart write preconditions", () => {
  it("has exactly the expected successors on the integrated branch", () => {
    expect(countVersion("0547")).toBe(1);
    expect(versionsAbove("0547").sort()).toEqual(["0557", "0558", "0559", "0561", "0563", "0564", "0565", "0566", "0568", "0569", "0570", "0571", "0572", "0573", "0574", "0576", "0585", "0595", "0596", "0597", "0598", "0599", "0600", "0601", "0602", "0603", "0604", "0605", "0606", "0607", "0620", "0621", "0622", "0623", "0630", "0631", "0632", "0633", "0634", "0635", "0636", "0637", "0638", "0650", "0652", "0655", "0660", "0661", "0662", "0663", "0666", "0670", "0671", "0672", "0673", "0708", "0741", "0742"]);
  });

  it("opens its own transaction with a lock timeout in both directions, and ships before the app", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
    expect(UP).toMatch(/^-- ORDER: apply this BEFORE the application change ships/);
  });

  it("refuses a stale save with HN409 in every form, and never with 40001", () => {
    expect(UP.match(/using errcode = 'HN409'/g)).toHaveLength(5);
    expect(UP.replace(/--[^\n]*/g, "")).not.toMatch(/40001|serialization_failure/);
    expect(UP.match(/ is distinct from p_expected_| is distinct from nullif\(btrim\(coalesce\(p_expected_note/g)).toHaveLength(5);
    expect(UP.match(/\bfor update;/g)).toHaveLength(5);
  });

  it("creates new forms only: the three-argument forms are left for one release", () => {
    expect(UP).not.toMatch(/create or replace function/);
    expect(UP).not.toMatch(/drop function/);
  });

  for (const f of FORMS) {
    it(`${f}: closed to public, anon and service_role; granted to authenticated; dropped by the down`, () => {
      for (const role of ["public", "anon", "service_role"]) {
        expect(UP).toContain(`revoke execute on function public.${f} from ${role};`);
      }
      expect(UP).toContain(`grant execute on function public.${f} to authenticated;`);
      expect(DOWN).toContain(`drop function if exists public.${f};`);
    });
  }
});
