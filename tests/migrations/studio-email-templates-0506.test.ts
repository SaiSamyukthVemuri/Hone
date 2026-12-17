import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

// 0506: source contract. Behaviour is proved on a real database by tests/db/studio-email-templates.db.test.ts.
const up = readFileSync("supabase/migrations/0506_studio_email_templates.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0506_studio_email_templates.down.sql", "utf8");

const OWNER_COMMANDS = [
  "save_studio_email_branding(uuid, bigint, jsonb, text)",
  "save_email_template_draft(uuid, text, integer, integer, jsonb, jsonb)",
  "discard_email_template_draft(uuid, text, integer, bigint)",
  "publish_email_template_draft(uuid, text, integer, integer, bigint)",
  "restore_email_template_default(uuid, text, integer)",
  "revert_email_template(uuid, text, uuid, integer)",
];
const INTERNAL = ["email_template_guard(uuid, text)", "email_branding_apply_draft(uuid, bigint, boolean)", "email_template_supersede_published(uuid, text, integer)", "guard_email_templates_activation()"];

describe("0506 studio email templates", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0506")).toBe(true);
  });
  it("orders its apply before the application and wraps both directions in a transaction", () => {
    expect(up.split("\n").slice(0, 3).join("\n")).toContain("-- ORDER: apply this BEFORE the application change ships");
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });
  it("revokes every new function from every role, then grants owners the commands and the service role activation only", () => {
    for (const fn of [...OWNER_COMMANDS, ...INTERNAL, "set_studio_email_templates_activation(uuid, boolean)"]) {
      expect(up).toContain(`revoke execute on function public.${fn} from public, anon, authenticated, service_role;`);
    }
    for (const fn of OWNER_COMMANDS) expect(up).toContain(`grant execute on function public.${fn} to authenticated;`);
    expect(up).toContain("grant execute on function public.set_studio_email_templates_activation(uuid, boolean) to service_role;");
    expect([...up.matchAll(/^grant execute on function [^;]+ to ([a-z_]+);$/gm)].map((m) => m[1]).sort()).toEqual([
      ...OWNER_COMMANDS.map(() => "authenticated"),
      "service_role",
    ]);
  });
  it("activates no studio and backfills nothing: no row is written outside a function body", () => {
    const topLevel = up.replace(/\$\$[\s\S]*?\$\$/g, "");
    expect(topLevel).not.toMatch(/^\s*(update|insert into|delete from)\s/im);
  });
  it("creates no storage.objects policy for the public bucket", () => {
    expect(up).not.toMatch(/on storage\.objects/i);
  });
  it("rollback refuses while any studio is activated or holds saved work", () => {
    expect(down).toContain("email_templates_activated_at is not null");
    expect(down).toContain("exists (select 1 from public.studio_email_branding)");
    expect(down).toContain("exists (select 1 from public.studio_email_branding_versions)");
  });

  it("signals a stale tab with its own code, never 40001, which PostgREST before v16 retries until the request is cut off", () => {
    const up = readFileSync("supabase/migrations/0506_studio_email_templates.sql", "utf8");
    expect(up).not.toMatch(/errcode = '40001'/);
    expect([...up.matchAll(/errcode = 'HN409'/g)].length).toBeGreaterThanOrEqual(8);
  });
});
