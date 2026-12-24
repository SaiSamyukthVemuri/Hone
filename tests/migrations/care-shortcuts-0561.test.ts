import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countVersion } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0561_care_shortcuts.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0561_care_shortcuts.down.sql", "utf8");
const COMMANDS = [
  "create_studio_care_shortcut(uuid, text)",
  "rename_studio_care_shortcut(uuid, timestamptz, text)",
  "set_studio_care_shortcut_archived(uuid, timestamptz, boolean)",
  "reorder_studio_care_shortcuts(uuid, uuid[])",
  "record_session_care_actions(uuid, uuid, uuid[], uuid[], text[], uuid[], uuid)",
];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("0561 care shortcuts release contract", () => {
  it("exists once, below the charting corrections that ship first", () => {
    expect(countVersion("0561")).toBe(1);
  });

  it("marks a finished chart edited when care is recorded or removed on it, like every other chart table (0558)", () => {
    expect(up).toMatch(/create trigger session_care_actions_note_chart_edit\s+after insert or update or delete on public\.session_care_actions\s+for each row execute function public\.note_chart_edited_after_completion\('session_id'\);/);
  });

  it("is apply-first and wraps both directions in a transaction with a lock timeout", () => {
    expect(up.split("\n")[0]).toBe("-- ORDER: apply this BEFORE the application change ships");
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("every command is authenticated-only (CLAUDE.md §5)", () => {
    for (const c of COMMANDS) {
      for (const role of ["public", "anon", "service_role"]) {
        expect(up).toMatch(new RegExp(`revoke execute on function public\\.${esc(c)} from ${role};`));
      }
      expect(up).toMatch(new RegExp(`grant execute on function public\\.${esc(c)} to authenticated;`));
    }
    expect(up).toMatch(/revoke all on function public\.guard_care_shortcut_writer\(\) from public, anon, authenticated, service_role;/);
  });

  it("no API role can write the tables directly; members read through RLS", () => {
    for (const t of ["studio_care_shortcuts", "session_care_actions", "session_care_action_requests"]) {
      expect(up).toMatch(new RegExp(`revoke all on public\\.${t} from public, anon, authenticated, service_role;`));
      expect(up).toMatch(new RegExp(`alter table public\\.${t} enable row level security;`));
      expect(up).toMatch(new RegExp(`create trigger ${t}_one_writer\\s+before insert or update or delete on public\\.${t}`));
    }
    expect(up).not.toMatch(/grant (insert|update|delete|all)/i);
  });

  it("the record command is the only writer of a care action", () => {
    const writers = up.match(/(insert into|update) public\.session_care_actions\b/g) ?? [];
    expect(writers).toHaveLength(2);
    const body = up.slice(up.indexOf("create or replace function public.record_session_care_actions("));
    expect(body).toMatch(/insert into public\.session_care_actions/);
    expect(body).toMatch(/update public\.session_care_actions/);
  });

  it("the rollback drops everything it added and nothing else", () => {
    for (const c of COMMANDS) expect(down).toMatch(new RegExp(`drop function if exists public\\.${esc(c)};`));
    for (const t of ["studio_care_shortcuts", "session_care_actions", "session_care_action_requests"]) {
      expect(down).toMatch(new RegExp(`drop table if exists public\\.${t};`));
    }
    expect(down).toMatch(/drop function if exists public\.guard_care_shortcut_writer\(\);/);
  });
});
