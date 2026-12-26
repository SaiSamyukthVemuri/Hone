-- 0722: HON-93. A studio's own number texts only while the studio has a plan.
-- ORDER: apply this BEFORE the application change ships
--
-- 0663 lets a Canadian studio text from the shared number only while its plan runs. Nothing asked that for a number of the studio's own,
-- so a US studio went on texting, at Hone's cost, after its plan had ended. This file asks the same function, studio_has_running_plan.
--
-- Only a number in an account that Hone opened for the studio (account_owner 'hone', 0650) is asked. A number of the older account, or one
-- without a recorded owner, is answered 'no_number' here and is resolved exactly as before, also when its studio has no subscription.
-- Nothing is stored: the plan is read for each text, so the texts stop and start again with it. STOP, START and HELP read the number
-- without this function and go on. After 0458, 0650 and 0663. No table, row or other function changes.
begin;

set local lock_timeout = '5s';

do $guard$
begin
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
       where p.oid = pg_catalog.to_regprocedure('public.resolve_approved_studio_sms_sender(uuid)')) is distinct from '9ad2a379e8153bba54e77bdfbe4db954' then
    raise exception '0722 refuses to run: resolve_approved_studio_sms_sender is not the 0458 body';
  end if;
end
$guard$;

-- plpgsql, so that 0663's function is named only for a number that is asked. In SQL a missing one, as after 0663's way back, is an error for
-- every studio, also for one on the shared number.
create function public.studio_own_number_plan(p_studio_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if not exists (select 1 from public.studio_sms_senders s
                  where s.studio_id = p_studio_id and s.status <> 'released' and s.phone_number_sid is not null
                    and s.account_owner = 'hone') then
    return 'no_number';
  end if;
  if public.studio_has_running_plan(p_studio_id) then
    return 'runs';
  end if;
  return 'no_plan';
end;
$$;
comment on function public.studio_own_number_plan(uuid) is
  'HON-93 (0722): no_number when the studio holds no number in an account that Hone opened for it, else runs or no_plan by studio_has_running_plan (0663). It answers this one word and no billing fact. service_role only.';

revoke execute on function public.studio_own_number_plan(uuid) from public, anon, authenticated, service_role;
grant execute on function public.studio_own_number_plan(uuid) to service_role;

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
     -- 0722: a number that Hone pays for texts only while the studio has a plan.
     and public.studio_own_number_plan(p_studio_id) <> 'no_plan'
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
     and not public.studio_sms_paused(p_studio_id)
     -- 0722: a number that Hone pays for texts only while the studio has a plan.
     and public.studio_own_number_plan(p_studio_id) <> 'no_plan';
$$;

comment on function public.resolve_approved_studio_sms_sender(uuid) is
  'HON-93, HON-219 (0458, 0722). The APPROVED sender a studio''s outbound SMS must leave from: its messaging_service_sid AND its number. Approved = status active AND either the sender''s 0229 campaign binding is verified for the same number and Messaging Service, or (0458) the number is toll-free and its 0217 toll_free_verification row for this sender and number is approved; AND (0427) the studio is not paused by an operator; AND (0722) a number in Hone''s own account has a running plan. Zero rows means no approved sender; this function never falls back, and only an allowlisted, unpaused studio then texts from Hone''s shared number (decided in the application). Returns a set so a broken one-live-sender invariant surfaces as ambiguity. service_role only.';

revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from public, anon, authenticated, service_role;
grant execute on function public.resolve_approved_studio_sms_sender(uuid) to service_role;

do $$
declare
  v_fn   text;
  v_role text;
begin
  foreach v_fn in array array['public.studio_own_number_plan(uuid)', 'public.resolve_approved_studio_sms_sender(uuid)'] loop
    foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
      if has_function_privilege(v_role, v_fn, 'execute') is distinct from (v_role = 'service_role') then
        raise exception '0722 self-check: % has the wrong right to run %', v_role, v_fn using errcode = 'check_violation';
      end if;
    end loop;
  end loop;
end;
$$;

commit;
