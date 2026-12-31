-- 0740: reverse only after restoring the prior application and only before
-- the first offer. No receipt, refusal or reservation can be removed here.
begin;
set local lock_timeout = '5s';
do $$
begin
  perform pg_advisory_xact_lock(hashtextextended('us_texting_decisions', 0));
end;
$$;
lock table public.us_sms_pilot_events in access exclusive mode;
do $$
begin
  if exists (select 1 from public.us_sms_pilot_events) then
    raise exception '0740: preserve all pilot evidence' using errcode = '23514';
  end if;
end;
$$;
do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.studio_text_choice_open(uuid)'))
       is distinct from 'c16a57c15fe2156c20dd143c0fb07bad' then raise exception '0740: unexpected studio_text_choice_open definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.begin_appointment_reminder_handoff(uuid,text,text,bigint,timestamptz,timestamptz,uuid,uuid,text,text,boolean)'))
       is distinct from '2df3126c3e751d150f7e0291566c164c' then raise exception '0740: unexpected begin_appointment_reminder_handoff definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.begin_appointment_reminder_handoff(uuid,text,text,bigint,timestamptz,timestamptz,uuid,uuid,text,text,boolean,text,text,jsonb,text[])'))
       is distinct from '12367a1421581ab19bdb500a7d5f4e8b' then raise exception '0740: unexpected SMS handoff definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.scoped_studio_text_still_permitted(text,text)'))
       is distinct from '16efdec593ed38c55b75395456403405' then raise exception '0740: unexpected scoped_studio_text_still_permitted definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.us_sms_pilot_immutable()'))
       is distinct from '7dc63b737de664cb5458251ef5c950da' then raise exception '0740: unexpected us_sms_pilot_immutable definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.us_sms_pilot_startable(uuid,uuid)'))
       is distinct from '2f2564d698815919a0c27d4afd355cba' then raise exception '0740: unexpected us_sms_pilot_startable definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.record_us_sms_pilot(text,uuid,uuid,uuid,text,timestamptz,integer)'))
       is distinct from '84a2dd507125f55ef83a51606b52c9d6' then raise exception '0740: unexpected record_us_sms_pilot definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.read_us_sms_pilot(uuid,uuid)'))
       is distinct from '308a6770e86bfd33349c02301f83099d' then raise exception '0740: unexpected read_us_sms_pilot definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.accept_us_sms_pilot(uuid,uuid,uuid,text,boolean,boolean,boolean)'))
       is distinct from '0d72406ecc434de0786902a571949bb8' then raise exception '0740: unexpected accept_us_sms_pilot definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.withdraw_us_sms_pilot(uuid,uuid,uuid)'))
       is distinct from '786915f011cf2083c0dc90637ce5753c' then raise exception '0740: unexpected withdraw_us_sms_pilot definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.us_texting_entitlement(uuid,text,uuid)'))
       is distinct from 'b81cb2cdaf7972ec9c15600e36865c4c' then raise exception '0740: unexpected us_texting_entitlement definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.reserve_scoped_studio_texts(text,integer,text)'))
       is distinct from '2c7dd31e178da0c8b98679dc2bdca38f' then raise exception '0740: unexpected reserve_scoped_studio_texts definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.reserve_studio_texts(text,integer)'))
       is distinct from 'f14bf18ae76b0d235a28042f01d1050f' then raise exception '0740: unexpected reserve_studio_texts definition'; end if;
end;
$$;
do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.client_sms_scope(uuid)'))
     is distinct from 'ad4e43b4e91b1bda482a071c35ba9b9f' then raise exception '0740: unexpected client_sms_scope definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.owner_appointment_change_sms(uuid,boolean,boolean)'))
     is distinct from 'f604549f8c9fb21d41dd04b52626c98f' then raise exception '0740: unexpected owner_appointment_change_sms definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.appointment_change_sms_consent(uuid,uuid,uuid,text,text,jsonb,text[],text,text,text,text,text)'))
     is distinct from '6a65ad34de721ba42c8f0b61a86767b6' then raise exception '0740: unexpected appointment_change_sms_consent definition'; end if;
end;
$$;

