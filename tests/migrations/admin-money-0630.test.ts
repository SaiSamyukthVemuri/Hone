import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";

// 0630 and 0631: source contract. Behaviour is proved in tests/db/admin-money-0630.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const n = normalizeSql;
const PARTS = [
  { version: "0630", down: "0630_admin_money_and_periods", tables: ["hone_money_entries", "hone_money_syncs", "hone_subscription_changes", "hone_invoice_tax_reviews", "hone_tax_registration_reviews"],
    commands: ["record_hone_money(boolean, jsonb)", "sync_hone_subscription_changes(jsonb)", "hone_business_money(boolean, timestamptz)", "hone_business_paid_until()", "hone_invoices_without_tax(boolean)", "hone_business_people()"] },
  { version: "0631", down: "0631_admin_sample_rows", tables: ["hone_sample_rows"], commands: ["load_hone_sample(jsonb)", "keep_hone_sample_review(text, text, jsonb)", "remove_hone_sample()"] },
];

describe.each(PARTS)("$version", ({ version, down, tables, commands }) => {
  const UP = read(`supabase/migrations/${fileForVersion(version)}`);
  const DOWN = read(`supabase/rollbacks/${down}.down.sql`);
  it("exists once, and both files run in their own transaction with a lock timeout", () => {
    expect(countVersion(version)).toBe(1);
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(n("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith(n("commit;"))).toBe(true);
    }
  });
  it("only adds: no table, row, function or trigger that is there is changed", () => {
    expect(UP).not.toMatch(/or replace|drop (table|function|trigger|policy)|update public\.|add column/);
    for (const [, name] of UP.matchAll(/alter table public\.(\w+)/g)) expect(tables).toContain(name);
    for (const [, name] of UP.matchAll(/ on public\.(\w+) for each row/g)) expect(tables).toContain(name);
  });
  it("every table has row level security and every command is for the server only", () => {
    for (const table of tables) {
      expect(UP).toContain(n(`alter table public.${table} enable row level security;`));
      expect(DOWN).toContain(n(`drop table public.${table};`));
    }
    for (const command of commands) {
      expect(UP).toContain(n(`revoke all on function public.${command} from public, anon, authenticated, service_role;`));
      expect(UP).toContain(n(`grant execute on function public.${command} to service_role;`));
      expect(DOWN).toContain(n(`drop function public.${command};`));
    }
    expect(UP.match(/security definer set search_path = ''/g)!.length).toBe(UP.match(/create function/g)!.length);
    expect(UP).not.toMatch(/grant [^;]* to (public|anon|authenticated)/);
  });
  it("no table column is named currency or *_cents, which would stop studios from setting up card payments", () => {
    for (const [table] of UP.matchAll(/create table public\.[\s\S]*?\);/g)) expect(table).not.toMatch(/[(,] ?(currency|\w+_cents|stripe_account_id) /);
  });
});

it("0631 is the newest migration", () => expect(isRepoMax("0631")).toBe(true));
