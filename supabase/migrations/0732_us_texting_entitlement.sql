-- 0732: US toll-free enrollment and sponsored coverage. Private proposal.
-- ORDER: apply this BEFORE the application change ships
-- Requires 0191, 0427, 0429, 0576, 0599..0605, 0650, 0660, 0663, 0722 and 0723.
-- The empty journal explicitly means the previous pilot. No opening, funding,
-- invoice change, automatic invitation, provider request or message in this file.
begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.claim_studio_sms_provisioning(uuid,uuid,text,text,text)')) is distinct from '9fd479aa53b9ac84c672765aae218edf' then
    raise exception '0732: unexpected claim_studio_sms_provisioning definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.record_studio_sms_sender_owner_consent(uuid,uuid,text,text,text,boolean,boolean,text,text,text)')) is distinct from 'fa9a21461a1dec872106a7f3e707d8a5' then
    raise exception '0732: unexpected record_studio_sms_sender_owner_consent definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.activate_verified_studio_sms_sender(uuid,uuid,text)')) is distinct from 'db23923b8074cec3f82e6006a6a907d9' then
    raise exception '0732: unexpected activate_verified_studio_sms_sender definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.studio_own_number_plan(uuid)')) is distinct from 'd7306698de87b21856c275972ae8f3d0' then
    raise exception '0732: unexpected studio_own_number_plan definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.allow_studio_number_purchase(uuid,text,integer,boolean)')) is distinct from '966c2ffade708bed8b59aff6d550117f' then
    raise exception '0732: unexpected allow_studio_number_purchase definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.reserve_studio_texts(text,integer)')) is distinct from '08e45df59d3c0de32c3ae4b1ead10af9' then
    raise exception '0732: unexpected reserve_studio_texts definition' using errcode = '23514';
  end if;
end;
$$;

