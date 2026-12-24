import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, isRepoMax } from "./helpers/migration-state";

// 0607: source contract. Behaviour is proved in tests/db/terms-notice-0607.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP = read(`supabase/migrations/${fileForVersion("0607")}`);
const DOWN = read("supabase/rollbacks/0607_terms_notice.down.sql");
const BEFORE = read(`supabase/migrations/${fileForVersion("0599")}`);
const n = (sql: string) => normalizeSql(sql);
const claimIn = (sql: string) => {
  const from = sql.indexOf("function public.claim_studio_message(");
  return sql.slice(from, sql.indexOf("end $$;", from));
};

describe("0607 the email about new Terms", () => {
  it("is the newest migration", () => expect(isRepoMax("0607")).toBe(true));

  it("both files run in their own transaction with a lock timeout", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(n("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith(n("commit;"))).toBe(true);
    }
  });

  it("the worker's claim differs from 0599 in one condition, and the way back restores it", () => {
    const only = n("p_message is null and kind <> 'terms_notice' and next_attempt_at <= now()");
    expect(claimIn(UP)).toContain(only);
    expect(claimIn(UP).replace(only, n("p_message is null and next_attempt_at <= now()"))).toBe(claimIn(BEFORE));
    expect(claimIn(DOWN)).toBe(claimIn(BEFORE));
  });

  it("the once-only rule stands in the file: one row for each version and mailbox, one for each version and person", () => {
    const table = "on public.hone_studio_messages (terms_version, ";
    expect(UP).toContain(n("create unique index hone_studio_messages_terms_once " + table + "public.terms_notice_mailbox(recipient)) where kind = 'terms_notice' and error_code is distinct from 'replaced';"));
    expect(UP).toContain(n("create unique index hone_studio_messages_terms_person " + table + "terms_user_id) where kind = 'terms_notice' and error_code is distinct from 'replaced';"));
    expect(UP.match(/error_code = 'replaced'/g)).toHaveLength(1);
    expect(UP).toContain(n("error_code = 'replaced' where m.kind = 'terms_notice' and m.terms_version = p_version and m.state = 'pending' and m.payload <> item.payload"));
    expect(UP).toContain(n("(kind = 'terms_notice') = (terms_user_id is not null)"));
    expect(UP).toContain(n("item.payload, p_actor, p_actor_email) on conflict do nothing;"));
    expect(UP).not.toMatch(/drop index|on conflict[^;]*do update set (?!left_out)/);
  });

  it("the choice to leave somebody out is a table that only the server reads and no version ends", () => {
    expect(UP).toContain(n("create table public.hone_terms_notice_choices ( user_id uuid primary key"));
    expect(UP).toContain(n("alter table public.hone_terms_notice_choices enable row level security;"));
    expect(UP).toContain(n("revoke all on public.hone_terms_notice_choices from public, anon, authenticated, service_role;"));
  });

  it("only the server may call its commands, and the file makes no row outside them", () => {
    for (const command of ["claim_studio_message(uuid)", "terms_notice_studios()", "choose_terms_notice(uuid[], boolean, uuid, text)", "queue_terms_notices(text, jsonb, uuid, text)", "record_terms_notice_delivery(uuid, text, text, text)"]) {
      expect(UP).toContain(n(`revoke all on function public.${command} from public, anon, authenticated, service_role;`));
      expect(UP).toContain(n(`grant execute on function public.${command} to service_role;`));
    }
    for (const helper of ["terms_notice_mailbox(text)", "terms_notice_accepted_on(uuid)"]) {
      expect(UP).toContain(n(`revoke all on function public.${helper} from public, anon, authenticated, service_role;`));
      expect(UP).not.toContain(n(`grant execute on function public.${helper}`));
    }
    expect(UP.match(/insert into public\.\w+/g)).toEqual(["insert into public.hone_terms_notice_choices", "insert into public.hone_studio_messages"]);
    expect(UP).not.toMatch(/\b(delete from|create trigger|create policy|cron)\b/);
  });
});
