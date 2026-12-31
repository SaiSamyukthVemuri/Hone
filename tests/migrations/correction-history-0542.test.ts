import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { versionsAbove, countVersion } from "./helpers/migration-state";
import { EXPORT_RESOURCE_REGISTRY } from "../../lib/export/resource-registry";

const UP = "supabase/migrations/0542_clinical_correction_history.sql";
const DOWN = "supabase/rollbacks/0542_clinical_correction_history.down.sql";
const read = (p: string) => readFileSync(p, "utf8");
const fn = (sql: string, name: string) => {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start, `${name} is defined`).toBeGreaterThanOrEqual(0);
  return sql.slice(start, sql.indexOf("$$;", sql.indexOf("$$", sql.indexOf("as $$", start) + 5)) + 3);
};
const norm = (s: string) => s.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim();

describe("0542 clinical correction history (PD-P16-01)", () => {
  it("has exactly the expected successors on the integrated branch", () => {
    expect(countVersion("0542")).toBe(1);
    expect(versionsAbove("0542").sort()).toEqual(["0547", "0557", "0558", "0559", "0561", "0563", "0564", "0565", "0566", "0568", "0569", "0570", "0571", "0572", "0573", "0574", "0576", "0585", "0595", "0596", "0597", "0598", "0599", "0600", "0601", "0602", "0603", "0604", "0605", "0606", "0607", "0620", "0621", "0622", "0623", "0630", "0631", "0632", "0633", "0634", "0635", "0636", "0637", "0638", "0650", "0652", "0655", "0660", "0661", "0662", "0663", "0666", "0670", "0671", "0672", "0673", "0708", "0741", "0742"]);
  });

  it("opens its own transaction with a lock timeout in both directions", () => {
    for (const sql of [read(UP), read(DOWN)]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
    expect(read(UP)).toMatch(/^-- ORDER: app-independent/m);
  });

  it("records every field Sam decided, laser included", () => {
    const capture = fn(read(UP), "capture_treatment_reading_change");
    const blocks = capture.match(/when 'session_blocks' then v_fields := array\[([^\]]*)\]/)![1];
    const entries = capture.match(/when 'electrolysis_entries' then v_fields := array\[([^\]]*)\]/)![1];
    for (const f of ["side", "primary_area", "custom_area_detail", "block_notes", "reaction_notes", "caution_note", "numbing_notes"]) expect(blocks).toContain(`'${f}'`);
    for (const f of ["area", "areas", "comments", "observation_chips"]) expect(entries).toContain(`'${f}'`);
    expect(capture).toMatch(/when 'laser_entries' then v_fields := array\['zone','observation_notes','session_number','equipment_params\.fluence','equipment_params\.pulse_width','equipment_params\.spot_size'\]/);
  });

  it("redefines the area-set command as the 0156 body plus the recorder, nothing else", () => {
    const before = norm(fn(read("supabase/migrations/0156_conditional_numbing_notes.sql"), "update_session_block_with_areas"));
    const after = norm(fn(read(UP), "update_session_block_with_areas"));
    const stripped = after
      .replace(" v_old_areas jsonb;", "")
      .replace(/ v_old_areas := public\.block_area_set\(p_block_id\);/, "")
      .replace(/ perform public\.record_block_area_set_change\(p_block_id, v_old_areas\);/, "");
    expect(stripped).toBe(before);
    expect(after).not.toBe(before);
  });

  it("closes the new helpers to every API role and changes no existing grant", () => {
    const up = read(UP);
    for (const f of ["block_area_set(uuid)", "record_block_area_set_change(uuid, jsonb)"]) {
      for (const role of ["public", "anon", "authenticated", "service_role"]) {
        expect(up).toContain(`revoke execute on function public.${f} from ${role};`);
      }
    }
    expect(up).not.toMatch(/grant /i);
    expect(up).not.toMatch(/update public\.treatment_reading_change_events|delete from public\.treatment_reading_change_events|insert into public\.(electrolysis_entries|session_blocks)/i);
  });

  it("no longer claims the history holds no narrative text, and export stays pending with those fields named", () => {
    expect(read(UP)).toMatch(/comment on table public\.treatment_reading_change_events is\s+'[^']*free clinical text/i);
    const entry = EXPORT_RESOURCE_REGISTRY.treatment_reading_change_events as { kind: string; reason: string };
    expect(entry.kind).toBe("pending");
    for (const f of ["area", "areas", "comments", "observation_chips", "side", "primary_area", "custom_area_detail", "block_notes", "reaction_notes", "caution_note", "numbing_notes", "block_areas", "zone", "observation_notes"]) expect(entry.reason).toContain(f);
  });

  it("the rollback restores 0244's recorder and 0156's command, and keeps every recorded correction", () => {
    const down = read(DOWN);
    expect(norm(fn(down, "capture_treatment_reading_change"))).toBe(norm(fn(read("supabase/migrations/0244_treatment_reading_change_history.sql"), "capture_treatment_reading_change")));
    expect(norm(fn(down, "update_session_block_with_areas"))).toBe(norm(fn(read("supabase/migrations/0156_conditional_numbing_notes.sql"), "update_session_block_with_areas")));
    expect(down).not.toMatch(/drop table|delete from public\.treatment_reading_change_events|truncate/i);
  });
});
