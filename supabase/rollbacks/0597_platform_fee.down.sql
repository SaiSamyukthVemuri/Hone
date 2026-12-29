-- DOWN for 0597. EMERGENCY ONLY, and the application must be rolled back FIRST (no fee is read or sent).
-- Refuses, changing nothing, once ANY platform fee state exists: an acceptance, an exemption, a setting change, a returned fee, or an attempt that carries a fee.
begin;

set local lock_timeout = '5s';

do $guard$
begin
  if exists (select 1 from public.studio_platform_fee_settings where enabled)
     or exists (select 1 from public.studio_platform_fee_audit)
     or exists (select 1 from public.studio_platform_fee_acceptances)
     or exists (select 1 from public.studio_platform_fee_exemptions)
     or exists (select 1 from public.payment_charge_attempts where platform_fee_bps is not null or platform_fee_cents is not null or platform_fee_refunded_cents is not null) then
    raise exception '0597 down refuses: platform fee settings, audit history, owner acceptances, exemptions or fee-bearing attempts still exist' using errcode = '55000';
  end if;
end
$guard$;

drop function if exists public.record_platform_fee_state(uuid, text, integer, jsonb);
drop function if exists public.platform_fee_taken_back_open(boolean, uuid, integer);
drop function if exists public.platform_fee_totals(uuid);
drop function if exists public.platform_fee_accounts(boolean);
drop function if exists public.platform_fee_hone_refund_ids(uuid);
drop function if exists public.claim_session_payment_with_platform_fee(uuid, uuid, text, boolean);
drop trigger if exists payment_charge_attempts_platform_fee_immutable on public.payment_charge_attempts;
drop function if exists public.payment_charge_attempts_platform_fee_immutable();
alter table public.payment_charge_attempts drop constraint if exists payment_charge_attempts_platform_fee_check;
alter table public.payment_charge_attempts
  drop column if exists platform_fee_exemption_id,
  drop column if exists platform_fee_disputes_asked_at,
  drop column if exists platform_fee_tried_at,
  drop column if exists platform_fee_checked_at,
  drop column if exists stripe_application_fee_id,
  drop column if exists platform_fee_returns,
  drop column if exists platform_fee_refunded_cents,
  drop column if exists platform_fee_cents,
  drop column if exists platform_fee_bps;

drop function if exists public.accept_studio_platform_fee(uuid, uuid, integer, text);
drop function if exists public.set_studio_platform_fee_exemption(uuid, boolean, text, text);
drop function if exists public.set_studio_platform_fee(uuid, boolean, integer, text, text, text, text, date);
drop trigger if exists studio_payment_jurisdictions_platform_fee_guard on public.studio_payment_jurisdictions;
drop function if exists public.studio_payment_jurisdictions_platform_fee_guard();
drop trigger if exists studio_platform_fee_settings_guard on public.studio_platform_fee_settings;
drop function if exists public.studio_platform_fee_settings_guard();
drop function if exists public.platform_fee_accepted(uuid, integer, text, timestamptz);
drop function if exists public.platform_fee_notice_missing(uuid, date);
drop function if exists public.studio_took_card_payment(uuid);
drop function if exists public.platform_fee_exemption(uuid);
drop table if exists public.studio_platform_fee_exemptions;
drop table if exists public.studio_platform_fee_audit;
drop table if exists public.studio_platform_fee_settings;
drop table if exists public.studio_platform_fee_acceptances;

commit;