create or replace function public.owner_appointment_change_sms(
  p_studio_id uuid, p_cancellations boolean default null, p_reschedules boolean default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  s public.appointment_change_sms_settings;
begin
  if auth.uid() is null or public.is_studio_owner(p_studio_id) is not true then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_cancellations is not null or p_reschedules is not null then
    insert into public.appointment_change_sms_settings as t (studio_id,cancellations,reschedules)
      values (p_studio_id,coalesce(p_cancellations,false),coalesce(p_reschedules,false))
      on conflict (studio_id) do update set
        cancellations = coalesce(p_cancellations,t.cancellations),
        reschedules = coalesce(p_reschedules,t.reschedules),
        cancellation_epoch = case when p_cancellations <> t.cancellations then gen_random_uuid() else t.cancellation_epoch end,
        reschedule_epoch = case when p_reschedules <> t.reschedules then gen_random_uuid() else t.reschedule_epoch end;
  end if;
  select * into s from public.appointment_change_sms_settings where studio_id = p_studio_id;
  return jsonb_build_object('cancellations',coalesce(s.cancellations,false),'reschedules',coalesce(s.reschedules,false));
end $$;

create or replace function public.appointment_change_sms_consent(
  p_studio_id uuid, p_client_id uuid, p_session_id uuid, p_action text,
  p_phone text default null, p_phone_hashes jsonb default null, p_key_ids text[] default null,
  p_sender_tag text default null, p_name text default null, p_revision text default null,
  p_version text default null, p_wording text default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_current public.appointment_change_sms_choices;
  v_switch public.appointment_change_sms_settings;
  v_contact uuid;
  v_authority text;
  v_revision text;
  v_words text;
  v_enabled boolean;
begin
  if p_action is null or p_action not in ('status','offer','agree','withdraw') then return null; end if;
  if p_action in ('offer','agree') then
    if p_phone is null or p_sender_tag is null or p_sender_tag !~ '^[0-9a-f]{64}$'
       or p_name is null or char_length(p_name) not between 1 and 30 or btrim(p_name)='' or p_name ~ '[[:cntrl:]]'
       then return null; end if;
    perform pg_advisory_xact_lock(hashtextextended('sms_keyword:'||p_phone,0));
  end if;
  perform 1 from public.clients c where c.id=p_client_id and c.studio_id=p_studio_id and c.archived_at is null for update;
  if not found then return null; end if;
  perform 1 from public.client_portal_sessions ps join public.studios s on s.id=ps.studio_id
   where ps.id=p_session_id and ps.client_id=p_client_id and ps.studio_id=p_studio_id
     and ps.revoked_at is null and ps.scope='full' and ps.expires_at > clock_timestamp()
     and coalesce(to_jsonb(s)->>'client_portal_enabled','true')='true'
     and coalesce(to_jsonb(s)->>'studio_managed_appointments','false')='false'
   for share of ps,s;
  if not found then return null; end if;
  select coalesce((select revision from public.sms_renewal_revisions where client_id=p_client_id),p_client_id) into v_contact;
  select * into v_current from public.appointment_change_sms_choices
   where studio_id=p_studio_id and client_id=p_client_id order by seq desc limit 1;
  if v_current.accepted is true then
    v_revision := encode(sha256(convert_to(jsonb_build_array('withdraw',p_session_id,v_current.id)::text,'UTF8')),'hex');
  end if;
  if p_action='status' then
    return jsonb_build_object('withdrawal',v_revision,'accepting',exists(
      select 1 from public.appointment_change_sms_settings where studio_id=p_studio_id and (cancellations or reschedules)));
  end if;
  if p_action='withdraw' then
    if v_revision is null or p_revision is distinct from v_revision then return null; end if;
    insert into public.appointment_change_sms_choices(studio_id,client_id,accepted,contact_revision)
      values (p_studio_id,p_client_id,false,v_contact);
    return 'true'::jsonb;
  end if;
  select * into v_switch from public.appointment_change_sms_settings
   where studio_id=p_studio_id and (cancellations or reschedules) for share;
  if not found then return null; end if;
  v_authority := public.appointment_change_sms_authority(p_studio_id,p_client_id,p_phone,p_phone_hashes,p_key_ids);
  if v_authority is null then return null; end if;
  v_words := 'I agree to texts from '||p_name||' through Hone when my appointment is cancelled or rescheduled. '
          || 'One text per change. Message and data rates may apply. Reply STOP to opt out or HELP for help. '
          || 'Optional. You can book without agreeing.';
  v_revision := encode(sha256(convert_to(jsonb_build_array('appointment_changes_v1',p_session_id,v_current.id,
    v_switch.cancellation_epoch,v_switch.reschedule_epoch,v_authority,p_sender_tag,v_words)::text,'UTF8')),'hex');
  v_enabled := coalesce(v_current.accepted and v_current.authority=v_authority and v_current.sender_tag=p_sender_tag,false);
  if p_action='offer' then
    return jsonb_build_object('version','appointment_changes_v1','wording',v_words,'revision',v_revision,'enabled',v_enabled);
  end if;
  if v_enabled or p_revision is distinct from v_revision or p_version is distinct from 'appointment_changes_v1'
     or p_wording is distinct from v_words then return null; end if;
  insert into public.appointment_change_sms_choices(studio_id,client_id,accepted,contact_revision,authority,sender_tag,wording_version,wording_text)
    values (p_studio_id,p_client_id,true,v_contact,v_authority,p_sender_tag,p_version,v_words);
  return 'true'::jsonb;
end $$;

drop function public.client_sms_scope(uuid);
do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.owner_appointment_change_sms(uuid,boolean,boolean)'))
     is distinct from 'df100422be39983e6ac490e97bf3cd0d' then raise exception '0740: unexpected owner_appointment_change_sms definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.appointment_change_sms_consent(uuid,uuid,uuid,text,text,jsonb,text[],text,text,text,text,text)'))
     is distinct from 'dad776c0c85a834725f72a6e6294adc4' then raise exception '0740: unexpected appointment_change_sms_consent definition'; end if;
  if to_regprocedure('public.client_sms_scope(uuid)') is not null then
    raise exception '0740: client SMS scope already present';
  end if;
