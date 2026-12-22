import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 0522: source contract. Behaviour on a real database: tests/db/waitlist-client-email-switches-0522.db.test.ts.
const up = readFileSync("supabase/migrations/0522_waitlist_client_email_switches.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0522_waitlist_client_email_switches.down.sql", "utf8");
const COLUMNS = ["send_waitlist_invitation_reminder_email", "send_waitlist_withdrawn_email"];
const READS = [
  "read_waitlist_invitation_for_client_email(uuid, uuid)",
  "read_waitlist_entry_for_client_email(uuid, uuid)",
  "list_waitlist_invitations_to_remind(timestamptz, timestamptz, timestamptz, timestamptz, uuid, integer)",
];

describe("0522 waitlist client email switches", () => {
  it("orders its apply before the application and wraps both directions in a transaction", () => {
    expect(up.split("\n").slice(0, 3).join("\n")).toContain("-- ORDER: apply this BEFORE the application change ships");
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("adds both switches off for every studio and writes no data", () => {
    for (const c of COLUMNS) expect(up).toContain(`add column ${c} boolean not null default false`);
    const topLevel = up.replace(/\$\$[\s\S]*?\$\$/g, "");
    expect(topLevel).not.toMatch(/^\s*(update|insert into|delete from)\s/im);
  });

  it("adds no table or policy, and only the three service-role reads", () => {
    expect(up).not.toMatch(/create table|create policy|create or replace function/i);
    expect(up.match(/^create function /gm)).toHaveLength(READS.length);
    expect(up.match(/^grant /gm)).toHaveLength(READS.length);
    for (const fn of READS) {
      expect(up).toContain(`revoke all privileges on function public.${fn} from public, anon, authenticated, service_role;`);
      expect(up).toContain(`grant execute on function public.${fn} to service_role;`);
      expect(down).toContain(`drop function public.${fn};`);
    }
    expect(up.match(/language sql stable security definer set search_path = pg_catalog, pg_temp/g)).toHaveLength(READS.length);
  });

  it("no read returns a token, a name, a phone number or a decline answer", () => {
    const sql = up.split("\n").filter((l) => !l.startsWith("--")).join("\n");
    expect(sql).not.toMatch(/token_hash|full_name|legal_name|\bphone|why_not_work|better_times|proof_/);
  });

  it("refuses to apply without the 0514 claim store it reads", () => {
    expect(up).toContain("to_regclass('public.client_email_sends') is null");
  });

  it("rollback refuses while any studio has either switch on, then drops exactly the two columns", () => {
    expect(down).toContain("where send_waitlist_invitation_reminder_email or send_waitlist_withdrawn_email");
    for (const c of COLUMNS) expect(down).toContain(`drop column ${c}`);
    expect(down).not.toMatch(/drop table/);
  });
});
