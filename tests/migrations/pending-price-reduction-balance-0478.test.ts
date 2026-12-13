import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countVersion, isRepoMax } from "./helpers/migration-state";

const previous = readFileSync("supabase/migrations/0394_visit_payment_commands.sql", "utf8");
const migration = readFileSync("supabase/migrations/0478_pending_price_reduction_balance.sql", "utf8");
const rollback = readFileSync("supabase/rollbacks/0478_pending_price_reduction_balance.down.sql", "utf8");

function positionDefinition(sql: string): string {
  const definition = sql.match(/^create (?:or replace )?function public\.visit_payment_position\([\s\S]*?^\$\$;$/m)?.[0];
  if (!definition) throw new Error("Missing visit payment position definition");
  return definition.replace(/^create function/, "create or replace function");
}

describe("0478 pending price reduction balance", () => {
  it("is the unique repository maximum", () => {
    expect(countVersion("0478")).toBe(1);
    expect(isRepoMax("0478")).toBe(true);
  });

  it("changes only the price reduction predicate and restores the original position function on rollback", () => {
    const original = positionDefinition(previous);
    const body = (definition: string) => definition.replace(/^\s*--[^\n]*\n/gm, "");
    expect(body(positionDefinition(migration))).toBe(body(original).replace(
      "pr.kind = 'price_reduction' and pr.status = 'succeeded'",
      "pr.kind = 'price_reduction' and pr.status in ('pending_stripe', 'succeeded')",
    ));
    expect(positionDefinition(rollback)).toBe(original);
    for (const sql of [migration, rollback]) {
      expect(sql.match(/^create (?:or replace )?function .+$/gm)).toEqual(["create or replace function public.visit_payment_position(p_studio uuid, p_appointment uuid)"]);
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';$/m);
      expect(sql).toMatch(/^commit;$/m);
      expect(sql).not.toMatch(/^(?:grant|revoke) /im);
    }
  });

  it("pins the exact predecessor and replacement bodies in both directions", () => {
    const bodyMd5 = (sql: string) => createHash("md5").update(positionDefinition(sql).split("$$")[1]).digest("hex");
    const legacy = `'${bodyMd5(previous)}'`;
    const fixed = `'${bodyMd5(migration)}'`;
    const pivot = "create or replace function public.visit_payment_position";
    expect(migration.indexOf(legacy)).toBeGreaterThan(-1);
    expect(migration.indexOf(legacy)).toBeLessThan(migration.indexOf(pivot));
    expect(migration.indexOf(fixed)).toBeGreaterThan(migration.indexOf(pivot));
    expect(rollback.indexOf(fixed)).toBeGreaterThan(-1);
    expect(rollback.indexOf(fixed)).toBeLessThan(rollback.indexOf(pivot));
    expect(rollback.indexOf(legacy)).toBeGreaterThan(rollback.indexOf(pivot));
  });
});