end;
$$;

create or replace function public.us_texting_entitlement(p_studio_id uuid, p_stage text, p_owner_user_id uuid)
returns text language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_mode text;
  v_scope text;
  v_access text;
  v_member text;
  v_account public.studio_twilio_accounts%rowtype;
  v_sender public.studio_sms_senders%rowtype;
  v_sponsor public.us_texting_decisions%rowtype;
  v_plan record;
  v_now timestamptz := clock_timestamp();
begin
  if p_studio_id is null or p_stage is null or p_stage not in ('setup','purchase','filing','correction','send','launch','status','funding') then
    return 'unreadable';
  end if;
  if (p_stage in ('send','status')) is distinct from (p_owner_user_id is null) then return 'not_owner'; end if;

  select d.action into v_mode from public.us_texting_decisions d
   where d.scope = 'mode' and d.studio_id is null order by d.revision desc limit 1;
  if not found then
    -- A missing object, unreadable policy or partial journal never means legacy.
    if exists (select 1 from public.us_texting_decisions) then return 'unreadable'; end if;
    return 'legacy';
  end if;
  if v_mode not in ('pilot','all') then return 'out_of_scope'; end if;
  select d.action into v_member from public.us_texting_decisions d
   where d.scope = 'membership' and d.studio_id = p_studio_id order by d.revision desc limit 1;
  if v_member = 'exclude' or (v_mode = 'pilot' and v_member is distinct from 'include') then
    return 'out_of_scope';
  end if;
  -- The eligible population is distinct from each operation. In particular
  -- neither provisioning nor filing opens delivery. Each operation defaults
  -- closed and can be limited to the designated cohort even in all mode.
  v_scope := case when p_stage in ('setup','purchase') then 'provision'
                  when p_stage in ('filing','correction','status') then 'filing'
                  when p_stage in ('launch','send') then 'launch' end;
  if v_scope is not null then
    select d.action into v_access from public.us_texting_decisions d
      where d.scope = v_scope and d.studio_id is null order by d.revision desc limit 1;
    if v_access is distinct from v_scope || '_all' and
       (v_access is distinct from v_scope || '_pilot' or v_member is distinct from 'include')
    then return 'out_of_scope'; end if;
  end if;
  if not exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id
                 and j.payment_country = 'US' and j.payment_currency = 'usd') then return 'not_us'; end if;
  if not exists (select 1 from public.studios s where s.id = p_studio_id and to_jsonb(s)->>'hone_closed_at' is null)
     or public.studio_sms_paused(p_studio_id) is distinct from false then return 'paused'; end if;
  if not public.us_texting_verified_owner(p_studio_id, p_owner_user_id) then return 'not_owner'; end if;

  select a.* into v_account from public.studio_twilio_accounts a where a.studio_id = p_studio_id;
  if v_account.state in ('closed','suspended') then return 'account_stopped'; end if;
  select s.* into v_sender from public.studio_sms_senders s where s.studio_id = p_studio_id and s.status <> 'released';
  if v_sender.status in ('suspended','releasing') or
     (v_sender.account_owner is not null and (v_sender.account_owner <> 'hone' or v_sender.account_country is distinct from 'US'
        or v_sender.account_sid is distinct from v_account.account_sid)) then return 'account_stopped'; end if;
  if p_stage in ('filing','correction','send','launch','status') and (
        v_account.state is distinct from 'active' or v_sender.account_owner is distinct from 'hone'
        or v_sender.status is null or v_sender.status not in ('awaiting_verification','active')
        or v_sender.phone_number_sid is null or v_sender.messaging_service_sid is null
        or v_sender.phone_number is null or v_sender.phone_number !~ '^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$'
      ) then return 'account_stopped'; end if;

  -- Exclude unresolved purchases for this studio or an unassigned first checkout
  -- involving one of its owners. Never use a different studio's named purchase.
  if exists (select 1 from public.hone_signup_attempts a
       where a.state = 'open' and (a.held_at is not null or a.last_activity_at > v_now - interval '35 minutes')
         and (a.target_studio_id = p_studio_id or a.studio_id = p_studio_id
           or (a.intent = 'first' and a.target_studio_id is null and a.studio_id is null and exists (
               select 1 from public.practitioners p where p.studio_id = p_studio_id and p.role = 'owner'
                 and p.active and p.user_id = a.user_id))))
     or exists (select 1 from public.hone_studio_agreements g
                  where g.studio_id = p_studio_id and g.state in ('draft','sent'))
     or exists (select 1 from public.hone_access_endings e where e.studio_id = p_studio_id and e.withdrawn_at is null)
  then return 'billing_review'; end if;

  -- Exactly one deciding subscription takes precedence. No sponsorship can
  -- bridge a failed or canceled payment. Grace preserves only an established
  -- number's existing 0722 rights, never a new purchase or initial filing.
  if exists (select 1 from public.hone_admin_subscriptions(p_studio_id) offset 1) then return 'billing_review'; end if;
  select x.status, x.cancel_at, x.decides, x.plan, x.unpaid_since into v_plan
    from public.hone_admin_subscriptions(p_studio_id) x;
  if found then
    if v_plan.decides is distinct from true or v_plan.plan is null or v_plan.plan not in ('solo','studio') then return 'billing_review'; end if;
    if v_plan.cancel_at is not null and v_plan.cancel_at <= v_now then return 'no_plan'; end if;
    if v_plan.status in ('active','canceling') and public.studio_has_running_plan(p_studio_id) then return 'paid'; end if;
    if v_plan.status = 'past_due' and p_stage in ('send','launch','status','correction')
       and v_plan.unpaid_since + interval '168 hours' > v_now and public.studio_has_running_plan(p_studio_id)
    then return 'paid'; end if;
    return 'no_plan';
  end if;

  select d.* into v_sponsor from public.us_texting_decisions d
   where d.scope = 'funding' and d.studio_id = p_studio_id order by d.revision desc limit 1;
  if not found then return 'no_plan'; end if;
  if v_sponsor.action <> 'sponsor' then return 'sponsor_revoked'; end if;
  if v_sponsor.expires_at <= v_now then return 'sponsor_expired'; end if;
  if v_sponsor.recorded_at > v_now then return 'billing_review'; end if;
  if not public.us_texting_verified_owner(p_studio_id, v_sponsor.owner_user_id)
     or (p_owner_user_id is not null and p_owner_user_id <> v_sponsor.owner_user_id)
  then return 'not_owner'; end if;
  if not exists (
    select 1 from public.hone_studio_agreements g join auth.users u on u.id = g.accepted_by
    where g.id = v_sponsor.agreement_id and g.studio_id = p_studio_id
      and g.state = 'accepted' and g.basis = 'owner_accepted' and g.accepted_at <= v_sponsor.recorded_at
      and g.accepted_by = v_sponsor.owner_user_id and lower(g.accepted_email) = lower(u.email)
      and g.price_currency = 'usd' and g.arrangement in ('complimentary','grandfathered','free_until')
      and (g.free_ends_at is null or g.free_ends_at >= v_sponsor.expires_at)
  ) or public.studio_has_running_plan(p_studio_id) is distinct from true then return 'billing_review'; end if;
  return 'sponsored';
