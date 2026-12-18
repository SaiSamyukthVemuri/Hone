import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0550_settlement_overpayment_guard.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0550_settlement_overpayment_guard.down.sql", "utf8");

const md5 = (text: string) => createHash("md5").update(text).digest("hex");
const body = (sql: string, fn: string) =>
  sql.match(new RegExp(`create or replace function public\\.${fn}\\([\\s\\S]*?\\nas \\$\\$([\\s\\S]*?)\\$\\$;`))![1];
const guarded = (sql: string, fn: string) =>
  sql.match(new RegExp(`to_regprocedure\\('public\\.${fn}\\([^)]*\\)'\\)\\) is distinct from '([0-9a-f]{32})'`))![1];
const FNS = ["record_appointment_settlement", "supersede_appointment_settlement"];

describe("0550 settlement overpayment guard release contract", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0550")).toBe(true);
  });
  it("wraps both directions in a transaction with a lock timeout and keeps the existing grants", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
      expect(sql).not.toMatch(/grant execute|drop function/i);
      expect(sql.match(/create or replace function/g)).toHaveLength(2);
    }
  });
  it("is written against the 0446 bodies it replaces, pinned by md5, and the rollback restores them", () => {
    expect(up).toMatch(/record_appointment_settlement[\s\S]*is distinct from '[0-9a-f]{32}'/);
    expect(up).toMatch(/supersede_appointment_settlement[\s\S]*is distinct from '[0-9a-f]{32}'/);
    expect(up.match(/'exceeds_taxed_total'/g)?.length).toBe(2);
    expect(down).not.toContain("exceeds_taxed_total");
  });
  it("each direction guards on the exact body the other installs, so the rollback can run after the apply", () => {
    for (const fn of FNS) {
      expect(guarded(down, fn), `${fn}: rollback guard`).toBe(md5(body(up, fn)));
      expect(guarded(up, fn), `${fn}: apply guard`).toBe(md5(body(down, fn)));
    }
  });
});
