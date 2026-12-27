import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, versionsAbove } from "./helpers/migration-state";

// 0595: source contract. The two-session race is proved in tests/db/cancel-schedule-lock-0595.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP = read(`supabase/migrations/${fileForVersion("0595")}`);
const DOWN = read("supabase/rollbacks/0595_cancel_schedule_binding_lock.down.sql");
const BEFORE = read(`supabase/migrations/${fileForVersion("0430")}`);
const body = (sql: string) => sql.slice(sql.indexOf("function public.record_hone_cancel_schedule(")).split("end $$;")[0];
const LOCKED = normalizeSql("and customer_id=p_customer and state='paid' for update; if not found");

describe("0595 the cancellation schedule's binding check holds the row", () => {
  it("retains 0595 below a later migration", () => {
    expect(versionsAbove("0595").length).toBeGreaterThan(0);
  });

  it("adds the row lock to the check and nothing else", () => {
    expect(body(UP)).toContain(LOCKED);
    expect(body(UP).replace(" for update;", ";")).toBe(body(BEFORE));
    expect(UP).not.toMatch(/grant |revoke |drop /);
  });

  it("the rollback is 0430's function again", () => expect(body(DOWN)).toBe(body(BEFORE)));

  it("each file runs in its own transaction with a lock timeout", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(normalizeSql("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });
});