-- One append-only operational ledger. A mode scopes access, it never funds a
-- purchase. Exclusions also apply in all mode. No phone, customer, email,
-- message or provider credential belongs here. A decision outlives a studio.
create table public.us_texting_decisions (
  revision bigint primary key check (revision > 0),
  decision_id uuid unique not null,
  recorded_at timestamptz not null default clock_timestamp(),
  db_actor name not null default current_user,
  db_session name not null default session_user,
  operator_ref text not null check (operator_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{2,79}$'),
  scope text not null,
  action text not null,
  studio_id uuid,
  owner_user_id uuid,
  agreement_id uuid,
  expires_at timestamptz,
  constraint us_texting_decisions_scope check (
    (scope = 'mode' and studio_id is null and action in ('off','pilot','all'))
    or (scope in ('provision','filing','launch') and studio_id is null
        and action in (scope || '_off', scope || '_pilot', scope || '_all'))
    or (scope = 'membership' and studio_id is not null and action in ('include','exclude'))
    or (scope = 'funding' and studio_id is not null and action in ('sponsor','revoke'))
  ),
  constraint us_texting_decisions_term check (
    case when action = 'sponsor' then owner_user_id is not null and agreement_id is not null
      and expires_at is not null and isfinite(expires_at) and expires_at > recorded_at
    else owner_user_id is null and agreement_id is null and expires_at is null end
  )
);
create index us_texting_decisions_latest on public.us_texting_decisions (scope, studio_id, revision desc);
alter table public.us_texting_decisions enable row level security;
alter table public.us_texting_decisions force row level security;
revoke all on public.us_texting_decisions from public, anon, authenticated, service_role;
comment on table public.us_texting_decisions is
  'US only. Ordered mode, studio membership and separate, expiring operator approvals. Latest record per scope and studio wins. Never client SMS consent or payment evidence.';

create function public.us_texting_decisions_immutable()
returns trigger language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  raise exception 'us_texting_decisions is append-only' using errcode = '23514';
end;
$$;
revoke all on function public.us_texting_decisions_immutable() from public, anon, authenticated, service_role;
create trigger us_texting_decisions_immutable before update or delete or truncate on public.us_texting_decisions
  for each statement execute function public.us_texting_decisions_immutable();

-- 0601's linked, verified owner test. Only a background send omits the
-- requesting user. Even then an active verified owner is required.
create function public.us_texting_verified_owner(p_studio uuid, p_user uuid)
returns boolean language sql stable set search_path = pg_catalog, pg_temp as $$
  select exists (
    select 1 from public.practitioners p join auth.users u on u.id = p.user_id
     where p.studio_id = p_studio and p.role = 'owner' and p.active
       and (p_user is null or p.user_id = p_user)
       and u.email is not null and u.email_confirmed_at is not null and u.deleted_at is null
       and (u.banned_until is null or u.banned_until <= clock_timestamp())
       and (exists (select 1 from auth.identities i where i.user_id = u.id
              and lower(i.identity_data->>'email') = lower(u.email) and i.identity_data->>'email_verified' = 'true')
         or exists (select 1 from auth.sessions s join auth.mfa_amr_claims c on c.session_id = s.id
             where s.user_id = u.id and c.authentication_method in ('otp','magiclink','oauth','invite','email/signup','recovery','email_change')))
  );
$$;
revoke all on function public.us_texting_verified_owner(uuid,uuid) from public, anon, authenticated, service_role;

-- Eligibility only. The provider switches, owner acknowledgment, lease,
-- approval, message choices, per-purpose consent, STOP and cost checks still apply.
create function public.us_texting_entitlement(p_studio_id uuid, p_stage text, p_owner_user_id uuid)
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
revoke all on function public.us_texting_entitlement(uuid,text,uuid) from public, anon, authenticated, service_role;
grant execute on function public.us_texting_entitlement(uuid,text,uuid) to service_role;


-- DB operator only, like the account controls in 0650. The database role
-- authorizes a decision. The operator reference and unique external decision
-- number are audit evidence, never authority supplied by the app. No API role,
-- including the service role, can grant, widen or revoke access.
create function public.record_us_texting_decision(
  p_expected_revision bigint, p_action text, p_decision uuid, p_studio_id uuid, p_actor text,
  p_owner_user_id uuid, p_agreement_id uuid, p_expires_at timestamptz
) returns bigint language plpgsql security invoker set search_path = pg_catalog, pg_temp set lock_timeout = '5s' as $$
declare
  v_scope text;
  v_revision bigint;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'use read committed for operational decisions' using errcode = '25000';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('us_texting_decisions', 0));
  select coalesce(max(d.revision), 0) into v_revision from public.us_texting_decisions d;
  if v_revision is distinct from p_expected_revision then
    raise exception 'read the latest decision before changing access' using errcode = '40001';
  end if;
  v_scope := case when p_action in ('pilot','all','off') then 'mode'
                  when p_action in ('provision_pilot','provision_all','provision_off') then 'provision'
                  when p_action in ('filing_pilot','filing_all','filing_off') then 'filing'
                  when p_action in ('launch_pilot','launch_all','launch_off') then 'launch'
                  when p_action in ('include','exclude') then 'membership'
                  when p_action in ('sponsor','revoke') then 'funding' end;
  if v_scope is null or (v_scope <> 'mode' and v_revision = 0)
     or p_decision is null or p_decision = '00000000-0000-0000-0000-000000000000'::uuid
     or p_actor is null or p_actor !~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{2,79}$'
  then raise exception 'invalid decision' using errcode = '23514'; end if;
  if p_action in ('include','sponsor') and not exists (
    select 1 from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id
       and j.payment_country = 'US' and j.payment_currency = 'usd'
  ) then raise exception 'requires a verified US studio' using errcode = '23514'; end if;
  if p_action = 'sponsor' then
    perform public.hone_lock_studio_plan(p_studio_id);
    perform 1 from public.hone_studio_agreements g
      where g.id = p_agreement_id and g.studio_id = p_studio_id and g.accepted_by = p_owner_user_id
        and g.state = 'accepted' for share;
    if not found then raise exception 'no matching agreement' using errcode = '23514'; end if;
  end if;
  insert into public.us_texting_decisions
    (revision, decision_id, operator_ref, scope, action, studio_id, owner_user_id, agreement_id, expires_at)
  values (v_revision + 1, p_decision, p_actor, v_scope, p_action, p_studio_id, p_owner_user_id, p_agreement_id, p_expires_at);
  -- The new record is visible to the next statement. Reject the entire command
  -- unless the very same enrollment rule accepts the named studio and owner now.
  if p_action = 'sponsor' and public.us_texting_entitlement(p_studio_id, 'funding', p_owner_user_id) is distinct from 'sponsored'
  then raise exception 'sponsorship cannot be used' using errcode = '23514'; end if;
  return v_revision + 1;
