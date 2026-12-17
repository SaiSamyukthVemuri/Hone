import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0545_consent_signature_submission_id.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0545_consent_signature_submission_id.down.sql", "utf8");
const code = (sql: string) => sql.replace(/--[^\n]*/g, "");

describe("0545 consent signature submission id release contract", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0545")).toBe(true);
  });

  it("wraps both directions in one transaction with a lock timeout", () => {
    for (const sql of [up, down]) {
      expect(code(sql)).toMatch(/^\s*begin;\s+set local lock_timeout = '5s';/);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("is additive: one nullable column and one partial unique index, no backfill, no grant or policy change", () => {
    const sql = code(up);
    expect(sql).toMatch(/alter table public\.client_consent_signatures add column submission_id uuid;/);
    expect(sql).toMatch(
      /create unique index client_consent_signatures_submission_uniq\s+on public\.client_consent_signatures \(studio_id, client_id, submission_id\)\s+where submission_id is not null;/,
    );
    expect(sql).not.toMatch(/\b(update|delete|insert|grant|revoke|policy|function|default)\b|(?<!is )not null/i);
  });

  it("the rollback refuses unless 0545 is applied and removes only what 0545 added", () => {
    const sql = code(down);
    expect(sql).toMatch(/to_regclass\('public\.client_consent_signatures_submission_uniq'\) is null then\s+raise exception/);
    expect(sql).toMatch(/drop index public\.client_consent_signatures_submission_uniq;/);
    expect(sql).toMatch(/alter table public\.client_consent_signatures drop column submission_id;/);
    expect(sql).not.toMatch(/\b(update|delete from|insert|grant|revoke)\b/i);
  });
});
