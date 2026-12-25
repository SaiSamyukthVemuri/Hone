-- ORDER: apply this after 0632 and BEFORE the application change ships
-- 0633: offers with a price. Until now an agreement was always free.
--   1. Two more arrangements: the standard price, and $1 per month for one month, for three months or until canceled.
--      The seats of a paid offer are the plan's own.
--   2. A studio that accepted a paid offer takes no new bookings and charts until it pays. Its records stay open. A studio
--      that was already in use has seven days first.
--   3. An offer for a studio that already has an owner. The owner reads and accepts it in Hone. Nothing changes before.
--      An invited second owner neither sees nor accepts that offer.
--   4. hone_accepted_offer tells the checkout which price the owner of that purchase accepted.
-- No row changes when this is applied: every agreement that exists is free and keeps its words and its rules.
-- Rollback: supabase/rollbacks/0633_paid_offers.down.sql. It refuses while a paid offer exists.
-- Proved in tests/db/paid-offers-0633.db.test.ts.
begin;
set local lock_timeout = '5s';

do $$
declare f record;
begin
  for f in select * from (values
    ('public.hone_free_access_stops_at(uuid)', '2138573d966df58ebb1a24d7c1d8a153'),
    ('public.hone_add_agreement(uuid, jsonb, uuid, text, text, text, uuid, text)', 'eaf60875ca0503e26b627f75bc8f721f'),
    ('public.hone_apply_agreement_desk(public.hone_studio_agreements, text)', 'f8eed50ba435485866144fcfea90dfc0'),
    ('public.require_agreement_with_owner_invitation()', '1b475ae48b64146c61370eb1b3f724e3'),
    ('public.check_hone_new_work_allowed()', 'f9211dcb4c33834a07b75f2390c5f252'),
    ('public.sync_hone_subscription_changes(jsonb)', '5aef096195fbf089114d9a676557e8e7'),
    ('public.my_studio_offers()', 'e9b03864fc7af6bbb6777e1558bf44cb'),
    ('public.accept_studio_offer(uuid, uuid)', 'ab2fdf9b67d5cd7eb148e38baa1a075f'),
    -- Called, not replaced:
    ('public.admin_accept_pending_invitation(uuid, uuid)', 'b26ae0a8a1e6eed5a24415d57e530d44'),
    ('public.front_desk_seat_limit(uuid)', '05bc76d818ff23959da670f33bc215ff'),
    ('public.hone_access_ending(uuid)', '0e4c76433753b020b2fdc5b68fd7f4f5'),
    ('public.hone_admin_subscriptions(uuid)', '939c2680c801558a983a14aae361d59a'),
    ('public.hone_commercial_audit(uuid, text, uuid, text, text, text, jsonb)', 'a6c78c67574b08dd2141ce1cfcbafbc8'),
    ('public.hone_studio_pays(uuid)', 'bdabffca9c9a85582c47a6e1c388cc5f'),
    ('public.hone_subscription_decides(uuid)', 'c0d7cbfd01b50187ecd1d23e68b67e42'),
    ('public.hone_sync_included_desk(uuid, text)', 'e60398f510a79de88216eaff12795601'),
    ('public.platform_rollout_check_actor(uuid, text)', '0b708822b419f2fc6785ac7a92e4bb0c')) v(name, body) loop
    if (select md5(prosrc) from pg_catalog.pg_proc where oid = to_regprocedure(f.name)) is distinct from f.body then
      raise exception '0633: % is not the text this file expects to find', f.name using errcode = '23514';
    end if;
  end loop;
  for f in select n.tbl || '.' || c.col as name from (values
    ('admin_action_events', '{action,actor_role,actor_user_id,created_at,id,metadata,outcome,source,studio_id,target_id,target_type}'),
    ('appointments', '{created_at,ends_at,id,status,studio_id}'),
    ('hone_access_endings', '{created_at,created_by,created_by_email,ends_at,id,reason,studio_id,withdrawn_at}'),
    ('hone_checkout_consents', '{accepted_at,attempt_id,id,kind,plan,price_currency,price_minor,subscription_id,text_version,user_id}'),
    ('hone_renewal_invoices', '{attempt_id,failed_at,former_subscription,paid,voided_at}'),
    ('hone_signup_attempts', '{cancel_at,canceled_at,created_at,id,plan,privacy_version,state,studio_id,studio_name,subscription_id,target_studio_id,terms_version,user_id}'),
    ('hone_studio_agreements', '{accepted_at,accepted_by,accepted_email,arrangement,basis,closed_at,created_at,created_by,created_by_email,free_ends_at,free_through,grace_days,id,list_price_minor,plan,practitioner_limit,previous_id,price_currency,privacy_version,reason,receptionist_limit,sent_at,state,statement,studio_id,terms_version,text_version,version}'),
    ('pending_invitations', '{accepted_at,created_at,email,expires_at,id,role,status,studio_id}'),
    ('practitioners', '{active,created_at,email,id,privacy_version,role,studio_id,terms_version,user_id}'),
    ('studio_front_desk_seats', '{expires_at,granted_by_admin,id,reason,seats,source,studio_id}'),
    ('studio_receptionists', '{active,created_at,email,id,privacy_version,studio_id,terms_version,user_id}'),
    ('studios', '{created_at,id,name,timezone}')) n(tbl, cols), unnest(n.cols::text[]) c(col)
    where not exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.' || n.tbl) and a.attname = c.col and a.attnum > 0 and not a.attisdropped) loop
    raise exception '0633: % is missing', f.name using errcode = '23514';
  end loop;
