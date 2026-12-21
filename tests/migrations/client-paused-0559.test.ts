import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0559_client_paused_status.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0559_client_paused_status.down.sql", "utf8");
const code = (sql: string) => sql.replace(/--.*$/gm, "");

describe("0559 client Paused status", () => {
  it("is the only 0559 file", () => {
    expect(countVersion("0559")).toBe(1);
    expect(fileForVersion("0559")).toBe("0559_client_paused_status.sql");
  });
  it("ships before the application that reads it", () => {
    expect(up).toMatch(/^-- ORDER: apply this BEFORE the application change ships/m);
  });
  it("wraps both directions in a transaction with a lock timeout", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });
  it("adds only the two pause columns, a same-studio actor key and a pairing check; no function, grant or policy", () => {
    const sql = code(up);
    expect(sql).toMatch(/alter table public\.clients\s+add column paused_at timestamptz,\s+add column paused_by uuid;/);
    expect(sql).toMatch(/add constraint clients_paused_by_same_studio_fk\s+foreign key \(paused_by, studio_id\)\s+references public\.practitioners \(id, studio_id\)\s+on delete restrict/);
    expect(sql).toMatch(/add constraint clients_paused_by_needs_paused_at\s+check \(paused_by is null or paused_at is not null\)/);
    expect(sql).not.toMatch(/\bstatus\b|create (or replace )?function|grant |create policy|alter policy|\bupdate public\.clients\b/i);
  });
  it("rolls back by dropping exactly what it added", () => {
    const sql = code(down);
    expect(sql).toMatch(/drop constraint if exists clients_paused_by_needs_paused_at/);
    expect(sql).toMatch(/drop constraint if exists clients_paused_by_same_studio_fk/);
    expect(sql).toMatch(/drop column if exists paused_by,\s+drop column if exists paused_at;/);
  });
});
