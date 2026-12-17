import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

// 0514: source contract. Behaviour is proved on a real database by tests/db/client-email-sends-0514.db.test.ts.
const up = readFileSync("supabase/migrations/0514_client_email_sends.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0514_client_email_sends.down.sql", "utf8");

const SERVICE_FUNCTIONS = [
  "claim_client_email_send(uuid, text, text, text, integer)",
  "record_client_email_result(uuid, text, text, boolean)",
];

describe("0514 client email sends", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0514")).toBe(true);
  });

  it("orders its apply before the application and wraps both directions in a transaction", () => {
    expect(up.split("\n").slice(0, 3).join("\n")).toContain("-- ORDER: apply this BEFORE the application change ships");
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("adds the switch off for every studio", () => {
    expect(up).toContain("alter table public.studios add column send_card_declined_email boolean not null default false;");
    const topLevel = up.replace(/\$\$[\s\S]*?\$\$/g, "");
    expect(topLevel).not.toMatch(/^\s*(update|insert into|delete from)\s/im);
  });

  it("refuses an owner's own session changing the switch", () => {
    expect(up).toContain("current_user in ('anon', 'authenticated')");
    expect(up).toMatch(/before update of send_card_declined_email on public\.studios/);
  });

  it("revokes every new function from every role and grants only the service role the two commands", () => {
    for (const fn of SERVICE_FUNCTIONS) {
      expect(up).toContain(`revoke execute on function public.${fn} from public, anon, authenticated, service_role;`);
      expect(up).toContain(`grant execute on function public.${fn} to service_role;`);
    }
    expect(up).toContain("revoke execute on function public.guard_send_card_declined_email() from public, anon, authenticated, service_role;");
    expect([...up.matchAll(/^grant execute on function [^;]+ to ([a-z_]+);$/gm)].map((m) => m[1])).toEqual(["service_role", "service_role"]);
  });

  it("gives no client role any access to the claim table", () => {
    expect(up).toContain("alter table public.client_email_sends enable row level security;");
    expect(up).toContain("revoke all on public.client_email_sends from public, anon, authenticated, service_role;");
    expect(up).not.toMatch(/create policy[\s\S]*client_email_sends/);
    expect(up).not.toMatch(/grant [a-z, ]+ on public\.client_email_sends to [a-z_, ]*(anon|authenticated)/);
  });

  it("stores no recipient, subject, body or amount", () => {
    const table = up.slice(up.indexOf("create table public.client_email_sends"), up.indexOf("create index client_email_sends_suppress_idx"));
    expect(table).not.toMatch(/\b(email|recipient|subject|body|html|amount|name)\b\s+(text|integer|jsonb)/);
  });

  it("rollback refuses while any studio has the switch on", () => {
    expect(down).toContain("where send_card_declined_email");
    expect(down).toContain("alter table public.studios drop column send_card_declined_email;");
  });
});
