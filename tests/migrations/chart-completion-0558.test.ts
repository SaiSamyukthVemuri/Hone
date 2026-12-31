import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { countVersion, versionsAbove } from "./helpers/migration-state";

const sql = readFileSync(join(process.cwd(), "supabase/migrations/0558_chart_completion_state.sql"), "utf8");
const down = readFileSync(join(process.cwd(), "supabase/rollbacks/0558_chart_completion_state.down.sql"), "utf8");
const body = (name: string) => {
  const m = sql.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`));
  expect(m, name).not.toBeNull();
  return m![0];
};

describe("0558 chart completion state", () => {
  it("has exactly one forward correction for laser charts and a reversible completion function", () => {
    expect(countVersion("0558")).toBe(1);
    expect(versionsAbove("0558")).toEqual(["0559", "0561", "0563", "0564", "0565", "0566", "0568", "0569", "0570", "0571", "0572", "0573", "0574", "0576", "0585", "0595", "0596", "0597", "0598", "0599", "0600", "0601", "0602", "0603", "0604", "0605", "0606", "0607", "0620", "0621", "0622", "0623", "0630", "0631", "0632", "0633", "0634", "0635", "0636", "0637", "0638", "0650", "0652", "0655", "0660", "0661", "0662", "0663", "0666", "0670", "0671", "0672", "0673", "0708", "0741", "0742"]);
    const correction = readFileSync(join(process.cwd(), "supabase/migrations/0573_laser_chart_completion.sql"), "utf8");
    const undo = readFileSync(join(process.cwd(), "supabase/rollbacks/0573_laser_chart_completion.down.sql"), "utf8");
    const prior = sql.slice(sql.indexOf("create or replace function public.complete_session_chart("), sql.indexOf("create or replace function public.reopen_session_chart("));
    expect(undo).toContain(prior);
    expect(correction).toContain("if v_modality = 'laser' then");
    expect(correction).toContain("l.session_id = p_session_id");
    expect(correction).toContain("l.deleted_at is null");
    expect(correction).toContain("b.deleted_at is null");
  });

  it("opens its own transaction with a lock timeout and declares apply-first order", () => {
    expect(sql.split("\n")[0]).toBe("-- ORDER: apply this BEFORE the application change ships");
    expect(sql).toMatch(/^begin;$/m);
    expect(sql).toMatch(/^set local lock_timeout = '5s';$/m);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    expect(down).toMatch(/^begin;$/m);
    expect(down.trimEnd().endsWith("commit;")).toBe(true);
  });

  it("marks only new sessions as tracked: the column is added false, then defaults to true", () => {
    const add = sql.indexOf("add column chart_completion_tracked boolean not null default false");
    const flip = sql.indexOf("alter column chart_completion_tracked set default true");
    expect(add).toBeGreaterThan(0);
    expect(flip).toBeGreaterThan(add);
    expect(sql).not.toMatch(/update public\.sessions\s+set chart_completion_tracked/);
  });

  it("grants: the two commands are authenticated-only; trigger functions are callable by no one", () => {
    for (const sig of ["complete_session_chart(uuid)", "reopen_session_chart(uuid, text)"]) {
      for (const role of ["public", "anon", "service_role", "authenticated"]) {
        expect(sql).toContain(`revoke execute on function public.${sig} from ${role};`);
      }
      expect(sql).toContain(`grant execute on function public.${sig} to authenticated;`);
    }
    for (const sig of ["note_chart_edited_after_completion()", "refuse_session_chart_event_change()"]) {
      for (const role of ["public", "anon", "service_role", "authenticated"]) {
        expect(sql).toContain(`revoke execute on function public.${sig} from ${role};`);
      }
      expect(sql).not.toContain(`grant execute on function public.${sig}`);
    }
    expect(sql).toContain("revoke insert, update, delete, truncate on table public.session_chart_events from anon, authenticated, service_role;");
    expect(sql).toContain("alter table public.session_chart_events enable row level security;");
  });

  it("chart completion never touches appointments, bills, settlements or payments", () => {
    for (const name of ["complete_session_chart", "reopen_session_chart", "note_chart_edited_after_completion"]) {
      const b = body(name);
      for (const t of ["appointments", "visit_bills", "appointment_settlements", "payment_charge_attempts", "visit_payments"]) {
        expect(b, `${name} must not read or write ${t}`).not.toMatch(new RegExp(`public\\.${t}\\b`));
      }
    }
  });

  it("both commands lock the session row and write exactly one audit event", () => {
    for (const name of ["complete_session_chart", "reopen_session_chart"]) {
      const b = body(name);
      expect(b).toMatch(/for no key update/);
      expect(b.match(/insert into public\.session_chart_events/g)).toHaveLength(1);
      expect(b).toContain("public.assert_session_studio_for_actor(p_session_id)");
      expect(b).toContain("public.session_actor_practitioner(");
    }
  });

  it("an edit is noted on the session's clinical tables, and a session's own price and links are not clinical", () => {
    for (const t of ["sessions", "session_blocks", "session_block_areas", "electrolysis_entries", "laser_entries", "treatment_images", "treatment_setup_readings"]) {
      expect(sql).toMatch(new RegExp(`on public\\.${t}\\s[\\s\\S]{0,80}execute function public\\.note_chart_edited_after_completion\\(`));
    }
    const b = body("note_chart_edited_after_completion");
    for (const col of ["chart_completed_at", "chart_completed_by", "chart_completion_tracked", "price_paid_cents", "appointment_id", "treatment_plan_id"]) {
      expect(b).toContain(`'${col}'`);
    }
  });

  it("ties every event to the completion it belongs to, uses the wall clock, and marks an edit once per completion atomically", () => {
    expect(sql).toContain("completion_at timestamptz not null,");
    expect(sql).toMatch(/create unique index session_chart_events_one_edit_per_completion\s+on public\.session_chart_events \(session_id, completion_at\)\s+where kind = 'edited_after_completion';/);
    const note = body("note_chart_edited_after_completion");
    expect(note).toMatch(/on conflict \(session_id, completion_at\) where kind = 'edited_after_completion' do nothing/);
    expect(note).not.toMatch(/\bnow\(\)/);
    expect(note).toContain("clock_timestamp()");
    const done = body("complete_session_chart");
    expect(done).toContain("v_now timestamptz := clock_timestamp();");
    expect(done).not.toMatch(/\bnow\(\)/);
  });

  it("the rollback refuses while any chart is complete or any event exists, and removes only what 0558 added", () => {
    expect(down).toMatch(/raise exception '0558 rollback refused/);
    expect(down).toContain("drop table public.session_chart_events;");
    for (const col of ["chart_completed_at", "chart_completed_by", "chart_completion_tracked"]) {
      expect(down).toContain(`drop column ${col}`);
    }
  });
});