end;
$$;

create or replace function public.reserve_studio_texts(p_account_sid text, p_parts integer)
returns table (studio_id uuid, decision text, reached text[])
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_state record;
  v_studio uuid;
  v_managed boolean;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'use read committed for texting reservations' using errcode = '25000';
  end if;
  -- Same first lock as the proposed 0733 shared path. Hold any joint
  -- rollout until both paths use this lock and pass the mixed-route test.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('texting_all_month', 0));
  perform pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended('us_texting_decisions', 0));
  -- One studio's texts wait for each other here, so its last parts are never given out twice.
  select a.studio_id into v_studio from public.studio_twilio_accounts a
   where a.account_sid = p_account_sid for no key update;
  select exists (select 1 from public.us_texting_decisions)
     and not exists (select 1 from public.studio_payment_jurisdictions j
                      where j.studio_id = v_studio and j.payment_country = 'CA' and j.payment_currency = 'cad')
    into v_managed;
  if v_managed and v_studio is not null then
    perform public.hone_lock_studio_plan(v_studio);
    perform pg_advisory_xact_lock_shared(hashtextextended('studio_sms_pause:' || v_studio::text, 0));
  end if;
  -- Separate reads after waiting. Preserve unchecked inbound and cost holds.
  select s.* into strict v_state from public.texting_limit_state(p_account_sid, p_parts) s;
  if v_state.decision = 'open' then
    -- 0722 resolves the approved sender AND rechecks this studio's funding.
    -- A preapproval, old number or pending proof cannot reserve a client text.
    if v_managed and not exists (
      select 1 from public.studio_sms_senders s
        join public.resolve_approved_studio_sms_sender(v_studio) r
          on r.messaging_service_sid = s.messaging_service_sid and r.phone_number = s.phone_number
        join public.studio_sms_sender_registrations f
          on f.studio_id = s.studio_id and f.sender_id = s.id and f.phone_number = s.phone_number
       where s.studio_id = v_studio and s.status = 'active' and s.account_sid = p_account_sid
         and s.account_owner = 'hone' and s.account_country = 'US'
         and f.kind = 'toll_free_verification' and f.status = 'approved'
    ) then
      return query select v_state.studio_id, 'not_on'::text, v_state.reached;
      return;
    end if;
    insert into public.studio_texting_days as d (account_sid, day, parts)
    values (p_account_sid, (now() at time zone 'UTC')::date, p_parts)
    on conflict (account_sid, day) do update set parts = d.parts + excluded.parts;
  end if;
  return query select v_state.studio_id, v_state.decision, v_state.reached;
