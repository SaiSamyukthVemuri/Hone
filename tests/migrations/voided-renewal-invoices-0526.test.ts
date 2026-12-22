import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, migrationState } from "./helpers/migration-state";

// 0526 (PD-P10-02): source contract. Behaviour is proved in tests/db/pd-p10-02-voided-renewal-0526.db.test.ts.
const UP = normalizeSql(stripComments(readFileSync(`supabase/migrations/${fileForVersion("0526")}`, "utf8")));
const DOWN = normalizeSql(stripComments(readFileSync("supabase/rollbacks/0526_voided_renewal_invoices.down.sql", "utf8")));
const n = (sql: string) => normalizeSql(sql);
const RECORD = "public.record_hone_renewal_invoice_voided(uuid,text,text,text)";
const WRITTEN_OFF = "public.record_hone_renewal_invoice_written_off(uuid,text)";
const READ = "public.read_hone_renewal_invoices_to_reconcile(uuid)";

describe("0526 voided renewal invoices", () => {
  it("retains 0526 below the 0556 ownership hook", () => {
    const state = migrationState();
    expect(state.versions).toContain("0526");
    expect(state.repo_migration_max_number).toBeGreaterThan(526);
  });

  it("runs in its own transaction with a lock timeout", () => {
    expect(UP.trimStart().startsWith(n("begin; set local lock_timeout = '5s';"))).toBe(true);
    expect(UP.trimEnd().endsWith(n("commit;"))).toBe(true);
    expect(DOWN.trimStart().startsWith(n("begin; set local lock_timeout = '5s';"))).toBe(true);
  });

  it("requires the exact 0505 view and refuses an absent or different cancellation contract", () => {
    const predecessor = normalizeSql(stripComments(readFileSync(`supabase/migrations/${fileForVersion("0505")}`, "utf8")));
    const view = /create or replace view public\.hone_due_subscription_notices[^;]*;/;
    const expected = predecessor.match(view)?.[0];
    expect(expected).toBeDefined();
    if (!expected) throw new Error("Missing 0505 view");
    expect(UP).toContain(expected.replace("create or replace view public.hone_due_subscription_notices", "create temporary view expected_0526_predecessor"));
    expect(UP).toContain(n("pg_catalog.pg_get_viewdef('public.hone_due_subscription_notices'::regclass) is distinct from pg_catalog.pg_get_viewdef('pg_temp.expected_0526_predecessor'::regclass)"));
    expect(UP).toContain(n("raise exception '0526 requires the exact 0505 cancellation notice view'"));
    expect(UP).toContain(n("and 'security_invoker=true'=any(reloptions)"));
    expect(UP).toContain(n("drop view pg_temp.expected_0526_predecessor;"));
    expect(DOWN.match(view)?.[0]).toBe(expected);
  });

  it("keeps the cancellation deadline and eligibility while applying void rules to warnings", () => {
    const active = UP.match(/create or replace view public\.hone_due_subscription_notices[^;]*;/)?.[0];
    expect(active).toContain(n("when n.kind='payment_canceled' then a.canceled_at"));
    expect(active).toContain(n("n.kind='payment_canceled' and n.former_subscription is null and a.canceled_at is not null and n.invoice_id=a.subscription_id"));
    expect(active).toContain(n("and i.voided_at is null"));
    expect(active).toContain(n("and older.voided_at is null"));
    expect(active).toContain(n("coalesce(prior_invoice.settled_at, prior_invoice.voided_at)"));
  });

  it("every owed-invoice reader excludes a voided invoice", () => {
    expect(UP.match(/i\.voided_at is null/g)).toHaveLength(5);
    expect(UP).toContain(n("and older.voided_at is null"));
    expect(UP).toContain(n("and not paid and failed_at is not null and voided_at is null)"));
  });

  it("records a void only for an unpaid failed invoice of the attempt, naming a paid renewal of the same subscription", () => {
    expect(UP).toContain(n("if target.attempt_id<>p_attempt or target.former_subscription is not null then return 'refused'; end if;"));
    expect(UP).toContain(n("if target.paid or target.failed_at is null then return 'refused'; end if;"));
    expect(UP).toContain(n("where paid_renewal.invoice_id=p_paid_invoice and paid_renewal.attempt_id=p_attempt and paid_renewal.former_subscription is null and paid_renewal.paid"));
    expect(UP).toContain(n("voided_by_paid_invoice=p_paid_invoice"));
    expect(UP).not.toMatch(/settled_at > target\.failed_at|p_event_at/);
  });

  it("keeps the void evidence whole, and a voided invoice is never also paid", () => {
    expect(UP).toContain(n("check ((voided_at is null) = (voided_event_id is null) and (voided_at is null) = (voided_by_paid_invoice is null) and not (paid and voided_at is not null))"));
  });

  it("records a written-off invoice as a fact for the owner's wording, never as settled", () => {
    expect(UP).toContain(n("add column written_off_at timestamptz"));
    expect(UP).toContain(n("'written_off', overdue.written_off_at is not null"));
    expect(UP).not.toMatch(/written_off_at is null/);
  });

  it("revokes from every role, then grants the service role only", () => {
    for (const sig of [RECORD, WRITTEN_OFF, READ]) {
      expect(UP).toContain(n(`revoke all on function ${sig} from public, anon, authenticated, service_role;`));
      expect(UP).toContain(n(`grant execute on function ${sig} to service_role;`));
    }
    expect(UP.match(/grant execute/g)).toHaveLength(3);
  });

  it("rolls back only while nothing is recorded as voided, and restores the readers", () => {
    expect(DOWN).toContain(n("if exists (select 1 from public.hone_renewal_invoices where voided_at is not null) then"));
    expect(DOWN).toContain(n(`drop function if exists ${RECORD};`));
    expect(DOWN).toContain(n(`drop function if exists ${READ};`));
    expect(DOWN).toContain(n(`drop function if exists ${WRITTEN_OFF};`));
    expect(DOWN).toContain(n("if exists (select 1 from public.hone_renewal_invoices where written_off_at is not null) then"));
    expect(DOWN).toContain(n("drop column voided_at;"));
    expect(DOWN).not.toMatch(/i\.voided_at is null/);
  });
});
