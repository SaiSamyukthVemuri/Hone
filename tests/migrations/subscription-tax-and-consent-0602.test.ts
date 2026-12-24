import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, isRepoMax, migrationFiles } from "./helpers/migration-state";

// 0602: source contract. Behaviour is proved in tests/db/checkout-consents-0602.db.test.ts and subscription-tax-notices-0602.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP = read(`supabase/migrations/${fileForVersion("0602")}`);
const DOWN = read("supabase/rollbacks/0602_subscription_tax_and_consent.down.sql");
const n = (sql: string) => normalizeSql(sql);
const RECORD = "public.record_hone_checkout_consents(uuid,uuid,uuid,text,integer,text,text,text)";
const CONFIRM = "public.record_hone_plan_change_consent(uuid,uuid,text,integer,text,text,text)";
const CLAIM = /create (?:or replace )?function public\.claim_hone_subscription_change\(p_id uuid\)[\s\S]*?\$\$([\s\S]*?)\$\$;/i;
const OWE = "public.owe_hone_tax_notice(uuid,text,text,timestamptz)";
const SENT = "public.hone_tax_start_was_sent(uuid,timestamptz)";
const NAMES = "public.hone_studios_of_purchases(uuid[])";
const viewOf = (sql: string, name = "public.hone_due_subscription_notices") =>
  sql.split(new RegExp(`create (?:or replace |temporary )?view ${name.replace(".", "\\.")} with \\(security_invoker=true\\) as`, "i"))[1]?.split(/\n\)\);/)[0];
const claimBody = (path: string) => CLAIM.exec(readFileSync(path, "utf8"))?.[1];

describe("0602 subscription tax and consent", () => {
  it("is the newest migration", () => expect(isRepoMax("0602")).toBe(true));

  it("both files run in their own transaction with a lock timeout", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(n("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith(n("commit;"))).toBe(true);
    }
  });

  it("nobody writes a consent except the command, and only the server calls it", () => {
    expect(UP).toContain(n("alter table public.hone_checkout_consents enable row level security;"));
    expect(UP).toContain(n("revoke all on public.hone_checkout_consents from public, anon, authenticated, service_role; grant select on public.hone_checkout_consents to service_role;"));
    for (const command of [RECORD, CONFIRM, OWE, SENT, NAMES]) {
      expect(UP).toContain(n(`revoke all on function ${command} from public, anon, authenticated, service_role;`));
      expect(UP).toContain(n(`grant execute on function ${command} to service_role;`));
    }
    expect(UP).toContain(n("revoke all on function public.hone_consents_keep_payment_ids() from public, anon, authenticated, service_role;"));
    expect(UP).not.toMatch(/delete from public\.hone_checkout_consents/);
  });

  it("a saved consent only ever gains the ids of its payment, once", () => {
    expect(UP.match(/update public\.hone_checkout_consents/g)).toHaveLength(1);
    expect(UP).toContain(n(`update public.hone_checkout_consents c
      set checkout_id = coalesce(c.checkout_id, case when old.restart_id is null then new.session_id end),
          subscription_id = coalesce(c.subscription_id, new.subscription_id)
      where c.attempt_id = new.id and c.request_id is not distinct from old.restart_id;`));
  });

  it("a consent is never deleted with the purchase or the account: only the link becomes empty", () => {
    expect(UP).toContain(n("attempt_id uuid references public.hone_signup_attempts (id) on delete set null,"));
    expect(UP).toContain(n("user_id uuid references auth.users (id) on delete set null,"));
    expect(UP).not.toMatch(/\bcascade\b/i);
    expect(UP).toMatch(/create unique index hone_checkout_consents_once [^;]+ ?nulls not distinct where attempt_id is not null;/i);
  });

  it("the claim of a plan change starts from the newest body before 0602, and the way back restores exactly that one", () => {
    const earlier = migrationFiles().filter((name) => name < "0602").map((name) => [name, claimBody("supabase/migrations/" + name)] as const).filter(([, body]) => body);
    const [name, newest] = earlier.at(-1)!;
    expect(name).toBe("0389_subscription_self_service.sql");
    expect(claimBody("supabase/rollbacks/0602_subscription_tax_and_consent.down.sql")).toBe(newest);
    expect(UP).toContain(createHash("md5").update(newest!.replace(/\s+/g, "")).digest("hex"));
    const lines = (body: string) => body.split("\n").map((line) => line.trim()).filter(Boolean);
    const changed = lines(claimBody(`supabase/migrations/${fileForVersion("0602")}`)!);
    expect(lines(newest!).filter((line) => !changed.includes(line))).toEqual([
      "select * into a from public.hone_signup_attempts where change_target is not null",
      "and (p_id is null or change_id=p_id) and retry_change_at<=now()",
      "order by retry_change_at limit 1 for update skip locked;",
    ]);
  });

  it("the way back is refused while a consent or a tax email is saved", () => {
    expect(DOWN).toContain(n("if exists (select 1 from public.hone_checkout_consents) then raise exception"));
    expect(DOWN).toContain(n("if exists (select 1 from public.hone_subscription_notices where kind in ('tax_start','tax_address')) then raise exception"));
  });

  it("the list of owed emails starts from the newest one before 0602, gains only the two tax emails, and goes back exactly", () => {
    const raw = (path: string) => readFileSync(path, "utf8");
    const earlier = migrationFiles().filter((name) => name < "0602").map((name) => [name, viewOf(raw("supabase/migrations/" + name))] as const).filter(([, view]) => view);
    const [name, newest] = earlier.at(-1)!;
    expect(name.slice(0, 4)).toBe("0526");
    const up = raw(`supabase/migrations/${fileForVersion("0602")}`);
    expect(viewOf(up, "expected_0602_predecessor")).toBe(newest);
    expect(viewOf(raw("supabase/rollbacks/0602_subscription_tax_and_consent.down.sql"))).toBe(newest);
    const [before, after] = [newest!, viewOf(up)!].map((view) => view.split("\n"));
    expect(before.filter((line) => !after.includes(line))).toEqual([]);
    expect(after.filter((line) => !before.includes(line)).map((line) => line.trim())).toEqual([
      "when n.kind in ('tax_start','tax_address') then n.renews_at",
      "n.kind in ('tax_start','tax_address') and n.former_subscription is null and a.canceled_at is null and a.cancel_at is null",
      "and now() < n.renews_at",
    ]);
  });
});