end;
$$;

create or replace function public.studio_text_choice_open(p_studio uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select public.studio_made_after(p_studio, 'texting_release')
     and not exists (select 1 from public.studio_sms_senders n where n.studio_id = p_studio and n.status in ('active', 'suspended'))
     and not exists (select 1 from public.studio_text_choices c where c.studio_id = p_studio and c.applied_at is not null);
$$;

create or replace function public.begin_appointment_reminder_handoff(
  p_appointment_id uuid, p_channel text, p_kind text, p_generation bigint, p_claim_token timestamptz,
  p_starts_at timestamptz, p_studio_id uuid, p_client_id uuid, p_destination_digest text, p_timezone text,
  p_intake_only boolean
) returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_destination text;
  v_allowed boolean;
begin
  if p_intake_only is null or p_destination_digest is null or p_client_id is null or p_studio_id is null then
    return false;
  end if;
  perform 1 from public.appointments a where a.id=p_appointment_id and a.studio_id=p_studio_id
    and a.client_id=p_client_id and a.starts_at>clock_timestamp() for no key update;
  if not found or public.appointment_reminder_claim_is_current(
       p_appointment_id,p_channel,p_kind,p_generation,p_claim_token,p_starts_at) is not true then
    return false;
  end if;
  select case when p_channel='email' then coalesce(c.email,c.pending_email) else c.sms_phone end,
         case when p_channel='sms' then not p_intake_only and c.sms_consent_at is not null
                   and (c.sms_opted_out_at is null or c.sms_opt_out_source='twilio_stop')
                   and (case when p_kind='reminder_24h' then s.send_24h_sms_reminders else s.send_2h_sms_reminders end)
              when p_intake_only then s.send_intake_reminders is not false
              when p_kind='reminder_24h' then s.send_24h_reminders else s.send_2h_reminders end
    into v_destination,v_allowed
    from public.clients c join public.studios s on s.id=c.studio_id
   where c.id=p_client_id and s.id=p_studio_id and c.archived_at is null and s.timezone is not distinct from p_timezone;
  if v_allowed is not true or nullif(v_destination,'') is null
     or encode(sha256(convert_to(p_appointment_id::text||chr(10)||v_destination,'UTF8')),'hex') <> p_destination_digest then
    return false;
  end if;
  if p_channel='sms' and public.studio_sms_paused(p_studio_id) is not false then return false; end if;
  -- Compatibility: 0466 is optional on predecessors. A present preference can only restrict a send.
  if to_regclass('public.client_reminder_preferences') is not null then
    if exists (select 1 from public.client_reminder_preferences p where p.studio_id=p_studio_id and p.client_id=p_client_id
                 and p.reminder=p_channel||'_'||substr(p_kind,10) and p.enabled is not true) then return false; end if;
  end if;
  update public.appointment_reminder_deliveries d set state='pending', updated_at=clock_timestamp()
   where d.appointment_id=p_appointment_id and d.studio_id=p_studio_id and d.channel=p_channel and d.kind=p_kind
     and d.generation=p_generation and d.starts_at=p_starts_at and d.claim_token=p_claim_token and d.state='prepared';
  return found;
end $$;

drop function public.begin_appointment_reminder_handoff(uuid,text,text,bigint,timestamptz,timestamptz,uuid,uuid,text,text,boolean,text,text,jsonb,text[]);
drop function public.scoped_studio_text_still_permitted(text,text);
drop function public.reserve_scoped_studio_texts(text,integer,text);
drop function public.withdraw_us_sms_pilot(uuid,uuid,uuid);
drop function public.accept_us_sms_pilot(uuid,uuid,uuid,text,boolean,boolean,boolean);
drop function public.read_us_sms_pilot(uuid,uuid);
drop function public.record_us_sms_pilot(text,uuid,uuid,uuid,text,timestamptz,integer);
drop function public.us_sms_pilot_startable(uuid,uuid);
drop trigger us_sms_pilot_immutable on public.us_sms_pilot_events;
drop function public.us_sms_pilot_immutable();
drop table public.us_sms_pilot_events;
do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.studio_text_choice_open(uuid)'))
       is distinct from '10c6659857d10c9694268d58556ef7c0' then raise exception '0740: unexpected studio_text_choice_open definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.begin_appointment_reminder_handoff(uuid,text,text,bigint,timestamptz,timestamptz,uuid,uuid,text,text,boolean)'))
       is distinct from '15051df06f62c18181b733f9c53c6942' then raise exception '0740: unexpected begin_appointment_reminder_handoff definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.studio_text_choice(uuid)'))
       is distinct from 'ab5df67e6af30a2b32690a19a1e9cdfe' then raise exception '0740: unexpected studio_text_choice definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.choose_studio_texts(uuid,boolean,boolean,boolean)'))
       is distinct from '62edf952f4627adfdb19393a9ea39e39' then raise exception '0740: unexpected choose_studio_texts definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.switch_on_chosen_texts()'))
       is distinct from '563f2404ed5bfe94731ad731c91862f0' then raise exception '0740: unexpected switch_on_chosen_texts definition'; end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.studio_sms_senders'::regclass
                  and tgname = 'studio_sms_senders_switch_on_chosen_texts' and tgenabled = 'O'
                  and tgfoid = to_regprocedure('public.switch_on_chosen_texts()') and tgtype = 17)
     or not exists (select 1 from pg_class where oid = 'public.studio_text_choices'::regclass and relrowsecurity)
     or exists (select 1 from pg_policy where polrelid = 'public.studio_text_choices'::regclass)
  then raise exception '0740: unexpected 0662 objects'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.us_texting_entitlement(uuid,text,uuid)'))
       is distinct from 'c8c959d1e59419739a3545c295c204d9' then raise exception '0740: unexpected us_texting_entitlement definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.reserve_studio_texts(text,integer)'))
       is distinct from '888dea9f46c886aad68b70b8c2deca42' then raise exception '0740: unexpected reserve_studio_texts definition'; end if;
end;
$$;
commit;
