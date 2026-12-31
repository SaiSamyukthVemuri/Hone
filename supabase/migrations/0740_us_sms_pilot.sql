-- 0740: one explicitly funded US texting pilot. No enrollment, purchase,
-- switch, billing change, carrier request or send is made by this migration.
-- ORDER: apply this BEFORE the application change ships
-- Requires 0507, 0732 and the existing 0660/0662 controls. All times are instants.
begin;
set local lock_timeout = '5s';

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

-- Only this journal knows about the trial. A service caller cannot offer,
-- extend or release it. No client data, contact details or message bodies.
create table public.us_sms_pilot_events (
  event_id uuid primary key default gen_random_uuid(),
  grant_id uuid not null check (grant_id <> '00000000-0000-0000-0000-000000000000'::uuid),
  studio_id uuid not null,
  owner_user_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  db_actor name not null default current_user,
  db_session name not null default session_user,
  action text not null check (action in ('offer','accept','provision','filing','launch','revoke','withdraw','reserve')),
  operator_ref text,
  terms_version text,
  expires_at timestamptz,
  max_parts integer,
  confirmations boolean,
  reminder_24h boolean,
  reminder_2h boolean,
  purpose text,
  parts integer,
  constraint us_sms_pilot_operator check (
    case when action in ('offer','provision','filing','launch','revoke')
      then operator_ref is not null and operator_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{2,79}$'
      else operator_ref is null end
  ),
  constraint us_sms_pilot_terms check (
    case when action in ('offer','accept') then terms_version is not distinct from 'us_sms_pilot_v1'
      else terms_version is null end
  ),
  constraint us_sms_pilot_cap check (
    case when action = 'offer'
      then expires_at is not null and isfinite(expires_at) and expires_at > recorded_at
        and expires_at <= recorded_at + interval '720 hours' and max_parts is not null and max_parts between 1 and 500
      else expires_at is null and max_parts is null end
  ),
  constraint us_sms_pilot_choices check (
    case when action = 'accept'
      then confirmations is not null and reminder_24h is not null and reminder_2h is not null
        and (confirmations or reminder_24h or reminder_2h)
      else confirmations is null and reminder_24h is null and reminder_2h is null end
  ),
  constraint us_sms_pilot_usage check (
    case when action = 'reserve' then parts is not null and parts between 1 and 500 and purpose is not null
      and purpose in ('appointment_confirmation','appointment_reminder_24h','appointment_reminder_2h')
      else parts is null and purpose is null end
  )
);
create unique index us_sms_pilot_once on public.us_sms_pilot_events(grant_id, action) where action <> 'reserve';
create unique index us_sms_pilot_closed on public.us_sms_pilot_events(grant_id) where action in ('revoke','withdraw');
create unique index us_sms_pilot_one_acceptance on public.us_sms_pilot_events(studio_id) where action = 'accept';
create unique index us_sms_pilot_offers on public.us_sms_pilot_events(studio_id, recorded_at desc) where action = 'offer';
create index us_sms_pilot_parts on public.us_sms_pilot_events(grant_id) where action = 'reserve';
alter table public.us_sms_pilot_events enable row level security;
alter table public.us_sms_pilot_events force row level security;
revoke all on table public.us_sms_pilot_events from public, anon, authenticated, service_role;
comment on table public.us_sms_pilot_events is
  'One active SMS-only offer. Owner acknowledgment, operator actions and reserved parts. No subscription, consent by clients, payment or activation is implied.';

create function public.us_sms_pilot_immutable() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  raise exception 'US texting pilot evidence is append-only' using errcode = '23514';
end;
$$;
revoke all on function public.us_sms_pilot_immutable() from public, anon, authenticated, service_role;
create trigger us_sms_pilot_immutable before update or delete or truncate on public.us_sms_pilot_events
  for each statement execute function public.us_sms_pilot_immutable();

