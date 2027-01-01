import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0748_payment_receipts.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0748_payment_receipts.down.sql", "utf8");

describe("0748 payment receipts", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0748")).toBe(true);
  });

  it("applies before the app and wraps both directions in a transaction with a lock timeout", () => {
    expect(up.startsWith("-- ORDER: apply this BEFORE the application change ships\n")).toBe(true);
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("names every role it revokes from, and grants each command to one role and the table to none", () => {
    const functions = [...up.matchAll(/^create function public\.(\w+)\(/gm)].map((match) => match[1]!);
    const revoked = [...up.matchAll(/^revoke all on function public\.(\w+)\([^)]*\) from (.+);$/gm)].map((match) => [match[1], match[2]]);
    const granted = [...up.matchAll(/^grant (.+);$/gm)].map((match) => match[1]!.replace(/\([^)]*\)/, ""));
    expect(revoked.map(([name]) => name).sort()).toEqual([...functions].sort());
    expect(granted).toEqual([
      "execute on function public.issue_payment_receipts to authenticated",
      "execute on function public.issue_client_payment_receipts to service_role",
      "execute on function public.list_client_payment_receipts to service_role",
    ]);
    const caller: Record<string, string> = { issue_payment_receipts: "authenticated", issue_client_payment_receipts: "service_role", list_client_payment_receipts: "service_role" };
    for (const [name, roles] of revoked) {
      expect(roles!.split(", "), name).toEqual(["public", "anon", "authenticated", "service_role"].filter((role) => role !== caller[name!]));
    }
    expect(up).toContain("revoke all on public.payment_receipts from public, anon, authenticated, service_role;");
  });

  it("adds no money, currency or Stripe account column, so the studio country commands need no change", () => {
    const table = up.slice(up.indexOf("create table public.payment_receipts"), up.indexOf(");", up.indexOf("create table public.payment_receipts")));
    expect(table).not.toMatch(/_cents\b|\bcurrency\b|stripe_account_id/);
  });

  it("the rollback refuses once a receipt exists, and otherwise drops every object", () => {
    expect(down.indexOf("raise exception")).toBeGreaterThan(-1);
    expect(down.indexOf("raise exception")).toBeLessThan(down.indexOf("drop "));
    for (const [, name] of up.matchAll(/^create (?:function|table) public\.(\w+)/gm)) expect(down).toMatch(new RegExp(`^drop (function|table) public\\.${name}\\b`, "m"));
  });
});
