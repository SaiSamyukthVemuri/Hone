import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

// 0522: source contract. Behaviour on a real database: tests/db/waitlist-client-email-switches-0522.db.test.ts.
const up = readFileSync("supabase/migrations/0522_waitlist_client_email_switches.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0522_waitlist_client_email_switches.down.sql", "utf8");
const COLUMNS = ["send_waitlist_invitation_reminder_email", "send_waitlist_withdrawn_email"];

describe("0522 waitlist client email switches", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0522")).toBe(true);
  });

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

  it("adds no function, table, policy or grant", () => {
    expect(up).not.toMatch(/create (or replace )?function|create table|create policy|^\s*grant /im);
  });

  it("rollback refuses while any studio has either switch on, then drops exactly the two columns", () => {
    expect(down).toContain("where send_waitlist_invitation_reminder_email or send_waitlist_withdrawn_email");
    for (const c of COLUMNS) expect(down).toContain(`drop column ${c}`);
    expect(down).not.toMatch(/drop table|drop function/);
  });
});