end;
$$;
revoke all on function public.record_us_texting_decision(bigint,text,uuid,uuid,text,uuid,uuid,timestamptz)
  from public, anon, authenticated, service_role;

create or replace function public.studio_own_number_plan(p_studio_id uuid)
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
  -- 0732 only takes over the cost of a Hone-owned US number. Preserve
  -- Canadian, legacy and unconfigured paths, including no_number.
  if exists (select 1 from public.us_texting_decisions)
     and exists (select 1 from public.studio_sms_senders s where s.studio_id = p_studio_id
                 and s.account_owner = 'hone' and s.status <> 'released' and s.account_country is distinct from 'CA')
  then
    if public.us_texting_entitlement(p_studio_id, 'send', null) in ('paid','sponsored') then return 'runs'; end if;
    return 'no_plan';
  end if;
  if public.studio_has_running_plan(p_studio_id) then
    return 'runs';
  end if;
  return 'no_plan';
end;
$$;

-- Each managed reservation authorizes one handoff in exactly one lease.
-- A pending row also covers a crash before the reply. A previous 0723 record
-- without a handoff receipt is equally uncertain. Keep its ownership and
-- quota record. The original, separately reversible 0723 history is unchanged.
create table public.us_texting_number_orders (
  claim_key text not null check (claim_key ~ '^hone-sms-[0-9a-f]{32}$'),
  lease_generation integer not null check (lease_generation > 0),
  ordered_at timestamptz not null default clock_timestamp(),
  outcome text not null default 'pending',
  settled_at timestamptz,
  http_status integer,
  refusal_code integer,
  primary key (claim_key,lease_generation),
  constraint us_texting_number_order_outcome check (
    (outcome='pending' and settled_at is null and http_status is null and refusal_code is null)
    or (outcome='bound' and settled_at is not null and http_status is null and refusal_code is null)
    or (outcome='refused' and settled_at is not null and http_status is not null
      and http_status in (400,402,403,404) and refusal_code is not null and refusal_code between 10000 and 99999)
  )
);
alter table public.us_texting_number_orders enable row level security;
alter table public.us_texting_number_orders force row level security;
revoke all on table public.us_texting_number_orders from public, anon, authenticated, service_role;
comment on table public.us_texting_number_orders is
  'US only. Generation-fenced handoff receipts keyed by the immutable 0723 claim. No numbers, identities, provider payloads or credentials.';

-- Only the caller holding this generation may settle the just-refused order.
-- A lease takeover, parse error or lost callback leaves the reservation held.
create function public.record_us_number_purchase_refusal(
  p_studio_id uuid, p_claim_key text, p_lease_generation integer, p_http_status integer, p_refusal_code integer
) returns boolean language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
begin
  if p_http_status is null or p_http_status not in (400,402,403,404)
     or p_refusal_code is null or p_refusal_code not between 10000 and 99999 then return false; end if;
  perform 1 from public.studio_sms_senders s join public.studio_number_purchases p
    on p.claim_key=s.provisioning_claim_key and p.studio_id=s.studio_id and p.account_sid=s.account_sid
   where s.studio_id=p_studio_id and s.provisioning_claim_key=p_claim_key
     and s.provisioning_lease_generation=p_lease_generation and s.status='provisioning'
     and s.provisioning_claim_at > clock_timestamp()-public.studio_sms_lease_window()
     and s.account_owner='hone' and s.account_country='US' and s.country='US' and s.phone_number_sid is null
   for share of s;
  if not found then return false; end if;
  update public.us_texting_number_orders set outcome='refused', settled_at=clock_timestamp(),
     http_status=p_http_status, refusal_code=p_refusal_code
   where claim_key=p_claim_key and lease_generation=p_lease_generation and outcome='pending';
  return found;