end $$;

alter table public.hone_studio_agreements
  add column offer_months smallint check (offer_months in (1, 3)),
  drop constraint hone_studio_agreements_arrangement_check,
  add constraint hone_studio_agreements_arrangement_check
    check (arrangement in ('complimentary', 'grandfathered', 'internal', 'free_until', 'standard', 'one_dollar')),
  add constraint hone_studio_agreements_offer_months check (offer_months is null or arrangement = 'one_dollar'),
  add constraint hone_studio_agreements_paid_seats check (arrangement not in ('standard', 'one_dollar')
    or (practitioner_limit, receptionist_limit) = (case plan when 'solo' then 1 else 3 end, case plan when 'solo' then 0 else 1 end));

-- A subscription that already runs gets its agreed price by one more step at Stripe. This says whether that step is done.
create table public.hone_offer_prices (
  agreement_id    uuid primary key references public.hone_studio_agreements (id) on delete restrict,
  studio_id       uuid not null references public.studios (id) on delete restrict,
  subscription_id text not null,
  asked_at        timestamptz not null default now(),
  applied_at      timestamptz,
  -- The agreed price ends with the subscription or the plan it was for. A restart or a change back starts at the plan's price.
  ended_at        timestamptz
);
create index hone_offer_prices_studio on public.hone_offer_prices (studio_id);
alter table public.hone_offer_prices enable row level security;
revoke all on public.hone_offer_prices from public, anon, authenticated, service_role;
grant select on public.hone_offer_prices to service_role;

