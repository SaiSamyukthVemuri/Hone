-- 0427 DOWN: remove the studio SMS pause and restore 0423's resolve_approved_studio_sms_sender byte for byte. IDEMPOTENT.
-- 0427 does not change sms_send_permission_facts (0426's stays), so there is nothing to restore there.
--
-- REFUSES while any studio is paused: dropping the pause would silently resume that studio's texts. Resume it first
-- (set_studio_sms_pause(..., false, ...)), with a reason, so the history records who lifted it.
--
-- AFTER THIS ROLLBACK the platform-number list (and its refusal) is gone, so a studio could claim Hone's shared number, and a STOP or
-- START to that number would then act on the studio's sender too. Roll back only with that understood. The attribution is UNDONE:
-- every backfilled pre-stack STOP that attribute_legacy_sms_stops gave the named number gets its NULL sender back (it blocks every
-- number again, as before 0427), with the ledger guard disabled for that one update only; no other row changes.
begin;
set local lock_timeout = '5s';

do $down$
begin
  if to_regclass('public.studio_sms_pause_events') is not null and exists (
    select 1 from public.studios s where public.studio_sms_paused(s.id)
  ) then
    raise exception '0427 down refused: a studio is paused; resume it first so the history records who lifted it' using errcode = '55000';
  end if;
end;
$down$;

drop trigger if exists studio_sms_senders_refuse_platform_number on public.studio_sms_senders;
drop function if exists public.studio_sms_senders_refuse_platform_number();
drop function if exists public.register_sms_platform_number(text, text, text);

drop function if exists public.set_studio_sms_pause(uuid, boolean, text, text);
drop function if exists public.studio_sms_pause_state(uuid);

-- 0423's resolver, restored before the helper it no longer calls is dropped.
create or replace function public.resolve_approved_studio_sms_sender(
  p_studio_id uuid
)
returns table (messaging_service_sid text, phone_number text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select s.messaging_service_sid, s.phone_number
    from public.studio_sms_senders s
    join public.studio_sms_sender_campaign_bindings b
      on b.sender_id = s.id
     and b.studio_id = s.studio_id
   where s.studio_id = p_studio_id
     and s.status = 'active'
     and s.phone_number is not null
     and s.messaging_service_sid is not null
     and b.campaign_status = 'verified'
     and b.phone_number = s.phone_number
     and b.messaging_service_sid = s.messaging_service_sid;
$$;

comment on function public.resolve_approved_studio_sms_sender(uuid) is
  'HON-93. The APPROVED sender a studio''s outbound SMS must leave from: its messaging_service_sid AND its number. Approved = status active AND the sender''s 0229 campaign binding is verified for the same number and Messaging Service. Zero rows means no approved sender, so the studio sends no SMS (no Hone-wide fallback). Returns a set so a broken one-live-sender invariant surfaces as ambiguity. service_role only.';

-- Supabase's ALTER DEFAULT PRIVILEGES grants EXECUTE to anon, authenticated AND
-- service_role at function-create time; every one is revoked by name first.
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from public;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from anon;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from authenticated;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from service_role;
grant execute on function public.resolve_approved_studio_sms_sender(uuid) to service_role;

drop function if exists public.studio_sms_paused(uuid);
drop table if exists public.studio_sms_pause_events;
drop function if exists public.studio_sms_pause_events_guard();

-- The platform-number list. Nothing else uses it.
drop trigger if exists studio_sms_senders_carry_shared_stops on public.studio_sms_senders;
drop trigger if exists studio_sms_sender_campaign_bindings_carry_shared_stops on public.studio_sms_sender_campaign_bindings;
drop function if exists public.sms_carry_shared_stops_on_approval();
drop function if exists public.sms_carry_shared_stops_to_approved_senders();
drop function if exists public.sms_carry_shared_stops(uuid);
-- The carry marker goes before sms_platform_numbers_guard(), which its append-only triggers use; the triggers go with the table.
drop table if exists public.sms_shared_stop_carries;
-- A carried STOP already written stays (the ledger is append-only), so the source it needs stays allowed; with none, 0410's list returns.
do $src$
begin
  if not exists (select 1 from public.sms_keyword_events where source = 'carried_from_shared') then
    alter table public.sms_keyword_events drop constraint if exists sms_keyword_events_source_check;
    alter table public.sms_keyword_events add constraint sms_keyword_events_source_check
      check (source in ('twilio_inbound', 'legacy_row_opt_out', 'provider_21610'));
  end if;
end;
$src$;
do $$
declare
  v_named text;
begin
  if to_regclass('public.sms_legacy_stop_attribution') is null then
    return;
  end if;
  select a.sender_e164 into v_named from public.sms_legacy_stop_attribution a;
  if v_named is null then
    return;
  end if;
  lock table public.sms_keyword_events in share row exclusive mode;
  alter table public.sms_keyword_events disable trigger sms_keyword_events_row_guard;
  update public.sms_keyword_events k
     set sender_e164 = null
   where k.kind = 'stop' and k.source = 'legacy_row_opt_out' and k.sender_e164 = v_named;
  alter table public.sms_keyword_events enable trigger sms_keyword_events_row_guard;
end $$;
drop function if exists public.studio_sms_shared_fallback_refused(uuid);
drop function if exists public.sms_legacy_stop_sender();
drop function if exists public.attribute_legacy_sms_stops(text, text);
drop table if exists public.sms_legacy_stop_attribution;
drop table if exists public.sms_platform_numbers;
drop function if exists public.sms_platform_numbers_guard();

commit;