end;
$$;
revoke all on function public.record_us_number_purchase_refusal(uuid,text,integer,integer,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.record_us_number_purchase_refusal(uuid,text,integer,integer,integer) to service_role;

-- 0226 can release through an older application. No empty inventory or
-- application error code is proof that a reserved purchase did not happen.
create function public.guard_us_number_purchase_binding()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  latest public.us_texting_number_orders%rowtype;
begin
  if not exists (select 1 from public.us_texting_decisions) then return new; end if;
  if old.account_owner is distinct from 'hone' or old.account_country is distinct from 'US'
     or old.phone_number_sid is not null or old.provisioning_claim_key is null then return new; end if;
  if new.phone_number_sid is null and new.status not in ('releasing','released') then return new; end if;
  select o.* into latest from public.us_texting_number_orders o
    where o.claim_key=old.provisioning_claim_key order by o.lease_generation desc limit 1 for update;
  if new.status in ('releasing','released') then
    if latest.outcome is distinct from 'refused' and (latest.claim_key is not null or exists (
      select 1 from public.studio_number_purchases p where p.claim_key=old.provisioning_claim_key
    )) then
      raise exception 'US order needs reconciliation before release' using errcode='23514';
    end if;
    return new;
  end if;
  if new.phone_number is null or new.phone_number is distinct from old.claimed_phone_number
     or latest.outcome='refused' or latest.lease_generation > old.provisioning_lease_generation then
    raise exception 'US order does not match the claimed number' using errcode='23514';
  end if;
  if latest.outcome='pending' then
    update public.us_texting_number_orders set outcome='bound',settled_at=clock_timestamp()
      where claim_key=latest.claim_key and lease_generation=latest.lease_generation;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_us_number_purchase_binding() from public, anon, authenticated, service_role;
create trigger guard_us_number_purchase_binding before update of phone_number_sid, status
  on public.studio_sms_senders for each row execute function public.guard_us_number_purchase_binding();

create or replace function public.allow_studio_number_purchase(p_studio_id uuid, p_claim_key text, p_lease_generation integer, p_needs_no_plan boolean)
returns table (answer text, bought_today integer, held_now integer)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_set     public.texting_limit_settings%rowtype;
  v_account text;
  v_country text;
  v_owner uuid;
  v_managed boolean;
  v_prior public.us_texting_number_orders%rowtype;
  v_cutoff timestamptz;
  v_today   integer;
  v_held    integer;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'use read committed for number reservations' using errcode = '25000';
  end if;
  select s.* into strict v_set from public.texting_limit_settings s for update;

  perform pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended('us_texting_decisions', 0));
  -- Resolve the country from the claim's immutable owning account. A country
  -- mismatch must never turn a US purchase into an unrestricted legacy retry.
  select s.account_sid, s.account_country into v_account, v_country
    from public.studio_sms_senders s
   where s.studio_id = p_studio_id and s.provisioning_claim_key = p_claim_key and s.provisioning_lease_generation = p_lease_generation
     and s.status = 'provisioning' and s.phone_number_sid is null and s.account_owner = 'hone';
  if not found then
    return query select 'lease_lost'::text, null::integer, null::integer;
    return;
  end if;

  select exists (select 1 from public.us_texting_decisions) and
         (v_country is distinct from 'CA' or not exists (select 1 from public.studio_payment_jurisdictions j
           where j.studio_id = p_studio_id and j.payment_country = 'CA' and j.payment_currency = 'cad'))
    into v_managed;
  if v_managed then
    -- Do not trust the old exception boolean. Re-check the lease, payer,
    -- owner, account and acknowledgment even for a previously counted key.
    perform 1 from public.studio_twilio_accounts a
     where a.studio_id = p_studio_id and a.account_sid = v_account and a.state = 'active' for share;
    if not found then
      return query select 'lease_lost'::text, null::integer, null::integer;
      return;
    end if;
    perform public.hone_lock_studio_plan(p_studio_id);
    perform pg_advisory_xact_lock_shared(hashtextextended('studio_sms_pause:' || p_studio_id::text, 0));
    select p.user_id into v_owner from public.studio_sms_senders s
      join public.practitioners p on p.studio_id = s.studio_id and p.id = s.provisioning_claim_by_practitioner_id
     where s.studio_id = p_studio_id and s.provisioning_claim_key = p_claim_key
       and s.provisioning_lease_generation = p_lease_generation
       and s.provisioning_claim_at > clock_timestamp() - public.studio_sms_lease_window()
       and s.account_sid = v_account and s.account_owner = 'hone' and s.account_country = 'US' and s.country = 'US'
       and s.status = 'provisioning' and s.phone_number_sid is null
       and s.claimed_phone_number ~ '^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$'
       and p.active and p.role = 'owner' and p.user_id is not null
     for share of s, p;
    if not found or exists (select 1 from public.studio_number_purchases b where b.claim_key = p_claim_key
                           and (b.studio_id is distinct from p_studio_id or b.account_sid is distinct from v_account)) then
      return query select 'lease_lost'::text, null::integer, null::integer;
      return;
    end if;
    if not exists (
      select 1 from public.studio_sms_identities i join public.studio_sms_sender_owner_consents c
        on c.id = i.consent_id and c.studio_id = i.studio_id
       where i.studio_id = p_studio_id and i.sms_help_contact_confirmed_by = v_owner and c.owner_user_id = v_owner
         and c.action = 'select' and c.consent_version = 'sms_sender_owner_consent_v12'
         and c.accepted_test_text and c.accepted_clients_opt_in
    ) or coalesce(public.us_texting_entitlement(p_studio_id, 'purchase', v_owner), '') not in ('paid','sponsored') then
      return query select 'no_plan'::text, null::integer, null::integer;
      return;
    end if;
  elsif p_needs_no_plan is distinct from true and not exists (
    select 1 from public.hone_admin_subscriptions(p_studio_id) x
     where x.status in ('active', 'canceling') and (x.cancel_at is null or x.cancel_at > clock_timestamp())
  ) then
    return query select 'no_plan'::text, null::integer, null::integer;
    return;
  end if;

  v_cutoff := clock_timestamp() - interval '24 hours';
  select count(*) filter (where greatest(b.allowed_at, last_order.ordered_at) > v_cutoff),
         count(*) filter (where s.status is distinct from 'released')
    into v_today, v_held
    from public.studio_number_purchases b
    left join lateral (select o.ordered_at from public.us_texting_number_orders o
      where o.claim_key=b.claim_key order by o.lease_generation desc limit 1) last_order on true
    left join public.studio_sms_senders s on s.provisioning_claim_key = b.claim_key
   where not (coalesce(s.status, '') = 'released' and s.phone_number_sid is null);

  if v_managed and v_set.numbers_held = 0 then
    return query select 'held_limit'::text, v_today, v_held;
    return;
  end if;
  if v_managed and v_set.numbers_per_day = 0 then
    return query select 'day_limit'::text, v_today, v_held;
    return;
  end if;
  if exists (select 1 from public.studio_number_purchases b where b.claim_key = p_claim_key) then
    if not v_managed then
      return query select 'allowed'::text, v_today, v_held;
      return;
    end if;
    select o.* into v_prior from public.us_texting_number_orders o where o.claim_key=p_claim_key
      order by o.lease_generation desc limit 1 for update;
    if not found or v_prior.outcome <> 'refused' or v_prior.lease_generation >= p_lease_generation then
      return query select 'reconcile'::text, v_today, v_held;
      return;
    end if;
    -- The retry keeps the original slot. An old permission must still fit
    -- today's rolling window, including if the cap was reduced meanwhile.
    if v_held > v_set.numbers_held then
      return query select 'held_limit'::text, v_today, v_held;
      return;
    end if;
    if v_today > v_set.numbers_per_day or (v_prior.ordered_at <= v_cutoff and v_today = v_set.numbers_per_day) then
      return query select 'day_limit'::text, v_today, v_held;
      return;
    end if;
    if v_prior.ordered_at <= v_cutoff then v_today := v_today+1; end if;
  else
    if v_held >= v_set.numbers_held then
      return query select 'held_limit'::text, v_today, v_held;
      return;
    end if;
    if v_today >= v_set.numbers_per_day then
      return query select 'day_limit'::text, v_today, v_held;
      return;
    end if;
    insert into public.studio_number_purchases (claim_key, studio_id, account_sid) values (p_claim_key, p_studio_id, v_account);
    v_today := v_today+1;
    v_held := v_held+1;
  end if;
  if v_managed then
    insert into public.us_texting_number_orders (claim_key,lease_generation) values (p_claim_key,p_lease_generation);
  end if;
  return query select 'allowed'::text, v_today, v_held;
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