-- Null, or the $1 price that the owner of this purchase accepted for this plan. Another plan has no such price.
create function public.hone_accepted_offer(p_attempt uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('agreement_id', g.id, 'plan', g.plan,
    'coupon', 'hone_1usd_' || g.plan || case g.offer_months when 1 then '_1m' when 3 then '_3m' else '_ongoing' end,
    'discount_minor', g.list_price_minor - 100, 'months', g.offer_months,
    'after', case when g.offer_months is not null then 'standard' end, 'accepted_at', g.accepted_at)
  from public.hone_signup_attempts a
  join public.hone_studio_agreements g on g.studio_id = coalesce(a.studio_id, a.target_studio_id)
  where a.id = p_attempt and g.state = 'accepted' and g.arrangement = 'one_dollar' and g.plan = a.plan
    and not exists (select 1 from public.hone_offer_prices p where p.agreement_id = g.id and p.ended_at is not null);
$$;

-- The agreed price of the running subscription. Null is the price of the plan. It is read from the last agreement that took effect:
-- one that Stripe has, or one that was accepted before the consent to pay for this subscription. The months start with that payment.
create function public.hone_offer_price(p_attempt uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select case when g.arrangement = 'standard' then g.list_price_minor
      when g.offer_months is null or now() < coalesce(p.applied_at, greatest(a.created_at, g.accepted_at, paid.consent_at)) + make_interval(months => g.offer_months) then 100 end
  from public.hone_signup_attempts a
  cross join lateral (select max(c.accepted_at) as consent_at from public.hone_checkout_consents c
    where c.attempt_id = a.id and c.subscription_id = a.subscription_id and c.kind = 'recurring_charge') paid
  join public.hone_studio_agreements g on g.studio_id = a.studio_id and g.plan = a.plan and g.accepted_at is not null
    and g.arrangement in ('standard', 'one_dollar')
  left join public.hone_offer_prices p on p.agreement_id = g.id
  where a.id = p_attempt and a.state = 'paid' and p.ended_at is null
    and case when p.agreement_id is not null then p.applied_at is not null
      when paid.consent_at is null then g.state = 'accepted'
      else paid.consent_at >= g.accepted_at and (g.closed_at is null or paid.consent_at < g.closed_at) end
  order by g.accepted_at desc limit 1;
$$;

create function public.hone_end_offer_price() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.hone_offer_prices (agreement_id, studio_id, subscription_id, ended_at)
  select g.id, g.studio_id, old.subscription_id, now() from public.hone_studio_agreements g
   where g.studio_id = old.studio_id and g.accepted_at is not null and g.arrangement in ('standard', 'one_dollar')
  on conflict (agreement_id) do update set ended_at = coalesce(public.hone_offer_prices.ended_at, excluded.ended_at);
  return null;
end $$;
revoke all on function public.hone_end_offer_price() from public, anon, authenticated, service_role;
create trigger hone_end_offer_price after update of plan, canceled_at on public.hone_signup_attempts
  for each row when (old.state = 'paid' and old.subscription_id is not null
    and (new.plan <> old.plan or (old.canceled_at is null and new.canceled_at is not null)))
  execute function public.hone_end_offer_price();

create or replace function public.hone_free_access_stops_at(p_studio uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select least(
    (select (a.free_ends_at at time zone s.timezone + make_interval(days => a.grace_days)) at time zone s.timezone
       from public.hone_studio_agreements a join public.studios s on s.id = a.studio_id
      where a.studio_id = p_studio and a.state = 'accepted' and a.arrangement = 'free_until'
        and not public.hone_subscription_decides(p_studio)),
    (select e.ends_at from public.hone_access_ending(p_studio) e),
    (select a.accepted_at + make_interval(days => a.grace_days) from public.hone_studio_agreements a
      where a.studio_id = p_studio and a.state = 'accepted' and a.arrangement in ('standard', 'one_dollar')
        and not public.hone_subscription_decides(p_studio)));
$$;

create or replace function public.hone_add_agreement(p_studio uuid, p_terms jsonb, p_previous uuid, p_state text, p_basis text,
  p_reason text, p_actor uuid, p_actor_email text) returns public.hone_studio_agreements
language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_studio_agreements;
  tz text;
  through date := (p_terms->>'free_through')::date;
begin
  select s.timezone into strict tz from public.studios s where s.id = p_studio;
  if through is not null and through < (now() at time zone tz)::date then
    raise exception using errcode = 'HN012', message = 'free_through_past';
  end if;
  insert into public.hone_studio_agreements(studio_id, version, previous_id, state, plan, practitioner_limit,
    receptionist_limit, arrangement, offer_months, free_through, free_ends_at, grace_days, list_price_minor, statement, text_version,
    basis, accepted_at, reason, created_by, created_by_email)
  values (p_studio,
    (select coalesce(max(v.version), 0) + 1 from public.hone_studio_agreements v where v.studio_id = p_studio),
    p_previous, p_state, p_terms->>'plan', (p_terms->>'practitioner_limit')::integer,
    (p_terms->>'receptionist_limit')::integer, p_terms->>'arrangement', (p_terms->>'offer_months')::smallint, through,
    -- The last free day counts in full, by the studio's own clock.
    (through + 1)::timestamp at time zone tz,
    coalesce((p_terms->>'grace_days')::integer, 7), (p_terms->>'list_price_minor')::integer, p_terms->'statement',
    p_terms->>'text_version', p_basis, case when p_basis is not null then now() end, p_reason, p_actor, p_actor_email)
  returning * into a;
  return a;
end $$;

create or replace function public.hone_apply_agreement_desk(p_agreement public.hone_studio_agreements, p_actor_email text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  missing integer;
begin
  -- A paid plan brings its own seats when it is paid.
  if p_agreement.receptionist_limit = 0 or p_agreement.arrangement in ('standard', 'one_dollar') then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('hone:front-desk-seats:' || p_agreement.studio_id::text, 0));
  if p_agreement.plan = 'studio' then
    perform public.hone_sync_included_desk(p_agreement.studio_id, 'studio');
  end if;
  missing := p_agreement.receptionist_limit - public.front_desk_seat_limit(p_agreement.studio_id);
  if missing > 0 then
    insert into public.studio_front_desk_seats(studio_id, seats, source, reason, granted_by_admin)
    values (p_agreement.studio_id, missing, 'custom_agreed', 'Agreement version ' || p_agreement.version, p_actor_email);
  end if;
end $$;

create or replace function public.require_agreement_with_owner_invitation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.hone_studio_agreements a where a.studio_id = new.studio_id and a.state = 'sent')
     and not public.hone_studio_pays(new.studio_id)
     and not exists (select 1 from public.practitioners p where p.studio_id = new.studio_id and p.role = 'owner' and p.active) then
    raise exception using errcode = 'HN010', message = 'agreement_required';
  end if;
  return new;
end $$;

create or replace function public.check_hone_new_work_allowed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  lock_at timestamptz;
  free_access boolean := false;
begin
  -- The lock starts at an EFFECTIVE cancellation (canceled_at) or at the seven-day unpaid
  -- deadline. A pending or retrying cancel request never locks anything.
  select min(x) into lock_at from (
    select a.canceled_at as x from public.hone_signup_attempts a
      where a.studio_id=new.studio_id and a.canceled_at is not null
    union all
    select i.failed_at + interval '168 hours' from public.hone_signup_attempts a
      join public.hone_renewal_invoices i on i.attempt_id=a.id
      where a.studio_id=new.studio_id and i.former_subscription is null and not i.paid and i.failed_at is not null
        and i.voided_at is null
  ) q;
  if lock_at is null or not public.hone_subscription_decides(new.studio_id) then
    lock_at := public.hone_free_access_stops_at(new.studio_id);
    free_access := true;
  end if;
  if lock_at is null or now() < lock_at then return new; end if;
  -- A session for an appointment that existed before the lock is allowed. Entries, laser rows
  -- and blocks have no trigger at all: they belong to a session that already passed this gate.
  if tg_table_name = 'sessions' then
    if new.appointment_id is not null and exists (
      select 1 from public.appointments ap where ap.id=new.appointment_id and ap.created_at < lock_at) then
      return new;
    end if;
  end if;
  raise exception using message = case when free_access and exists (select 1 from public.hone_studio_agreements g
      where g.studio_id = new.studio_id and g.state = 'accepted' and g.arrangement in ('standard', 'one_dollar')) then 'subscription_payment_required'
    when free_access then 'free_access_ended'
    when exists (select 1 from public.hone_signup_attempts
    where studio_id=new.studio_id and canceled_at is not null) then 'subscription_canceled'
    else 'subscription_payment_required' end;
end $$;

create or replace function public.my_studio_offers() returns jsonb
language sql stable security definer set search_path = '' as $$
  with me as (
    select u.id, lower(u.email) as email from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null
  ), latest as (
    select distinct on (i.studio_id) i.*, me.id as user_id from public.pending_invitations i join me on lower(i.email) = me.email
     where i.role = 'owner' and exists (select 1 from public.hone_studio_agreements g where g.studio_id = i.studio_id)
     order by i.studio_id, i.created_at desc, i.id desc
  )
  select coalesce(jsonb_agg(case when o.status = 'open' then o.head || o.terms else o.head end order by o.created_at), '[]'::jsonb)
  from (
    select l.created_at, s.status, jsonb_build_object('studio_id', l.studio_id, 'studio_name', st.name, 'status', s.status,
        'invitation_id', l.id) as head,
      jsonb_build_object('agreement_id', a.id, 'version', a.version, 'statement', a.statement, 'expires_at', l.expires_at,
        'plan', a.plan, 'paid', a.arrangement in ('standard', 'one_dollar')) as terms
    from latest l join public.studios st on st.id = l.studio_id
    left join public.hone_studio_agreements a on a.studio_id = l.studio_id and a.state = 'sent'
      and not exists (select 1 from public.practitioners w where w.studio_id = a.studio_id and w.role = 'owner' and w.active)
    cross join lateral (select case
      when l.status = 'accepted' then 'accepted'
      when l.status = 'expired' or (l.status = 'pending' and l.expires_at <= now()) then 'expired'
      when l.status = 'revoked' or a.id is null then 'withdrawn'
      else 'open' end as status) s
  ) o;
$$;

create or replace function public.accept_studio_offer(p_user uuid, p_agreement uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_studio_agreements;
  v_email text;
  i public.pending_invitations;
  linked jsonb;
begin
  select lower(u.email) into v_email from auth.users u where u.id = p_user and u.email_confirmed_at is not null;
  if v_email is null then return jsonb_build_object('status', 'none'); end if;
  select * into a from public.hone_studio_agreements where id = p_agreement for update;
  if not found then return jsonb_build_object('status', 'none'); end if;
  select * into i from public.pending_invitations p where p.studio_id = a.studio_id and p.role = 'owner'
     and lower(p.email) = v_email order by p.created_at desc, p.id desc limit 1;
  if not found then return jsonb_build_object('status', 'none'); end if;
  if a.accepted_by = p_user then
    return jsonb_build_object('status', 'accepted', 'studio_id', a.studio_id, 'again', true);
  end if;
  -- A studio with an owner gets its next offer in accept_current_offer. An invited second owner never accepts for it.
  if a.state <> 'sent' or exists (select 1 from public.practitioners w where w.studio_id = a.studio_id and w.role = 'owner' and w.active) then return jsonb_build_object('status', 'changed'); end if;
  if i.status = 'revoked' then return jsonb_build_object('status', 'withdrawn'); end if;
  if i.status <> 'pending' or i.expires_at <= now() then return jsonb_build_object('status', 'expired'); end if;
  begin
    update public.hone_studio_agreements set state = 'superseded', closed_at = now()
     where studio_id = a.studio_id and state = 'accepted';
    update public.hone_studio_agreements set state = 'accepted', basis = 'owner_accepted', accepted_at = now(),
      accepted_by = p_user, accepted_email = v_email, terms_version = public.current_terms_version(),
      privacy_version = public.current_privacy_version() where id = a.id returning * into a;
    linked := public.admin_accept_pending_invitation(p_user, i.id);
    if linked->>'status' is null or linked->>'status' not in ('linked', 'already_linked') then
      raise exception using errcode = 'HN011', message = coalesce(linked->>'status', 'conflict');
    end if;
    perform public.hone_apply_agreement_desk(a, a.created_by_email);
    insert into public.admin_action_events(actor_user_id, actor_role, studio_id, target_type, target_id, action, outcome,
      source, metadata)
    values (p_user, 'owner', a.studio_id, 'studio_agreement', a.id::text, 'studio_agreement_accepted', 'succeeded', 'owner',
      jsonb_build_object('version', a.version, 'terms_version', a.terms_version, 'privacy_version', a.privacy_version));
  exception when sqlstate 'HN011' then
    return jsonb_build_object('status', sqlerrm);
  end;
  return jsonb_build_object('status', 'accepted', 'studio_id', a.studio_id, 'choose_studio', linked->'choose_studio');
end $$;

create or replace function public.sync_hone_subscription_changes(p_prices jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  s record;
  last public.hone_subscription_changes;
  added integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('hone_subscription_changes', 0));
  for s in
    select a.id as attempt_id, x.studio_id, x.plan, x.cancel_at, x.canceled_at, x.unpaid_since, a.created_at,
      case when x.status = 'canceled' then 'ended'
        when exists (select 1 from public.hone_billing_pauses b where b.studio_id = x.studio_id and b.subscription_id = x.subscription_id and b.state in ('paused', 'resuming')) then 'paused'
        when x.status in ('paused', 'past_due') then 'past_due' else 'active' end as state,
      coalesce(public.hone_offer_price(a.id), nullif(agreed.price_minor, 100), (p_prices ->> x.plan)::integer) as monthly_cents, coalesce(agreed.price_currency, 'usd') as currency
    from public.hone_admin_subscriptions() x
    join public.hone_signup_attempts a on a.studio_id = x.studio_id and a.subscription_id = x.subscription_id
    left join lateral (
      select c.price_minor, c.price_currency from public.hone_checkout_consents c
      where c.attempt_id = a.id and c.kind = 'recurring_charge' and c.plan = x.plan order by c.accepted_at desc limit 1
    ) agreed on true
  loop
    select * into last from public.hone_subscription_changes c where c.studio_id = s.studio_id order by c.id desc limit 1;
    if last.id is null then
      insert into public.hone_subscription_changes (attempt_id, studio_id, state, plan, price_minor, price_currency, changed_at)
      values (s.attempt_id, s.studio_id, 'active', s.plan, s.monthly_cents, s.currency,
        coalesce((select min(m.happened_at) from public.hone_money_entries m where m.attempt_id = s.attempt_id and m.kind = 'payment'), s.created_at))
      returning * into last;
      added := added + 1;
    end if;
    -- What ended is worth what it last cost.
    if s.state = 'ended' then
      s.monthly_cents := last.price_minor;
      s.currency := last.price_currency;
    end if;
    if (last.state, last.plan, last.price_minor, last.price_currency, last.ends_at)
        is distinct from (s.state, s.plan, s.monthly_cents, s.currency, case when s.state = 'ended' then null else s.cancel_at end) then
      insert into public.hone_subscription_changes (attempt_id, studio_id, state, plan, price_minor, price_currency, ends_at, changed_at)
      values (s.attempt_id, s.studio_id, s.state, s.plan, s.monthly_cents, s.currency, case when s.state = 'ended' then null else s.cancel_at end,
        greatest(last.changed_at, case when s.state = 'ended' then s.canceled_at when s.state = 'past_due' and last.state <> 'past_due' then s.unpaid_since else now() end));
      added := added + 1;
    end if;
  end loop;
  return added;
end $$;

create function public.offer_to_current_owner(p_studio uuid, p_terms jsonb, p_reason text, p_actor uuid, p_actor_email text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_studio_agreements;
  current public.hone_studio_agreements;
  running text;
  kind text := p_terms->>'arrangement';
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  perform 1 from public.studios s where s.id = p_studio for update;
  if not exists (select 1 from public.practitioners p where p.studio_id = p_studio and p.role = 'owner' and p.active and p.user_id is not null) then
    return jsonb_build_object('status', 'no_owner');
  end if;
  if exists (select 1 from public.studios s where s.id = p_studio and s.hone_closed_at is not null) then
    return jsonb_build_object('status', 'closed');
  end if;
  if exists (select 1 from public.hone_access_endings e where e.studio_id = p_studio and e.withdrawn_at is null) then
    return jsonb_build_object('status', 'access_ending');
  end if;
  select t.plan into running from public.hone_signup_attempts t where t.studio_id = p_studio and t.state = 'paid' and t.canceled_at is null;
  select * into current from public.hone_studio_agreements where studio_id = p_studio and state = 'accepted' for update;
  -- A studio that has paid before can only start its own plan again.
  if kind in ('standard', 'one_dollar') and exists (select 1 from public.hone_signup_attempts t
      where t.studio_id = p_studio and t.state = 'paid' and t.plan <> p_terms->>'plan') then
    return jsonb_build_object('status', 'other_plan');
  end if;
  if running is not null then
    if kind not in ('standard', 'one_dollar') then return jsonb_build_object('status', 'running_subscription'); end if;
    if kind = 'standard' and current.arrangement is distinct from 'one_dollar' then return jsonb_build_object('status', 'same'); end if;
  end if;
  update public.hone_studio_agreements set state = 'superseded', closed_at = now()
   where studio_id = p_studio and state in ('draft', 'sent');
  a := public.hone_add_agreement(p_studio, p_terms || jsonb_build_object('grace_days', case
      when kind in ('standard', 'one_dollar') and exists (select 1 from public.hone_signup_attempts t where t.studio_id = p_studio and t.canceled_at is not null) then 0
      else 7 end), current.id, 'draft', null, p_reason, p_actor, p_actor_email);
  update public.hone_studio_agreements set state = 'sent', sent_at = now() where id = a.id;
  perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, 'studio_agreement', a.id::text, 'studio_offer_made',
    jsonb_build_object('version', a.version, 'plan', a.plan, 'arrangement', a.arrangement, 'months', a.offer_months, 'reason', p_reason));
  return jsonb_build_object('status', 'offered', 'agreement_id', a.id);
end $$;

create function public.withdraw_current_offer(p_studio uuid, p_agreement uuid, p_actor uuid, p_actor_email text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_studio_agreements;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  if not exists (select 1 from public.practitioners p where p.studio_id = p_studio and p.role = 'owner' and p.active) then return 'changed'; end if;
  update public.hone_studio_agreements set state = 'superseded', closed_at = now()
   where id = p_agreement and studio_id = p_studio and state = 'sent' returning * into a;
  if not found then return 'changed'; end if;
  perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, 'studio_agreement', a.id::text, 'studio_offer_withdrawn',
    jsonb_build_object('version', a.version));
  return 'withdrawn';
end $$;

-- What the owner reads in Settings: an offer to answer, and the price that was agreed.
create function public.my_new_offer(p_studio uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'offer', (select jsonb_build_object('agreement_id', a.id, 'statement', a.statement, 'plan', a.plan, 'paid', a.arrangement in ('standard', 'one_dollar'))
       from public.hone_studio_agreements a where a.studio_id = p_studio and a.state = 'sent'),
    'agreed', (select jsonb_build_object('plan', a.plan, 'headline', a.statement->>'headline')
       from public.hone_studio_agreements a where a.studio_id = p_studio and a.state = 'accepted' and a.arrangement in ('standard', 'one_dollar')
        and not exists (select 1 from public.hone_offer_prices p where p.agreement_id = a.id and p.ended_at is not null)),
    'running', public.hone_studio_pays(p_studio))
  where exists (select 1 from public.practitioners p where p.studio_id = p_studio and p.user_id = auth.uid() and p.role = 'owner' and p.active);
$$;

create function public.accept_current_offer(p_user uuid, p_studio uuid, p_agreement uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_studio_agreements;
  v_email text;
  running text;
begin
  select lower(u.email) into v_email from auth.users u where u.id = p_user and u.email_confirmed_at is not null;
  perform 1 from public.studios s where s.id = p_studio and s.hone_closed_at is null for update;
  if not found or v_email is null or not exists (select 1 from public.practitioners p
      where p.studio_id = p_studio and p.user_id = p_user and p.role = 'owner' and p.active) then
    return jsonb_build_object('status', 'none');
  end if;
  select * into a from public.hone_studio_agreements where id = p_agreement and studio_id = p_studio for update;
  if not found then return jsonb_build_object('status', 'none'); end if;
  select t.subscription_id into running from public.hone_signup_attempts t where t.studio_id = p_studio and t.state = 'paid' and t.canceled_at is null;
  if not (a.state = 'accepted' and a.accepted_by = p_user) then
    if a.state <> 'sent' then return jsonb_build_object('status', 'changed'); end if;
    if running is not null and (a.arrangement not in ('standard', 'one_dollar')
        or not exists (select 1 from public.hone_signup_attempts t where t.subscription_id = running and t.plan = a.plan)) then
      return jsonb_build_object('status', 'changed');
    end if;
    if (select count(*) from public.practitioners p where p.studio_id = p_studio and p.active) > a.practitioner_limit
       or (select count(*) from public.studio_receptionists r where r.studio_id = p_studio and r.active) > a.receptionist_limit then
      return jsonb_build_object('status', 'team_too_big');
    end if;
    update public.hone_studio_agreements set state = 'superseded', closed_at = now() where studio_id = p_studio and state = 'accepted';
    update public.hone_studio_agreements set state = 'accepted', basis = 'owner_accepted', accepted_at = now(), accepted_by = p_user,
      accepted_email = v_email, terms_version = public.current_terms_version(), privacy_version = public.current_privacy_version()
     where id = a.id returning * into a;
    perform public.hone_apply_agreement_desk(a, a.created_by_email);
    if running is not null then
      insert into public.hone_offer_prices (agreement_id, studio_id, subscription_id) values (a.id, p_studio, running);
    end if;
    insert into public.admin_action_events (actor_user_id, actor_role, studio_id, target_type, target_id, action, outcome, source, metadata)
    values (p_user, 'owner', p_studio, 'studio_agreement', a.id::text, 'studio_agreement_accepted', 'succeeded', 'owner',
      jsonb_build_object('version', a.version, 'terms_version', a.terms_version, 'privacy_version', a.privacy_version));
  end if;
  return jsonb_build_object('status', 'accepted', 'plan', a.plan, 'arrangement', a.arrangement, 'months', a.offer_months, 'subscription', running);
end $$;

create function public.note_offer_price(p_agreement uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.hone_offer_prices set applied_at = coalesce(applied_at, now()) where agreement_id = p_agreement and ended_at is null;
  return found;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'hone_accepted_offer(uuid)',
    'hone_offer_price(uuid)',
    'offer_to_current_owner(uuid, jsonb, text, uuid, text)',
    'withdraw_current_offer(uuid, uuid, uuid, text)',
    'accept_current_offer(uuid, uuid, uuid)',
    'note_offer_price(uuid)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated, service_role';
    execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
end $$;
revoke all on function public.my_new_offer(uuid) from public, anon, authenticated, service_role;
grant execute on function public.my_new_offer(uuid) to authenticated;

commit;
