import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0567_deleted_visit_takes_no_write.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0567_deleted_visit_takes_no_write.down.sql", "utf8");
const m0166 = readFileSync("supabase/migrations/0166_session_block_electrolysis_commands.sql", "utf8");
const m0167 = readFileSync("supabase/migrations/0167_session_write_commands.sql", "utf8");

function fn(sql: string, name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const end = sql.indexOf("$$;", sql.indexOf("as $$", start)) + 3;
  return sql.slice(start, end);
}
const md5 = (s: string) => createHash("md5").update(s).digest("hex");

describe("0567 a deleted visit takes no write: release contract", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0567")).toBe(true);
  });

  it("is deploy-first-compatible and wraps both directions in a transaction with a lock timeout", () => {
    expect(up.split("\n")[0]).toBe(
      "-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is in production; the receipt names the tests that prove it)",
    );
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("the gate refuses a deleted visit and gains no record_status check (decision 13)", () => {
    const gate = fn(up, "assert_session_writable");
    expect(gate).toMatch(/where s\.id = p_session_id\s+and s\.deleted_at is null/);
    expect(gate).not.toMatch(/record_status/);
    expect(gate).toMatch(/returns uuid\s+language plpgsql\s+security definer\s+set search_path = ''/);
  });

  it("soft_delete_session answers 'already removed' only after the caller, studio and client checks", () => {
    const body = fn(up, "soft_delete_session");
    const pre = body.slice(0, body.indexOf("public.assert_session_writable("));
    expect(pre).toMatch(/auth\.uid\(\) is not null/);
    expect(pre).toMatch(/s\.client_id = p_client_id/);
    expect(pre).toMatch(/s\.deleted_at is not null/);
    expect(pre).toMatch(/p\.studio_id = s\.studio_id\s+and p\.user_id = auth\.uid\(\)\s+and p\.active = true/);
    expect(pre).toMatch(/'This session has already been removed\.'/);
    expect(body).toMatch(/and s\.deleted_at is null\s+returning s\.id into v_id;/);
  });

  it("changes no grant: CREATE OR REPLACE keeps the ACLs of both functions", () => {
    expect(up).not.toMatch(/\b(grant|revoke)\b/i);
    expect(down).not.toMatch(/\b(grant|revoke)\b/i);
    for (const role of ["public", "anon", "service_role", "authenticated"]) {
      expect(m0166).toMatch(new RegExp(`revoke execute on function public\\.assert_session_writable\\(uuid, uuid\\) from ${role};`));
    }
  });

  it("the rollback restores both functions exactly as 0166 and 0167 defined them", () => {
    expect(md5(fn(down, "assert_session_writable"))).toBe(md5(fn(m0166, "assert_session_writable")));
    expect(md5(fn(down, "soft_delete_session"))).toBe(md5(fn(m0167, "soft_delete_session")));
    expect(fn(down, "assert_session_writable")).not.toMatch(/deleted_at/);
  });
});