create or replace function public.activate_verified_studio_sms_sender(
  p_studio_id          uuid,
  p_expected_sender_id uuid,
  p_expected_phone     text
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_row public.studio_sms_senders%rowtype;
  v_managed boolean;
begin
  if p_studio_id is null or p_expected_sender_id is null
     or p_expected_phone is null
     or p_expected_phone !~ '^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$' then
    return 'invalid_input';
  end if;

  -- Registration can be recorded without activating the sender or applying
  -- 0662's saved choices. The existing grant to service_role stays unchanged.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'use read committed for number activation' using errcode = '25000';
  end if;
  perform pg_advisory_xact_lock_shared(hashtextextended('us_texting_decisions', 0));
  select exists (select 1 from public.us_texting_decisions) and exists (
    select 1 from public.studio_sms_senders s where s.studio_id = p_studio_id
       and s.id = p_expected_sender_id and s.account_owner = 'hone' and s.account_country is distinct from 'CA'
  ) into v_managed;
  if v_managed then
    perform 1 from public.studio_twilio_accounts a where a.studio_id = p_studio_id for share;
    perform public.hone_lock_studio_plan(p_studio_id);
    perform pg_advisory_xact_lock_shared(hashtextextended('studio_sms_pause:' || p_studio_id::text, 0));
  end if;

  select *
    into v_row
    from public.studio_sms_senders s
   where s.studio_id = p_studio_id
     and s.status <> 'released'
   for update;

  if v_row.id is null or v_row.id <> p_expected_sender_id
     or v_row.phone_number is distinct from p_expected_phone then
    return 'sender_changed';
  end if;

  if v_row.status = 'active' then
    return 'already_active';
  end if;
  if v_row.status <> 'awaiting_verification' then
    return 'sender_changed';
  end if;

  if not exists (
    select 1
      from public.studio_sms_sender_registrations r
     where r.studio_id    = p_studio_id
       and r.sender_id    = v_row.id
       and r.phone_number = v_row.phone_number
       and r.kind         = 'toll_free_verification'
       and r.status       = 'approved'
  ) then
    return 'not_approved';
  end if;

  -- Re-read after the sender lock. Permission to file is never permission
  -- to launch. A later sweep can pick up the already recorded approval.
  if v_managed and coalesce(public.us_texting_entitlement(p_studio_id, 'send', null), '') not in ('paid','sponsored') then
    return 'launch_held';
  end if;

  update public.studio_sms_senders
     set status              = 'active',
         carrier_verified_at = now(),
         last_error_code     = null,
         last_error_at       = null
   where id = v_row.id;

  return 'activated';
end;
$$;

-- One studio and one attempt. A second tab cannot commit new contact details
-- unless it wins the same transaction's provisioning lease. No provider work
-- may occur before the command returns a complete, account-checked claim.
create function public.claim_confirmed_studio_sms_sender(
  p_studio_id uuid, p_actor_user_id uuid, p_country text,
  p_requested_area_code text, p_phone_number text, p_recovery_sender_id uuid, p_recovery_updated_at timestamptz,
  p_consent_version text, p_text_test_text text, p_text_clients_opt_in text,
  p_accepted_test_text boolean, p_accepted_clients_opt_in boolean,
  p_action text, p_sms_display_name text, p_help_contact text
) returns table(result text, sender_id uuid, claim_key text, sender_status text, lease_generation integer)
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_owner uuid;
  v_sender public.studio_sms_senders%rowtype;
  v_consent record;
  v_claim record;
  v_toll_free boolean := p_phone_number ~ '^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$';
  v_access text;
begin
  if p_country is distinct from 'US' or p_phone_number is null
     or p_phone_number !~ '^\+1[2-9][0-9]{9}$'
     or p_action is null or p_action not in ('select','connect')
     or (p_recovery_sender_id is null) <> (p_recovery_updated_at is null)
     or p_accepted_test_text is distinct from true or p_accepted_clients_opt_in is distinct from true
     or (v_toll_free and (p_consent_version is distinct from 'sms_sender_owner_consent_v12' or p_requested_area_code is not null))
     or (not v_toll_free and (p_consent_version is distinct from 'sms_sender_owner_consent_v10' or p_recovery_sender_id is null)) then
    return query select 'invalid_input'::text,null::uuid,null::text,null::text,null::integer;
    return;
  end if;
  select p.id into v_owner from public.practitioners p
    where p.studio_id = p_studio_id and p.user_id = p_actor_user_id and p.active and p.role = 'owner' for share;
  if not found then
    return query select 'not_owner'::text,null::uuid,null::text,null::text,null::integer;
    return;
  end if;
  -- Every eligible setup has this row even when the studio has no sender
  -- yet. Take a per-studio row lock and re-read the sender after the wait.
  perform 1 from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id
    and j.payment_country = 'US' and j.payment_currency = 'usd' for no key update;
  if not found or public.studio_sms_paused(p_studio_id) is distinct from false
     or not exists (select 1 from public.studios s where s.id = p_studio_id and to_jsonb(s)->>'hone_closed_at' is null) then
    return query select 'not_claimable'::text,null::uuid,null::text,null::text,null::integer;
    return;
  end if;
  select s.* into v_sender from public.studio_sms_senders s
    where s.studio_id = p_studio_id and s.status <> 'released' for update;
  if p_recovery_sender_id is distinct from v_sender.id then
    return query select case when p_recovery_sender_id is null and v_sender.status = 'provisioning'
                             then 'claim_held'::text else 'not_claimable'::text end,
                        null::uuid,null::text,null::text,null::integer;
    return;
  end if;
  if v_sender.id is not null and (
       v_sender.status not in ('error','provisioning')
       or v_sender.updated_at is distinct from p_recovery_updated_at
       or (v_sender.status = 'error' and coalesce(v_sender.last_error_code,'') not in (
            'provider_timeout','provider_network','provider_unavailable','provider_rate_limited',
            'no_numbers_available','purchase_refused','finalize_failed','lease_lost'))
       or v_sender.country is distinct from p_country
       or v_sender.provisioning_claim_by_practitioner_id is distinct from v_owner
       or v_sender.claimed_phone_number is distinct from p_phone_number
       or (p_action = 'select' and v_sender.phone_number is not null)
       or (p_action = 'connect' and v_sender.phone_number is distinct from p_phone_number)) then
    return query select 'not_claimable'::text,null::uuid,null::text,null::text,null::integer;
    return;
  end if;
  v_access := public.us_texting_entitlement(p_studio_id,'setup',p_actor_user_id);
  if v_access is null or v_access not in ('paid','sponsored','legacy')
     or (v_access <> 'legacy' and (not v_toll_free or (p_action = 'connect' and p_recovery_sender_id is null))) then
    return query select 'not_claimable'::text,null::uuid,null::text,null::text,null::integer;
    return;
  end if;

  begin
    select c.* into strict v_consent from public.record_studio_sms_sender_owner_consent(
      p_studio_id,p_actor_user_id,p_consent_version,p_text_test_text,p_text_clients_opt_in,
      p_accepted_test_text,p_accepted_clients_opt_in,p_action,p_sms_display_name,p_help_contact) c;
    if v_consent.result is distinct from 'recorded' or v_consent.consent_id is null then
      raise exception using errcode = 'P7301', message = 'owner agreement refused';
    end if;
    select r.* into strict v_claim from public.claim_studio_sms_provisioning(
      p_studio_id,p_actor_user_id,p_country,p_requested_area_code,p_phone_number) r;
    if v_claim.result is distinct from 'claimed' or v_claim.sender_id is null or v_claim.claim_key is null
       or v_claim.sender_status is distinct from 'provisioning'
       or (v_claim.lease_generation >= 1) is distinct from true
       or (p_recovery_sender_id is null and v_claim.lease_generation <> 1)
       or (p_recovery_sender_id is not null and v_claim.sender_id <> p_recovery_sender_id)
       -- A released number cannot become the replacement choice. Re-read
       -- eligibility with this transaction's sender and consent in view.
       or public.us_texting_entitlement(p_studio_id,'setup',p_actor_user_id) is distinct from v_access then
      raise exception using errcode = 'P7302', message = 'sender claim refused';
    end if;
  exception
    when sqlstate 'P7301' then
      return query select 'invalid_input'::text,null::uuid,null::text,null::text,null::integer;
      return;
    when sqlstate 'P7302' then
      -- A refusal, including a lease held by the other tab, unwinds both
      -- the append-only consent insert and the identity change.
      return query select case when v_claim.result = 'claim_held'
                               then 'claim_held'::text else 'not_claimable'::text end,
                          null::uuid,null::text,null::text,null::integer;
      return;
  end;
  return query select v_claim.result,v_claim.sender_id,v_claim.claim_key,v_claim.sender_status,v_claim.lease_generation;
end;
$$;
revoke all on function public.claim_confirmed_studio_sms_sender(uuid,uuid,text,text,text,uuid,timestamptz,text,text,text,boolean,boolean,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.claim_confirmed_studio_sms_sender(uuid,uuid,text,text,text,uuid,timestamptz,text,text,text,boolean,boolean,text,text,text) to service_role;

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.claim_confirmed_studio_sms_sender(uuid,uuid,text,text,text,uuid,timestamptz,text,text,text,boolean,boolean,text,text,text)')) is distinct from '29a3a8e84a0ff50e6a9de7b53534a61e' then
    raise exception '0732: unexpected claim_confirmed_studio_sms_sender definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.activate_verified_studio_sms_sender(uuid,uuid,text)')) is distinct from '467754fcdabf63e3aea6e9fc23815726' then
    raise exception '0732: unexpected activate_verified_studio_sms_sender definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.studio_own_number_plan(uuid)')) is distinct from '33afc7ceb7c0ca76fd3943732b0049f0' then
    raise exception '0732: unexpected studio_own_number_plan definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.record_us_number_purchase_refusal(uuid,text,integer,integer,integer)')) is distinct from '8e0068831344bbedb02fbdd7e547ccae' then
    raise exception '0732: unexpected record_us_number_purchase_refusal definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.guard_us_number_purchase_binding()')) is distinct from '6336d1ffb78ad8b47edeea28aa80b8db' then
    raise exception '0732: unexpected guard_us_number_purchase_binding definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.allow_studio_number_purchase(uuid,text,integer,boolean)')) is distinct from '137839ef21942a8c8b0aaeb54a2c4fb2' then
    raise exception '0732: unexpected allow_studio_number_purchase definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.reserve_studio_texts(text,integer)')) is distinct from '888dea9f46c886aad68b70b8c2deca42' then
    raise exception '0732: unexpected reserve_studio_texts definition' using errcode = '23514';
  end if;
