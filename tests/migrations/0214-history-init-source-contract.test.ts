import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// 0214 pins the universe of money-shaped tables that
// initialize_studio_payment_jurisdiction_from_history checks. 0214 is applied
// and frozen, so a later migration that adds a money-shaped table makes G2
// fail until a new migration extends the universe: that migration redefines the command with the larger universe
// (0393 did, for the visit payment ledger), and the universe is read from the LATEST migration that defines it. G3 holds the EXEMPT list
// that tests/migrations/exemption-db-pairing.test.ts uses as its discovery anchor.

const ROOT = path.resolve(__dirname, "../..");
const MIGRATIONS = path.join(ROOT, "supabase/migrations");
const SOURCE = process.env.T0214_SQL_SOURCE
  ?? path.join(MIGRATIONS, "0214_studio_payment_jurisdiction.sql");
const SQL = readFileSync(SOURCE, "utf8");
const CODE = SQL.replace(/--[^\n]*/g, "");
// The live definition of the command is the latest migration that (re)defines it, not 0214 itself.
const latest = (fn: string) => readFileSync(process.env.T0214_SQL_SOURCE
  ?? path.join(
    MIGRATIONS,
    readdirSync(MIGRATIONS).filter((n) => n.endsWith(".sql")).sort().filter((n) =>
      readFileSync(path.join(MIGRATIONS, n), "utf8").includes(`create or replace function public.${fn}(\n`),
    ).pop()!,
  ), "utf8").replace(/--[^\n]*/g, "");

// exemption-db-pair: tests/db/studio-payment-jurisdiction-history-init.db.test.ts | initialize_studio_payment_jurisdiction_from_history | stripe_events
const EXEMPT = ["stripe_events"];
const body = (fn: string, code = CODE) => {
  const at = code.indexOf(`create or replace function public.${fn}(`);
  expect(at, fn).toBeGreaterThanOrEqual(0);
  const start = code.indexOf("$$", at);
  return code.slice(start, code.indexOf("$$", start + 2));
};

describe("G2/G3 the money-table universe is pinned (F5)", () => {
  /** Every table any migration creates with a currency, stripe_account_id or *_cents column, minus drops. */
  function derived(): string[] {
    const cols = new Map<string, Set<string>>();
    const add = (t: string, c: string) => { if (!cols.has(t)) cols.set(t, new Set()); cols.get(t)!.add(c); };
    for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith(".sql")).sort()) {
      const s = readFileSync(path.join(MIGRATIONS, f), "utf8").replace(/--[^\n]*/g, "");
      for (const m of s.matchAll(/create table (?:if not exists )?public\.(\w+)\s*\(([\s\S]*?)\n\s*\);/g)) {
        for (const c of m[2].matchAll(/^\s*(\w+)\s+(?:text|integer|bigint|numeric|uuid|boolean|int|smallint)/gm)) add(m[1], c[1]);
      }
      for (const m of s.matchAll(/alter table (?:if exists )?public\.(\w+)([\s\S]*?);/g)) {
        for (const c of m[2].matchAll(/add column (?:if not exists )?(\w+)/g)) add(m[1], c[1]);
      }
      for (const m of s.matchAll(/drop table (?:if exists )?public\.(\w+)/g)) cols.delete(m[1]);
    }
    return [...cols].filter(([, cs]) => [...cs].some((c) => c === "currency" || c === "stripe_account_id" || c.endsWith("_cents")))
      .map(([t]) => t).sort();
  }
  const COMMANDS = ["initialize_studio_payment_jurisdiction_from_history", "initialize_studio_payment_jurisdiction_from_history_v2"];
  const pinned = (fn = COMMANDS[0]) => {
    const m = /c_money_universe constant text\[\] := array\[([\s\S]*?)\];/.exec(body(fn, latest(fn)));
    expect(m, "c_money_universe").not.toBeNull();
    return [...m![1].matchAll(/'(\w+)'/g)].map((x) => x[1]).sort();
  };

  it("G2 the pinned universe equals the tables the migrations define", () => {
    for (const fn of COMMANDS) expect(pinned(fn), fn).toEqual(derived());
  });

  it("G3 every pinned table is checked by the command or its helper, or is a named exemption", () => {
    for (const fn of COMMANDS) {
      const checked = body(fn, latest(fn)) + body("studio_named_stripe_accounts");
      for (const t of pinned(fn)) {
        if (EXEMPT.includes(t)) continue;
        expect(checked, `${fn} ${t}`).toMatch(new RegExp(`public\\.${t}\\b`));
      }
    }
  });
});