-- 0662 reads and writes go through the same gate, regardless of which
-- owner submitted the form. An unaccepted offer ends on a withdrawal,
-- expiry or new billing arrangement. After acceptance the pilot receipt
-- remains the ceiling even when expired, revoked or subsequently paid.
-- Billing still works. Reopening sender choices then requires a separately
-- reviewed transition verifying the number, new funding and fresh choices.
create or replace function public.studio_text_choice_open(p_studio uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select public.studio_made_after(p_studio, 'texting_release')
     and not exists (select 1 from public.studio_sms_senders n where n.studio_id = p_studio and n.status in ('active', 'suspended'))
     and not exists (select 1 from public.studio_text_choices c where c.studio_id = p_studio and c.applied_at is not null)
     and not exists (select 1 from public.us_sms_pilot_events a
                      where a.studio_id = p_studio and a.action = 'accept')
     and not exists (
       select 1 from public.us_sms_pilot_events e
        where e.studio_id = p_studio and e.action = 'offer' and e.expires_at > clock_timestamp()
          and not exists (select 1 from public.us_sms_pilot_events x
                           where x.grant_id = e.grant_id and x.action in ('withdraw','revoke'))
          and not exists (select 1 from public.hone_admin_subscriptions(p_studio))
          and not exists (select 1 from public.hone_studio_agreements g where g.studio_id = p_studio)
     );
$$;

-- 0732 funding uses the verified owner, operating mode, US/USD jurisdiction,
-- checkout, pause, closing and billing holds without implying permission to buy.
-- No previously connected sender, claim, choice or agreement is adopted.
create function public.us_sms_pilot_startable(p_studio_id uuid, p_owner_user_id uuid) returns boolean
language sql stable set search_path = pg_catalog, pg_temp as $$
  select p_owner_user_id is not null and p_studio_id is not null
     and public.us_texting_entitlement(p_studio_id, 'funding', p_owner_user_id) = 'no_plan'
     and (select d.action from public.us_texting_decisions d
           where d.scope = 'membership' and d.studio_id = p_studio_id order by d.revision desc limit 1) = 'include'
     and not exists (select 1 from public.hone_admin_subscriptions(p_studio_id))
     and not exists (select 1 from public.hone_studio_agreements g where g.studio_id = p_studio_id)
     and not exists (select 1 from public.us_texting_decisions d where d.studio_id = p_studio_id and d.scope = 'funding')
     and not exists (select 1 from public.us_sms_pilot_events e where e.studio_id = p_studio_id and e.action = 'accept')
     and not exists (select 1 from public.studio_twilio_accounts a where a.studio_id = p_studio_id)
     and not exists (select 1 from public.studio_sms_senders s where s.studio_id = p_studio_id)
     and not exists (select 1 from public.studio_number_purchases p where p.studio_id = p_studio_id)
     and not exists (select 1 from public.studio_sms_sender_owner_consents c where c.studio_id = p_studio_id)
     and not exists (select 1 from public.studio_text_choices c where c.studio_id = p_studio_id);
$$;
revoke all on function public.us_sms_pilot_startable(uuid,uuid) from public, anon, authenticated, service_role;

-- A grant and all of its decisions share the 0732 lock. A global launch or an
-- inclusion is insufficient. Neither a grant nor acceptance opens an operation.
create function public.record_us_sms_pilot(
  p_action text, p_grant_id uuid, p_studio_id uuid, p_owner_user_id uuid,
  p_operator_ref text, p_expires_at timestamptz, p_max_parts integer
) returns text language plpgsql volatile set search_path = pg_catalog, pg_temp set lock_timeout = '5s' as $$
declare
  v_offer public.us_sms_pilot_events%rowtype;
  v_now timestamptz;
  v_expires timestamptz := date_trunc('milliseconds', p_expires_at);
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'use read committed for pilot decisions' using errcode='25000';
  end if;
  if p_action is null or p_action not in ('offer','provision','filing','launch','revoke')
     or p_grant_id is null or p_grant_id = '00000000-0000-0000-0000-000000000000'::uuid
     or p_studio_id is null or p_owner_user_id is null or p_operator_ref is null
     or p_operator_ref !~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{2,79}$'
  then return 'denied'; end if;
  perform pg_advisory_xact_lock(hashtextextended('us_texting_decisions', 0));
  if p_action = 'offer' then
    perform public.hone_lock_studio_plan(p_studio_id);
    perform pg_advisory_xact_lock_shared(hashtextextended('studio_sms_pause:' || p_studio_id::text, 0));
    perform 1 from public.studios s where s.id = p_studio_id for update;
    v_now := clock_timestamp();
    if v_expires is null or not isfinite(v_expires) or v_expires <= v_now or v_expires > v_now + interval '720 hours'
       or p_max_parts is null or p_max_parts not between 1 and 500
       or not exists (select 1 from public.texting_limit_settings l where l.only_row and p_max_parts <= l.studio_day_parts)
       or exists (select 1 from public.us_sms_pilot_events e where e.grant_id = p_grant_id)
       or exists (select 1 from public.us_sms_pilot_events e where e.action = 'offer' and e.expires_at > v_now
                   and not exists (select 1 from public.us_sms_pilot_events x
                                    where x.grant_id = e.grant_id and x.action in ('revoke','withdraw')))
       or public.us_sms_pilot_startable(p_studio_id, p_owner_user_id) is distinct from true
    then return 'denied'; end if;
    insert into public.us_sms_pilot_events
      (grant_id, studio_id, owner_user_id, action, operator_ref, terms_version, recorded_at, expires_at, max_parts)
    values (p_grant_id, p_studio_id, p_owner_user_id, 'offer', p_operator_ref, 'us_sms_pilot_v1', v_now, v_expires, p_max_parts);
    return 'offered';
  end if;
  if p_expires_at is not null or p_max_parts is not null then return 'denied'; end if;
  select e.* into v_offer from public.us_sms_pilot_events e
   where e.grant_id = p_grant_id and e.studio_id = p_studio_id and e.owner_user_id = p_owner_user_id and e.action = 'offer';
  if not found or exists (select 1 from public.us_sms_pilot_events e
                          where e.grant_id = p_grant_id and e.action in ('withdraw','revoke',p_action))
  then return 'denied'; end if;
  if p_action <> 'revoke' then
    perform public.hone_lock_studio_plan(p_studio_id);
    perform pg_advisory_xact_lock_shared(hashtextextended('studio_sms_pause:' || p_studio_id::text, 0));
    if v_offer.expires_at <= clock_timestamp()
       or not exists (select 1 from public.us_sms_pilot_events e where e.grant_id = p_grant_id and e.action = 'accept')
       or public.us_texting_entitlement(p_studio_id, 'funding', p_owner_user_id) is distinct from 'no_plan'
       or exists (select 1 from public.hone_admin_subscriptions(p_studio_id))
       or exists (select 1 from public.hone_studio_agreements g where g.studio_id = p_studio_id)
       or (select d.action from public.us_texting_decisions d where d.scope = 'membership'
              and d.studio_id = p_studio_id order by d.revision desc limit 1) is distinct from 'include'
       or (p_action in ('filing','launch') and not exists (
           select 1 from public.us_sms_pilot_events e where e.grant_id = p_grant_id and e.action = 'provision'))
       or (p_action = 'launch' and not exists (
           select 1 from public.us_sms_pilot_events e where e.grant_id = p_grant_id and e.action = 'filing'))
    then return 'denied'; end if;
  end if;
  insert into public.us_sms_pilot_events (grant_id, studio_id, owner_user_id, action, operator_ref)
  values (p_grant_id, p_studio_id, p_owner_user_id, p_action, p_operator_ref);
  return case when p_action = 'revoke' then 'revoked' else 'recorded' end;
end;
$$;
revoke all on function public.record_us_sms_pilot(text,uuid,uuid,uuid,text,timestamptz,integer)
  from public, anon, authenticated, service_role;

-- The caller derives both IDs from the current authenticated owner session.
-- Report the owner's receipt independently of payment and operating holds.
create function public.read_us_sms_pilot(p_studio_id uuid, p_owner_user_id uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_offer public.us_sms_pilot_events%rowtype;
  v_choice public.us_sms_pilot_events%rowtype;
begin
  if p_owner_user_id is null or p_studio_id is null
     or public.us_texting_verified_owner(p_studio_id, p_owner_user_id) is distinct from true
  then return jsonb_build_object('state','unavailable'); end if;
  select e.* into v_offer from public.us_sms_pilot_events e
   where e.studio_id = p_studio_id and e.action = 'offer' order by e.recorded_at desc limit 1;
  if not found or v_offer.owner_user_id is distinct from p_owner_user_id then
    return jsonb_build_object('state','unavailable');
  end if;
  select e.* into v_choice from public.us_sms_pilot_events e where e.grant_id = v_offer.grant_id and e.action = 'accept';
  return jsonb_build_object(
    'state', case when exists (select 1 from public.us_sms_pilot_events e where e.grant_id = v_offer.grant_id
                                 and e.action in ('withdraw','revoke')) then 'revoked'
                  when v_offer.expires_at <= clock_timestamp() then 'expired'
                  when v_choice.event_id is null then 'offered' else 'accepted' end,
    'grant_id', v_offer.grant_id, 'terms_version', v_offer.terms_version,
    'expires_at', to_char(v_offer.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'max_parts', v_offer.max_parts, 'confirmations', coalesce(v_choice.confirmations,false),
    'reminder_24h', coalesce(v_choice.reminder_24h,false), 'reminder_2h', coalesce(v_choice.reminder_2h,false));
end;
$$;
revoke all on function public.read_us_sms_pilot(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.read_us_sms_pilot(uuid,uuid) to service_role;

-- An exact replay can acknowledge the original choices but cannot edit them.
-- A yes to a message kind is only a ceiling. No studio preference is changed.
create function public.accept_us_sms_pilot(
  p_studio_id uuid, p_owner_user_id uuid, p_grant_id uuid, p_terms_version text,
  p_confirmations boolean, p_reminder_24h boolean, p_reminder_2h boolean
) returns text language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '5s' as $$
declare
  v_state jsonb;
  v_now timestamptz;
begin
  if current_setting('transaction_isolation') <> 'read committed'
     or p_studio_id is null or p_owner_user_id is null or p_grant_id is null
     or p_terms_version is distinct from 'us_sms_pilot_v1'
     or p_confirmations is null or p_reminder_24h is null or p_reminder_2h is null
     or not (p_confirmations or p_reminder_24h or p_reminder_2h) then return 'denied'; end if;
  perform pg_advisory_xact_lock(hashtextextended('us_texting_decisions', 0));
  perform public.hone_lock_studio_plan(p_studio_id);
  perform pg_advisory_xact_lock_shared(hashtextextended('studio_sms_pause:' || p_studio_id::text, 0));
  perform 1 from public.studios s where s.id = p_studio_id for update;
  v_state := public.read_us_sms_pilot(p_studio_id,p_owner_user_id);
  if (v_state->>'grant_id') is distinct from p_grant_id::text or
     (v_state->>'terms_version') is distinct from p_terms_version then return 'denied'; end if;
  if v_state->>'state' = 'accepted' then
    if (v_state->>'confirmations')::boolean = p_confirmations
       and (v_state->>'reminder_24h')::boolean = p_reminder_24h
       and (v_state->>'reminder_2h')::boolean = p_reminder_2h then return 'already_accepted'; end if;
    return 'denied';
  end if;
  if (v_state->>'state') is distinct from 'offered'
     or public.us_sms_pilot_startable(p_studio_id,p_owner_user_id) is distinct from true then return 'denied'; end if;
  v_now := clock_timestamp();
  if (v_state->>'expires_at')::timestamptz <= v_now then return 'denied'; end if;
  insert into public.us_sms_pilot_events
    (grant_id, studio_id, owner_user_id, action, terms_version, confirmations, reminder_24h, reminder_2h, recorded_at)
  values (p_grant_id, p_studio_id, p_owner_user_id, 'accept', p_terms_version,
          p_confirmations, p_reminder_24h, p_reminder_2h, v_now);
  return 'accepted';
end;
$$;
revoke all on function public.accept_us_sms_pilot(uuid,uuid,uuid,text,boolean,boolean,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.accept_us_sms_pilot(uuid,uuid,uuid,text,boolean,boolean,boolean) to service_role;

create function public.withdraw_us_sms_pilot(p_studio_id uuid, p_owner_user_id uuid, p_grant_id uuid) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '5s' as $$
declare
  v_state jsonb;
begin
  if current_setting('transaction_isolation') <> 'read committed' or p_grant_id is null then return 'denied'; end if;
  perform pg_advisory_xact_lock(hashtextextended('us_texting_decisions', 0));
  v_state := public.read_us_sms_pilot(p_studio_id,p_owner_user_id);
  if (v_state->>'grant_id') is distinct from p_grant_id::text then return 'denied'; end if;
  if v_state->>'state' = 'revoked' then return 'revoked'; end if;
  if (v_state->>'state') not in ('offered','accepted') then return 'denied'; end if;
  insert into public.us_sms_pilot_events (grant_id, studio_id, owner_user_id, action)
  values (p_grant_id, p_studio_id, p_owner_user_id, 'withdraw');
  return 'revoked';
end;
$$;
revoke all on function public.withdraw_us_sms_pilot(uuid,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.withdraw_us_sms_pilot(uuid,uuid,uuid) to service_role;

create or replace function public.us_texting_entitlement(p_studio_id uuid, p_stage text, p_owner_user_id uuid)
returns text language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_offer public.us_sms_pilot_events%rowtype;
  v_accept public.us_sms_pilot_events%rowtype;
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

  -- An SMS-only receipt is never an answer to a billing agreement query.
  -- Existing subscriptions and agreement-backed sponsors with no such
  -- receipt keep the exact 0732 decisions below. A funded transition for
  -- this pilot needs separate reconciliation, never automatic conversion.
  if p_stage <> 'funding' and exists (
    select 1 from public.us_sms_pilot_events e where e.studio_id = p_studio_id and e.action = 'accept'
  ) then
    select e.* into strict v_accept from public.us_sms_pilot_events e
     where e.studio_id = p_studio_id and e.action = 'accept';
    select e.* into v_offer from public.us_sms_pilot_events e
     where e.grant_id = v_accept.grant_id and e.studio_id = p_studio_id
       and e.owner_user_id = v_accept.owner_user_id and e.terms_version = v_accept.terms_version and e.action = 'offer';
    if not found or v_offer.recorded_at > v_accept.recorded_at or v_accept.recorded_at > v_now
      then return 'unreadable'; end if;
    if exists (select 1 from public.us_sms_pilot_events e where e.grant_id = v_offer.grant_id
                   and e.action in ('withdraw','revoke')) then return 'sponsor_revoked'; end if;
    if v_offer.expires_at <= v_now then return 'sponsor_expired'; end if;
    if (p_owner_user_id is not null and p_owner_user_id <> v_accept.owner_user_id)
       or public.us_texting_verified_owner(p_studio_id,v_accept.owner_user_id) is distinct from true
    then return 'not_owner'; end if;
    if v_member is distinct from 'include'
       or not exists (select 1 from public.us_sms_pilot_events e
                      where e.grant_id = v_offer.grant_id and e.action = v_scope
                        and e.recorded_at >= v_accept.recorded_at and e.recorded_at <= v_now)
    then return 'out_of_scope'; end if;
    if exists (select 1 from public.hone_admin_subscriptions(p_studio_id))
       or exists (select 1 from public.hone_studio_agreements g where g.studio_id = p_studio_id)
       or exists (select 1 from public.us_texting_decisions d where d.studio_id = p_studio_id and d.scope = 'funding')
    then return 'billing_review'; end if;
    if exists (select 1 from public.studio_text_choices c where c.studio_id = p_studio_id)
       or exists (select 1 from public.studio_sms_senders s where s.studio_id = p_studio_id and s.status = 'released')
       or exists (select 1 from public.studio_number_purchases b where b.studio_id = p_studio_id and (
           b.allowed_at < v_accept.recorded_at or b.claim_key is distinct from v_sender.provisioning_claim_key
           or b.account_sid is distinct from v_account.account_sid))
    then return 'account_stopped'; end if;
    if p_stage in ('filing','correction','status','launch','send') and not exists (
      select 1 from public.studio_number_purchases b join public.us_texting_number_orders o on o.claim_key = b.claim_key
       where b.studio_id = p_studio_id and b.account_sid = v_account.account_sid
         and b.claim_key = v_sender.provisioning_claim_key and b.allowed_at >= v_accept.recorded_at
         and o.outcome = 'bound' and o.ordered_at >= v_accept.recorded_at
    ) then return 'account_stopped'; end if;
    if v_offer.expires_at <= clock_timestamp() then return 'sponsor_expired'; end if;
    return 'sponsored';
  end if;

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

create function public.reserve_scoped_studio_texts(p_account_sid text, p_parts integer, p_purpose text)
returns table (studio_id uuid, decision text, reached text[])
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_accept public.us_sms_pilot_events%rowtype;
  v_offer public.us_sms_pilot_events%rowtype;
  v_used bigint;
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
    -- A pilot text needs an explicit appointment purpose, an affirmative
    -- owner receipt AND the corresponding setting still on at reservation.
    -- In particular, legacy applications and all waitlist/change requests
    -- pass no authorized purpose and receive no spending authority here.
    select x.* into v_accept from public.us_sms_pilot_events x
     where x.studio_id = v_studio and x.action = 'accept';
    if found then
      if not v_managed or v_state.studio_id is distinct from v_studio then
        return query select v_state.studio_id, 'not_on'::text, v_state.reached;
        return;
      end if;
      perform 1 from public.studios s where s.id = v_studio and case p_purpose
        when 'appointment_confirmation' then v_accept.confirmations and s.send_confirmation_sms
        when 'appointment_reminder_24h' then v_accept.reminder_24h and s.send_24h_sms_reminders
        when 'appointment_reminder_2h' then v_accept.reminder_2h and s.send_2h_sms_reminders
        else false end for share;
      if not found then
        return query select v_state.studio_id, 'not_on'::text, v_state.reached;
        return;
      end if;
      -- Re-read after the last wait. The shared decision lock serializes
      -- withdrawal and the budget lock serializes all grant reservations.
      select x.* into strict v_offer from public.us_sms_pilot_events x
       where x.grant_id = v_accept.grant_id and x.action = 'offer';
      select coalesce(sum(x.parts),0) into v_used from public.us_sms_pilot_events x
       where x.grant_id = v_accept.grant_id and x.action = 'reserve';
      if v_used + p_parts > v_offer.max_parts
         or public.us_texting_entitlement(v_studio,'send',null) is distinct from 'sponsored'
         or v_offer.expires_at <= clock_timestamp() then
        return query select v_state.studio_id, 'not_on'::text, v_state.reached;
        return;
      end if;
      insert into public.us_sms_pilot_events(grant_id,studio_id,owner_user_id,action,purpose,parts)
      values (v_accept.grant_id,v_studio,v_accept.owner_user_id,'reserve',p_purpose,p_parts);
    end if;
    insert into public.studio_texting_days as d (account_sid, day, parts)
    values (p_account_sid, (now() at time zone 'UTC')::date, p_parts)
    on conflict (account_sid, day) do update set parts = d.parts + excluded.parts;
  end if;
  return query select v_state.studio_id, v_state.decision, v_state.reached;
end;
$$;
revoke all on function public.reserve_scoped_studio_texts(text,integer,text)
  from public, anon, authenticated, service_role;
grant execute on function public.reserve_scoped_studio_texts(text,integer,text) to service_role;

-- A final veto after reservation and other dispatch work. It grants no
-- reservation, never refunds one, and does not price the same parts twice.
-- The reservation is already included if it exactly reached a daily,
-- monthly or lifetime ceiling. A hold here must never use another route.
create function public.scoped_studio_text_still_permitted(p_account_sid text, p_purpose text)
returns boolean language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_studio uuid;
  v_accept public.us_sms_pilot_events%rowtype;
  v_managed boolean;
begin
  if p_account_sid is null or p_purpose is null or p_purpose not in
    ('appointment_confirmation','appointment_reminder_24h','appointment_reminder_2h')
  then return false; end if;
  select a.studio_id into v_studio from public.studio_twilio_accounts a
   where a.account_sid = p_account_sid and a.state = 'active'
     and a.inbound_unchecked_at is null and a.inbound_lease_until is null;
  if not found or public.studio_sms_paused(v_studio) is distinct from false then return false; end if;
  select exists (select 1 from public.us_texting_decisions)
     and not exists (select 1 from public.studio_payment_jurisdictions j
                      where j.studio_id = v_studio and j.payment_country = 'CA' and j.payment_currency = 'cad')
    into v_managed;
  if v_managed and not exists (
    select 1 from public.studio_sms_senders s
      join public.resolve_approved_studio_sms_sender(v_studio) r
        on r.messaging_service_sid = s.messaging_service_sid and r.phone_number = s.phone_number
      join public.studio_sms_sender_registrations f
        on f.studio_id = s.studio_id and f.sender_id = s.id and f.phone_number = s.phone_number
     where s.studio_id = v_studio and s.status = 'active' and s.account_sid = p_account_sid
       and s.account_owner = 'hone' and s.account_country = 'US'
       and f.kind = 'toll_free_verification' and f.status = 'approved'
  ) then return false; end if;
  select e.* into v_accept from public.us_sms_pilot_events e
   where e.studio_id = v_studio and e.action = 'accept';
  if not found then return true; end if;
  return v_managed and exists (
    select 1 from public.studios s where s.id = v_studio and case p_purpose
      when 'appointment_confirmation' then v_accept.confirmations and s.send_confirmation_sms
      when 'appointment_reminder_24h' then v_accept.reminder_24h and s.send_24h_sms_reminders
      when 'appointment_reminder_2h' then v_accept.reminder_2h and s.send_2h_sms_reminders
      else false end
  ) and exists (
    select 1 from public.us_sms_pilot_events x
     where x.grant_id = v_accept.grant_id and x.action = 'reserve' and x.purpose = p_purpose
  ) and public.us_texting_entitlement(v_studio,'send',null) is not distinct from 'sponsored';
end;
$$;
revoke all on function public.scoped_studio_text_still_permitted(text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.scoped_studio_text_still_permitted(text,text) to service_role;

-- The application still decides permission. This additional check can only veto
-- a handoff, including a STOP that commits while we wait for the appointment.
-- Sender comparisons use the existing appointment-bound digest convention.
create function public.begin_appointment_reminder_handoff(
  p_appointment_id uuid, p_channel text, p_kind text, p_generation bigint, p_claim_token timestamptz,
  p_starts_at timestamptz, p_studio_id uuid, p_client_id uuid, p_destination_digest text, p_timezone text,
  p_intake_only boolean, p_sender_digest text, p_shared_digest text, p_phone_hashes jsonb, p_key_ids text[]
) returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_destination text;
  v_allowed boolean;
  v_pilot boolean;
  v_phone text;
  v_stamp timestamptz;
  v_facts jsonb;
  v_keyword jsonb;
  v_pair text;
  v_restart timestamptz;
  v_prefix text := p_appointment_id::text || chr(10);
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
  -- 0740 never puts another asynchronous request after this handoff. An
  -- accepted pilot must still be entitled after any waits for the claim,
  -- including a matching reservation made since this claim was taken.
  v_pilot := p_channel = 'sms' and exists (
    select 1 from public.us_sms_pilot_events e where e.studio_id = p_studio_id and e.action = 'accept'
  );
  if v_pilot then
    perform pg_advisory_xact_lock_shared(hashtextextended('us_texting_decisions', 0));
    perform public.hone_lock_studio_plan(p_studio_id);
    perform pg_advisory_xact_lock_shared(hashtextextended('studio_sms_pause:' || p_studio_id::text, 0));
  end if;
  if p_channel = 'sms' then
    if current_setting('transaction_isolation') <> 'read committed' then return false; end if;
    perform 1 from public.appointment_reminder_deliveries d
     where d.appointment_id=p_appointment_id and d.studio_id=p_studio_id and d.channel=p_channel and d.kind=p_kind
       and d.generation=p_generation and d.starts_at=p_starts_at and d.claim_token=p_claim_token and d.state='prepared'
     for update;
    if not found then return false; end if;
    select c.sms_phone into v_phone from public.clients c
     where c.id=p_client_id and c.studio_id=p_studio_id and c.archived_at is null;
    if v_phone is null or encode(sha256(convert_to(v_prefix || v_phone,'UTF8')),'hex') <> p_destination_digest
      then return false; end if;
    -- Same lock as 0423 and 0738. Take it after the claim and funding waits.
    -- Read committed gives each subsequent statement a new snapshot.
    perform pg_advisory_xact_lock(hashtextextended('sms_keyword:' || v_phone, 0));
  end if;
  select case when p_channel='email' then coalesce(c.email,c.pending_email) else c.sms_phone end,
         case when p_channel='sms' then not p_intake_only and c.sms_consent_at is not null
                   and (c.sms_opted_out_at is null or c.sms_opt_out_source='twilio_stop')
                   and (case when p_kind='reminder_24h' then s.send_24h_sms_reminders else s.send_2h_sms_reminders end)
              when p_intake_only then s.send_intake_reminders is not false
              when p_kind='reminder_24h' then s.send_24h_reminders else s.send_2h_reminders end,
         c.sms_opted_out_at
    into v_destination,v_allowed,v_stamp
    from public.clients c join public.studios s on s.id=c.studio_id
   where c.id=p_client_id and s.id=p_studio_id and c.archived_at is null and s.timezone is not distinct from p_timezone;
  if v_allowed is not true or nullif(v_destination,'') is null
     or encode(sha256(convert_to(p_appointment_id::text||chr(10)||v_destination,'UTF8')),'hex') <> p_destination_digest then
    return false;
  end if;
  if p_channel='sms' then
    if v_destination is distinct from v_phone or p_starts_at <= clock_timestamp()
       or public.studio_sms_paused(p_studio_id) is not false
      then return false; end if;
    if p_sender_digest is null then
      -- 0507 workers have already checked earlier history with the sender and
      -- keyring. They cannot explain a new opaque STOP, even on a repeated
      -- stamp. Hold just the overlapping attempt. Never admit an old pilot call.
      if v_pilot or p_shared_digest is not null or p_phone_hashes is not null or p_key_ids is not null
         or v_stamp >= p_claim_token
         or exists (select 1 from public.sms_keyword_events k
                     where k.kind='stop' and k.occurred_at >= p_claim_token
                       and (k.phone_e164 = v_phone or k.phone_hash is not null))
         or exists (select 1 from public.sms_stop_holds h
                     where (h.client_id = p_client_id or h.created_at >= p_claim_token or h.held_at >= p_claim_token)
                       and not exists (select 1 from public.sms_keyword_events k
                                        where k.message_sid=h.message_sid and k.kind='stop'))
      then return false; end if;
    else
      if p_sender_digest !~ '^[0-9a-f]{64}$' or p_shared_digest is null
         or (p_shared_digest not in ('unknown','over') and p_shared_digest !~ '^[0-9a-f]{64}$')
         or (p_phone_hashes is null) <> (p_key_ids is null)
         or (p_phone_hashes is not null and (
              cardinality(p_key_ids) < 1 or array_position(p_key_ids,null) is not null
              or (select count(*) from public.sms_phone_hash_set(p_phone_hashes)) <> cardinality(p_key_ids)
              or (select count(distinct h.h_key_id) from public.sms_phone_hash_set(p_phone_hashes) h
                   where h.h_key_id = any(p_key_ids)) <> cardinality(p_key_ids)))
      then return false; end if;
      v_facts := public.sms_send_permission_facts(p_studio_id, v_phone, v_stamp, p_phone_hashes, p_key_ids);
      if v_facts->>'phone' is distinct from v_phone or v_facts->'keyring_gap' is distinct from 'false'::jsonb
         or v_facts->'withdrawn' is distinct from 'false'::jsonb
         or jsonb_typeof(v_facts->'keywords') is distinct from 'array'
         or (v_stamp is not null and v_facts->'stamp_explained' is distinct from 'true'::jsonb)
      then return false; end if;

      -- Mirror stopBlocks. A shared restart may explain only a proven copy
      -- from that same shared number. Compare at the application's precision.
      if p_sender_digest = p_shared_digest then
        select date_trunc('milliseconds',(e->>'last_start_at')::timestamptz) into v_restart
          from jsonb_array_elements(v_facts->'keywords') e
         where encode(sha256(convert_to(v_prefix || (e->>'sender'),'UTF8')),'hex') = p_sender_digest
           and e->'stop_stands' = 'false'::jsonb
           and date_trunc('milliseconds',(e->>'last_start_at')::timestamptz) >
               date_trunc('milliseconds',(e->>'last_stop_at')::timestamptz);
      end if;
      for v_keyword in select value from jsonb_array_elements(v_facts->'keywords') loop
        if v_keyword->'stop_stands' = 'false'::jsonb then continue; end if;
        if v_keyword->'stop_stands' is distinct from 'true'::jsonb
           or coalesce(v_keyword->>'sender','') !~ '^\+[1-9][0-9]{7,14}$'
           or v_keyword->>'last_stop_at' is null or p_shared_digest = 'unknown'
        then return false; end if;
        v_pair := encode(sha256(convert_to(v_prefix || (v_keyword->>'sender'),'UTF8')),'hex');
        if v_pair = p_sender_digest or v_pair = p_shared_digest then return false; end if;
        if p_sender_digest = p_shared_digest and (
          v_restart is null or v_restart <= date_trunc('milliseconds',(v_keyword->>'last_stop_at')::timestamptz)
          or encode(sha256(convert_to(v_prefix || (v_keyword->>'standing_stops_copied_from'),'UTF8')),'hex')
             is distinct from p_shared_digest
        ) then return false; end if;
      end loop;
    end if;
  end if;
  -- Compatibility: 0466 is optional on predecessors. A present preference can only restrict a send.
  if to_regclass('public.client_reminder_preferences') is not null then
    if exists (select 1 from public.client_reminder_preferences p where p.studio_id=p_studio_id and p.client_id=p_client_id
                 and p.reminder=p_channel||'_'||substr(p_kind,10) and p.enabled is not true) then return false; end if;
  end if;
  if v_pilot then
    if not exists (
      select 1 from public.us_sms_pilot_events e
       where e.studio_id=p_studio_id and e.action='reserve' and e.purpose='appointment_' || p_kind
         and e.recorded_at>=p_claim_token
    ) or not exists (
      select 1 from public.studio_twilio_accounts sa
       join public.studio_sms_senders sn on sn.studio_id=sa.studio_id and sn.account_sid=sa.account_sid
         and sn.status='active' and encode(sha256(convert_to(v_prefix || sn.phone_number,'UTF8')),'hex') = p_sender_digest
       where sa.studio_id=p_studio_id
         and public.scoped_studio_text_still_permitted(sa.account_sid,'appointment_' || p_kind) is true
    ) then return false; end if;
  end if;
  update public.appointment_reminder_deliveries d set state='pending', updated_at=clock_timestamp()
   where d.appointment_id=p_appointment_id and d.studio_id=p_studio_id and d.channel=p_channel and d.kind=p_kind
     and d.generation=p_generation and d.starts_at=p_starts_at and d.claim_token=p_claim_token and d.state='prepared';
  return found;
end $$;
revoke all on function public.begin_appointment_reminder_handoff(uuid,text,text,bigint,timestamptz,timestamptz,uuid,uuid,text,text,boolean,text,text,jsonb,text[])
  from public, anon, authenticated, service_role;
grant execute on function public.begin_appointment_reminder_handoff(uuid,text,text,bigint,timestamptz,timestamptz,uuid,uuid,text,text,boolean,text,text,jsonb,text[])
  to service_role;

-- Keep the 0507 email call and allow existing workers to drain in place.
create or replace function public.begin_appointment_reminder_handoff(
  p_appointment_id uuid, p_channel text, p_kind text, p_generation bigint, p_claim_token timestamptz,
  p_starts_at timestamptz, p_studio_id uuid, p_client_id uuid, p_destination_digest text, p_timezone text,
  p_intake_only boolean
) returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  return public.begin_appointment_reminder_handoff(
    p_appointment_id,p_channel,p_kind,p_generation,p_claim_token,p_starts_at,
    p_studio_id,p_client_id,p_destination_digest,p_timezone,p_intake_only,null,null,null,null);
end $$;

create or replace function public.reserve_studio_texts(p_account_sid text, p_parts integer)
returns table (studio_id uuid, decision text, reached text[])
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  return query select * from public.reserve_scoped_studio_texts(p_account_sid,p_parts,null::text);
end;
$$;

do $$
declare
  who text;
  fn text;
begin
  if exists (select 1 from public.us_sms_pilot_events)
     or not exists (select 1 from pg_class where oid='public.us_sms_pilot_events'::regclass
                    and relrowsecurity and relforcerowsecurity)
     or exists (select 1 from pg_policy where polrelid='public.us_sms_pilot_events'::regclass)
     or not exists (select 1 from pg_trigger where tgrelid='public.us_sms_pilot_events'::regclass
                    and tgname='us_sms_pilot_immutable' and tgenabled='O')
    then raise exception '0740: unexpected journal'; end if;
  foreach who in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(who,'public.us_sms_pilot_events','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       or has_any_column_privilege(who,'public.us_sms_pilot_events','SELECT,INSERT,UPDATE,REFERENCES')
       or has_function_privilege(who,'public.record_us_sms_pilot(text,uuid,uuid,uuid,text,timestamptz,integer)','execute')
       or has_function_privilege(who,'public.us_sms_pilot_immutable()','execute')
       or has_function_privilege(who,'public.us_sms_pilot_startable(uuid,uuid)','execute')
       or has_function_privilege(who,'public.studio_text_choice_open(uuid)','execute')
       or has_function_privilege(who,'public.switch_on_chosen_texts()','execute')
       or has_table_privilege(who,'public.studio_text_choices','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       or has_any_column_privilege(who,'public.studio_text_choices','SELECT,INSERT,UPDATE,REFERENCES')
    then raise exception '0740: pilot administration exposed to %', who; end if;
    foreach fn in array array[
      'public.us_texting_entitlement(uuid,text,uuid)', 'public.reserve_studio_texts(text,integer)',
      'public.begin_appointment_reminder_handoff(uuid,text,text,bigint,timestamptz,timestamptz,uuid,uuid,text,text,boolean)',
      'public.begin_appointment_reminder_handoff(uuid,text,text,bigint,timestamptz,timestamptz,uuid,uuid,text,text,boolean,text,text,jsonb,text[])',
      'public.scoped_studio_text_still_permitted(text,text)',
      'public.reserve_scoped_studio_texts(text,integer,text)', 'public.read_us_sms_pilot(uuid,uuid)',
      'public.accept_us_sms_pilot(uuid,uuid,uuid,text,boolean,boolean,boolean)',
      'public.withdraw_us_sms_pilot(uuid,uuid,uuid)',
      'public.studio_text_choice(uuid)', 'public.choose_studio_texts(uuid,boolean,boolean,boolean)'
    ] loop
      if has_function_privilege(who,fn,'execute') is distinct from (who='service_role')
        then raise exception '0740: unexpected execute on % for %', fn, who; end if;
    end loop;
  end loop;
end;
$$;

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.studio_text_choice_open(uuid)'))
       is distinct from 'c16a57c15fe2156c20dd143c0fb07bad' then raise exception '0740: unexpected studio_text_choice_open definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.begin_appointment_reminder_handoff(uuid,text,text,bigint,timestamptz,timestamptz,uuid,uuid,text,text,boolean)'))
       is distinct from '2df3126c3e751d150f7e0291566c164c' then raise exception '0740: unexpected begin_appointment_reminder_handoff definition'; end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.begin_appointment_reminder_handoff(uuid,text,text,bigint,timestamptz,timestamptz,uuid,uuid,text,text,boolean,text,text,jsonb,text[])'))
       is distinct from '6bbe1246ecd67b2d3ecdf7f03eb80fff' then raise exception '0740: unexpected SMS handoff definition'; end if;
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
commit;
