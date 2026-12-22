import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "supabase/migrations/0556_auth_block_password_tokens_hook.sql"), "utf8");
const measured = JSON.parse(readFileSync(join(process.cwd(), "tests/db/fixtures/hook-measured-methods.json"), "utf8")) as {
  legitimate_flows_received: Record<string, string>;
  refused_by_design_received: Record<string, string>;
};

function allowList(): string[] {
  const m = sql.match(/if method in \(([^)]*)\) then/);
  expect(m, "0556 must have exactly one `if method in (...) then` allow-list").not.toBeNull();
  return [...m![1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort();
}
const linkMethods = () => [...new Set(Object.values(measured.legitimate_flows_received).filter((m) => m !== "token_refresh"))].sort();

describe("0556 hook allow-list parity with the methods measured on real GoTrue", () => {
  it("equals the measured legitimate link methods plus oauth, exactly", () => {
    expect(allowList()).toEqual([...linkMethods(), "oauth"].sort());
  });
  it("does not admit password or invite", () => {
    for (const m of ["password", "invite"]) expect(allowList()).not.toContain(m);
  });
  it("admits email/signup, the first link sign-in of a new address with Confirm email on (W1)", () => {
    expect(allowList()).toContain("email/signup");
  });
  it("every method measured on a legitimate flow is accepted by the allow-list or the refresh rule", () => {
    const list = allowList();
    for (const [flow, method] of Object.entries(measured.legitimate_flows_received)) {
      const ok = method === "token_refresh" ? /method\s*=\s*'token_refresh'/.test(sql) : list.includes(method);
      expect(ok, `${flow}: the hook received '${method}' and the migration must accept it`).toBe(true);
    }
  });
  it("every method measured as refused by design is not on the allow-list", () => {
    for (const [flow, method] of Object.entries(measured.refused_by_design_received)) {
      expect(allowList(), flow).not.toContain(method);
    }
  });
});
