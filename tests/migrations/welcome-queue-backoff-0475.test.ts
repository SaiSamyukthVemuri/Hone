import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

// 0475 (HON-260): SOURCE contract. Behaviour is proved on a real database by tests/db/welcome-queue-backoff-0475.db.test.ts.

const PREV = readFileSync("supabase/migrations/0430_paid_signup_another_studio_and_period_end_cancel.sql", "utf8");
const UP = readFileSync("supabase/migrations/0475_welcome_email_queue_backoff.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0475_welcome_email_queue_backoff.down.sql", "utf8");
const claimBody = (sql: string) => {
  const at = sql.indexOf("function public.claim_studio_welcome_email(p_studio uuid default null)");
  return sql.slice(at).split("as $$")[1].split("end $$;")[0] + "end ";
};
const md5 = (s: string) => createHash("md5").update(s).digest("hex");

describe("0475 is shaped like a sealed migration", () => {
  it("opens its own transaction and arms lock_timeout inside it", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout = '5s'"));
    }
  });
  // The current maximum's own test may pin this; it is the one place, and it moves on with the next migration (CLAUDE.md section 2).
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0475")).toBe(true);
  });
});

describe("0475 replaces exactly the 0430 claim, and its down restores it", () => {
  it("guards on the 0430 claim body's md5 before the replace", () => {
    expect(UP.indexOf(`md5(p.prosrc) = '${md5(claimBody(PREV))}'`)).toBeGreaterThan(-1);
    expect(UP.indexOf(md5(claimBody(PREV)))).toBeLessThan(UP.indexOf("create or replace function public.claim_studio_welcome_email("));
  });
  it("the down's claim body is the 0430 body", () => {
    expect(claimBody(DOWN)).toBe(claimBody(PREV));
  });
  it("revokes the claim and the count from public, anon and authenticated, and grants only the service role", () => {
    for (const fn of ["public.claim_studio_welcome_email(uuid)", "public.hone_stuck_email_counts()"]) {
      expect(UP).toContain(`revoke all on function ${fn} from public, anon, authenticated;`);
      expect(UP).toContain(`grant execute on function ${fn} to service_role;`);
    }
  });
});
