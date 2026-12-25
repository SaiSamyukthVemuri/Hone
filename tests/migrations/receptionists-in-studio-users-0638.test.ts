import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync("supabase/" + file, "utf8");
const up = read("migrations/0638_receptionists_in_studio_users.sql");
const down = read("rollbacks/0638_receptionists_in_studio_users.down.sql");
const before = read("migrations/0630_admin_money_and_periods.sql");
const body = (sql: string) => /function public\.hone_business_people\(\)\nreturns table[\s\S]*?as \$\$([\s\S]*?)\$\$;/.exec(sql)![1]!;

describe("0638", () => {
  it("runs in its own transaction with a lock limit", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';$/m);
      expect(sql.trimEnd()).toMatch(/commit;$/);
    }
  });
  it("keeps every line of 0630 and only adds the receptionists; the way back is 0630", () => {
    expect(body(up).split("  union all\n")[0]).toBe(body(before).replace("where p.active;", "where p.active"));
    expect(body(down)).toBe(body(before));
    expect(up).toContain("'" + createHash("md5").update(body(before)).digest("hex") + "'");
  });
  it("only the server may call it", () => {
    for (const sql of [up, down]) expect(sql).toContain("revoke all on function public.hone_business_people() from public, anon, authenticated, service_role;\ngrant execute on function public.hone_business_people() to service_role;");
  });
});
