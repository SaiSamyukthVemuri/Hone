import { readFileSync } from "node:fs";
import nodePath from "node:path";

import { describe, expect, it } from "vitest";

const root = (rel: string) => nodePath.resolve(__dirname, "../../..", rel);

const sql = readFileSync(
  root("supabase/migrations/0223_machine_inventory_and_setup_readings.sql"),
  "utf8",
)
  .replace(/--[^\n]*/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");

const ts = (rel: string) =>
  readFileSync(root(rel), "utf8")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");

const CATALOGUES = [
  "lib/machines/catalogue.ts",
  "lib/machines/synthetic-profile.ts",
];

const flaggedIn = (sources: ReadonlyArray<[string, string]>): string[] =>
  sources.filter(([, text]) => /associationRequired:\s*true/.test(text)).map(([rel]) => rel);

const flagged = flaggedIn(CATALOGUES.map((rel) => [rel, ts(rel)] as [string, string]));

const tableFrom = sql.indexOf("create table if not exists public.machine_profile_mode_contract");
const tableBlock =
  tableFrom === -1 ? "" : sql.slice(tableFrom, sql.indexOf(");", tableFrom));
const published = /association_required/.test(tableBlock);

const refused = /association_required/.test(sql) && /requires an association/i.test(sql);

describe("the deferred association requirement cannot ship half-done", () => {
  it("ANTI-VACUITY: the three detectors can all see their subject", () => {
    expect(tableFrom, "the mode-contract table was not found in 0223").toBeGreaterThan(-1);
    expect(tableBlock).toMatch(/channels_max/);
    expect(tableBlock.length).toBeGreaterThan(200);
    expect(tableBlock.length).toBeLessThan(3000);
    for (const rel of CATALOGUES) {
      const mutated = ts(rel).replace(
        /associationRequired:\s*false/,
        "associationRequired: true",
      );
      expect(
        flaggedIn([[rel, mutated]]),
        `the detector cannot see a declaration in ${rel}, so the tripwire can never fire`,
      ).toEqual([rel]);
    }
    for (const rel of CATALOGUES) {
      expect(ts(rel), `${rel} no longer declares associationRequired at all`).toMatch(
        /associationRequired:\s*(true|false)/,
      );
    }
  });

  it("TODAY: no profile declares it, so the deferral stands", () => {
    expect(
      flagged,
      "a profile now declares associationRequired: true — see the case below",
    ).toEqual([]);
  });

  it("THE PAIRING: a declared requirement must already be ENFORCED in the database", () => {
    if (flagged.length === 0) return;
    expect(
      published,
      `${flagged.join(", ")} declares associationRequired: true, but ` +
        "machine_profile_mode_contract has no association_required column, so " +
        "the requirement never reaches the database. Land the deferred " +
        "4309004312(a) SQL in THIS change: publish the column through " +
        "sync_machine_profile_contract (dropping its old arity explicitly, or " +
        "the previous overload keeps publishing without the flag) and refuse " +
        "an empty p_channels for a value reading when it is required.",
    ).toBe(true);
    expect(
      refused,
      `${flagged.join(", ")} declares associationRequired: true, but no ` +
        "writer refuses an unassociated group. Publishing the column is not " +
        "enough: record_setup_group_in_scope skips every channel check when " +
        "p_channels is empty.",
    ).toBe(true);
  });

  it("and the reverse: the database must not enforce a rule nothing declares", () => {
    if (!published) return;
    expect(
      flagged.length,
      "the contract publishes association_required but no profile declares it",
    ).toBeGreaterThan(0);
  });
});
