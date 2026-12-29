import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { fileForVersion } from "./helpers/migration-state";

// 0597: source contract. Behaviour is proved on a real database by tests/db/platform-fee-0597.db.test.ts.
const U = stripComments(readFileSync(`supabase/migrations/${fileForVersion("0597")}`, "utf8"));
const D = stripComments(readFileSync("supabase/rollbacks/0597_platform_fee.down.sql", "utf8"));

describe("0597, the platform fee on card treatment payments", () => {
  it("each file runs in its own transaction with a lock timeout", () => {
    for (const sql of [U, D]) expect(sql.trim()).toMatch(/^begin;\s+set local lock_timeout = '5s';[\s\S]*commit;$/);
  });

  it("caps the rate at 50 basis points, starts off and switches nobody on", () => {
    expect(U.match(/check \(fee_bps between 1 and 50\)/g)).toHaveLength(2);
    expect(U).toMatch(/enabled boolean not null default false/);
    expect(U).not.toMatch(/(select|perform) public\.set_studio_platform_fee/);
  });

  it("allows a fee only on a treatment payment, in either currency, and asks that country and currency agree", () => {
    expect(U).toContain("currency in ('usd', 'cad') and charge_reason = 'session_payment'");
    expect(U.match(/\(j\.payment_country, j\.payment_currency\) in \(\('US', 'usd'\), \('CA', 'cad'\)\)/g)).toHaveLength(3);
  });

  it("names no Stripe platform, account owner or company: which one collects a fee is not decided here", () => {
    expect(U).not.toMatch(/stripe_platform|platform_country|\binc\b|corporation/i);
  });

  it("a draft wording is refused, and a studio that already took a card payment through Hone waits 30 days", () => {
    expect(U.match(/!?~\* '\^\\s\*draft'/g)).toHaveLength(2);
    expect(U).toContain("p_owner_told_on + 30 >= (now() at time zone 'utc')::date");
    expect(U).toContain("if new.enabled and public.platform_fee_notice_missing(new.studio_id, new.owner_told_on) then");
    expect(U).toContain("if p_enabled and public.platform_fee_notice_missing(p_studio_id, v_told) then");
  });

  it("another rate or wording drops the old notice day, the old acceptance and the start, and the first live claim checks the notice again", () => {
    expect(U).toContain("v_told := case when v_same then coalesce(p_owner_told_on, v_old.owner_told_on) else p_owner_told_on end;");
    expect(U).toContain("a.accepted_at >= p_since");
    expect(U).toMatch(/new\.fee_bps <> old\.fee_bps or new\.wording_version <> old\.wording_version\) then\s+new\.terms_set_at := clock_timestamp\(\);\s+new\.fee_started_at := null;/);
    expect(U).toMatch(/v_started is null and public\.platform_fee_notice_missing\(a\.studio_id, v_told\)/);
  });

  it("whether a studio ever took a real card payment has one definition, and the claim asks it for Canada", () => {
    expect(U.match(/stripe_livemode = true and a\.status = 'succeeded'/g)).toHaveLength(1);
    expect(U).toContain("(a.currency = 'usd' or not public.studio_took_card_payment(a.studio_id))");
    expect(U).toContain("grant execute on function public.studio_took_card_payment(uuid) to service_role;");
    expect(D).toContain("drop function if exists public.studio_took_card_payment(uuid);");
  });

  it("the claim with the fee runs the existing claim and changes none of it", () => {
    expect(U).toContain("select * into c from public.claim_session_payment_charge_attempt(p_attempt_id, p_practitioner_id, p_idempotency_key);");
    expect(U).not.toMatch(/create or replace function/);
    expect(U).toContain("grant execute on function public.claim_session_payment_with_platform_fee(uuid, uuid, text, boolean) to service_role;");
  });

  it("an exemption removes the setting and can be neither written nor skipped by anybody but the command", () => {
    expect(U).toMatch(/if p_exempt then\s+delete from public\.studio_platform_fee_settings where studio_id = p_studio_id/);
    expect(U).toContain("if (p_enabled or p_fee_bps is not null) and public.platform_fee_exemption(p_studio_id) is not null then");
    expect(U.match(/for no key update;/g)).toHaveLength(2);
    expect(U).toContain("for key share of s;");
  });

  it("no table gives any role a write", () => {
    expect(U).not.toMatch(/grant (insert|update|delete|all)/i);
    for (const table of ["settings", "audit", "acceptances", "exemptions"]) expect(U).toContain(`grant select on public.studio_platform_fee_${table} to service_role;`);
  });

  it("the way back refuses once anybody accepted, was switched on or paid a fee", () => {
    for (const source of ["studio_platform_fee_settings where enabled", "studio_platform_fee_audit", "studio_platform_fee_acceptances", "studio_platform_fee_exemptions", "platform_fee_cents is not null"]) expect(D).toContain(source);
    expect(D).toContain("errcode = '55000'");
  });
});
