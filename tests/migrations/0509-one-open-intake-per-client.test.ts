import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs utility without type declarations
import { orderClass } from "../../scripts/deploy-before-apply.mjs";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0509_one_open_intake_per_client.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0509_one_open_intake_per_client.down.sql", "utf8");

describe("0509 one open intake per client (HON-283)", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0509")).toBe(true);
  });
  it("is deploy-first and wraps both directions in a transaction with a lock timeout", () => {
    expect(orderClass(up)).toBe("deploy_first");
    for (const sql of [up, down]) expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
    for (const sql of [up, down]) expect(sql.trim().endsWith("commit;")).toBe(true);
  });
  it("refuses to apply over existing duplicates and changes no row", () => {
    expect(up).toMatch(/having count\(\*\) > 1[\s\S]*raise exception/);
    expect(up).not.toMatch(/^\s*(update|delete|insert)\b/im);
  });
  it("indexes only open, non-deleted intakes, so history is untouched", () => {
    expect(up).toMatch(/create unique index client_intake_forms_one_open_per_client\s+on public\.client_intake_forms \(studio_id, client_id\)\s+where status = 'in_progress' and deleted_at is null;/);
    expect(down).toMatch(/drop index if exists public\.client_intake_forms_one_open_per_client;/);
  });
});
