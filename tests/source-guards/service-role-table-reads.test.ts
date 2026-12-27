import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs utility without type declarations
import { stripComments } from "../../scripts/schema-snapshot.mjs";

// The billing tables revoke every privilege from service_role and authenticated (0387) and are reached only through
// SECURITY DEFINER functions. A `.from("<table>")` on one always answers 42501 whichever client asks, and code that
// ignores the error reads that as "no row".

const ROOT = path.resolve(__dirname, "../..");
const MIGRATIONS = path.join(ROOT, "supabase/migrations");
const READ = /\.from\(\s*["'`](\w+)["'`]/g;

function closedTo(role: "service_role" | "authenticated", sql: string): Set<string> {
  const closed = new Set<string>();
  for (const [, verb, privileges, target, roles] of sql.matchAll(
    /\b(grant|revoke)\s+([\w\s,()]+?)\s+on\s+(?:table\s+)?(public\.\w+(?:\s*,\s*public\.\w+)*)\s+(?:to|from)\s+([\w\s,]+?);/gi,
  )) {
    if (!roles.toLowerCase().split(/[\s,]+/).includes(role)) continue;
    for (const [, table] of target.matchAll(/public\.(\w+)/g)) {
      if (verb.toLowerCase() === "grant") closed.delete(table);
      else if (/\ball\b/i.test(privileges)) closed.add(table);
    }
  }
  return closed;
}

const sql = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()
  .map((f) => stripComments(readFileSync(path.join(MIGRATIONS, f), "utf8"))).join("\n");
const closedToOwners = closedTo("authenticated", sql);
const closed = new Set([...closedTo("service_role", sql)].filter((table) => closedToOwners.has(table)));

function files(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir)).flatMap((name) => {
    const rel = path.join(dir, name);
    return statSync(path.join(ROOT, rel)).isDirectory() ? files(rel) : /\.(ts|tsx|mjs)$/.test(name) ? [rel] : [];
  });
}

const closedReads = (source: string) => [...source.matchAll(READ)].map((m) => m[1]).filter((table) => closed.has(table));

describe("no code queries a table that no API client holds a grant on", () => {
  it("derives the billing tables as closed, and the page-review table as open (0437 grants it back)", () => {
    for (const table of ["hone_signup_attempts", "hone_billing_events", "hone_renewal_invoices", "hone_subscription_notices"])
      expect(closed, table).toContain(table);
    expect(closed).not.toContain("studio_booking_page_reviews");
  });

  it("app, lib and the billing scripts never name a closed table in .from()", () => {
    const offenders = ["app", "lib", "scripts/billing"].flatMap(files)
      .flatMap((f) => closedReads(readFileSync(path.join(ROOT, f), "utf8")).map((table) => `${f}: ${table}`));
    expect(offenders).toEqual([]);
  });

  it("sees the read that used to be in the billing webhook", () => {
    expect(closedReads('await admin\n    .from("hone_signup_attempts")\n    .select("cancel_at")')).toEqual(["hone_signup_attempts"]);
  });
});