end;
$$;


do $$
declare
  who text;
  fn text;
begin
  if exists (select 1 from public.us_texting_number_orders)
    or not exists (select 1 from pg_class where oid='public.us_texting_number_orders'::regclass
                   and relrowsecurity and relforcerowsecurity)
    or exists (select 1 from pg_policy where polrelid='public.us_texting_number_orders'::regclass)
    or not exists (select 1 from pg_trigger where tgrelid='public.studio_sms_senders'::regclass
                   and tgname='guard_us_number_purchase_binding' and tgenabled='O')
    then raise exception '0732: unexpected order journal state'; end if;
  if exists (select 1 from public.us_texting_decisions) or not exists (
    select 1 from pg_class where oid = 'public.us_texting_decisions'::regclass
      and relrowsecurity and relforcerowsecurity
  ) or exists (select 1 from pg_policy where polrelid = 'public.us_texting_decisions'::regclass)
  then raise exception '0732: unexpected journal state'; end if;
  foreach who in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(who, 'public.us_texting_number_orders', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       or has_any_column_privilege(who, 'public.us_texting_number_orders', 'SELECT,INSERT,UPDATE,REFERENCES')
       or has_function_privilege(who, 'public.guard_us_number_purchase_binding()', 'execute')
       or has_table_privilege(who, 'public.us_texting_decisions', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       or has_any_column_privilege(who, 'public.us_texting_decisions', 'SELECT,INSERT,UPDATE,REFERENCES')
       or has_function_privilege(who, 'public.record_us_texting_decision(bigint,text,uuid,uuid,text,uuid,uuid,timestamptz)', 'execute')
       or has_function_privilege(who, 'public.us_texting_decisions_immutable()', 'execute')
       or has_function_privilege(who, 'public.us_texting_verified_owner(uuid,uuid)', 'execute')
    then raise exception '0732: restricted operational data is accessible to %', who; end if;
    foreach fn in array array['public.claim_confirmed_studio_sms_sender(uuid,uuid,text,text,text,uuid,timestamptz,text,text,text,boolean,boolean,text,text,text)',
      'public.us_texting_entitlement(uuid,text,uuid)', 'public.studio_own_number_plan(uuid)',
      'public.allow_studio_number_purchase(uuid,text,integer,boolean)', 'public.reserve_studio_texts(text,integer)',
      'public.record_us_number_purchase_refusal(uuid,text,integer,integer,integer)',
      'public.activate_verified_studio_sms_sender(uuid,uuid,text)'] loop
      if has_function_privilege(who, fn, 'execute') is distinct from (who = 'service_role') then
        raise exception '0732: unexpected execute on % for %', fn, who;
      end if;
    end loop;
  end loop;
end;
$$;
commit;
