-- Way back for 0722: 0458's resolve_approved_studio_sms_sender byte for byte, then the new function goes. IDEMPOTENT. No data changes.
-- Afterwards a studio's own number texts again without a plan.
begin;

set local lock_timeout = '5s';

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
     and b.messaging_service_sid = s.messaging_service_sid
     -- 0427: an operator pause (set_studio_sms_pause) takes the sender away until resumed.
     and not public.studio_sms_paused(p_studio_id)
  union all
  -- 0458: a toll-free number is approved by its own toll-free verification, recorded for this sender and this number.
  select s.messaging_service_sid, s.phone_number
    from public.studio_sms_senders s
   where s.studio_id = p_studio_id
     and s.status = 'active'
     and s.phone_number ~ '^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$'
     and s.messaging_service_sid is not null
     and exists (select 1
                   from public.studio_sms_sender_registrations r
                  where r.sender_id = s.id
                    and r.studio_id = s.studio_id
                    and r.phone_number = s.phone_number
                    and r.kind = 'toll_free_verification'
                    and r.status = 'approved')
     and not exists (select 1
                       from public.studio_sms_sender_campaign_bindings b
                      where b.sender_id = s.id
                        and b.studio_id = s.studio_id
                        and b.campaign_status = 'verified'
                        and b.phone_number = s.phone_number
                        and b.messaging_service_sid = s.messaging_service_sid)
     and not public.studio_sms_paused(p_studio_id);
$$;

comment on function public.resolve_approved_studio_sms_sender(uuid) is
  'HON-93, HON-219 (0458). The APPROVED sender a studio''s outbound SMS must leave from: its messaging_service_sid AND its number. Approved = status active AND either the sender''s 0229 campaign binding is verified for the same number and Messaging Service, or (0458) the number is toll-free and its 0217 toll_free_verification row for this sender and number is approved; AND (0427) the studio is not paused by an operator. Zero rows means no approved sender; this function never falls back, and only an allowlisted, unpaused studio then texts from Hone''s shared number (decided in the application). Returns a set so a broken one-live-sender invariant surfaces as ambiguity. service_role only.';

revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from public, anon, authenticated, service_role;
grant execute on function public.resolve_approved_studio_sms_sender(uuid) to service_role;

drop function if exists public.studio_own_number_plan(uuid);

commit;
