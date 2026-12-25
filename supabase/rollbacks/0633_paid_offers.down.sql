-- Rollback of 0633. It refuses while a paid offer exists, because that record says what an owner agreed to pay.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.hone_studio_agreements where arrangement in ('standard', 'one_dollar')) then
    raise exception '0633: a paid offer exists, so it stays' using errcode = '23514';
  end if;
end $$;

do $$
declare f record;
begin
  for f in select * from (values
    ('public.hone_free_access_stops_at(uuid)', 'cb36b20181a7d8c2ee245f1559ece1c9'),
    ('public.hone_add_agreement(uuid, jsonb, uuid, text, text, text, uuid, text)', 'f3ff469849dd15e55908a365700f95b9'),
    ('public.hone_apply_agreement_desk(public.hone_studio_agreements, text)', 'c8da145eac1634ca03043a9a94e08d3d'),
    ('public.require_agreement_with_owner_invitation()', '44ebcfb0198d23d288b51424e9a06c71'),
    ('public.check_hone_new_work_allowed()', '041e7823e5265eda0a75d5717c4ec2d1'),
    ('public.sync_hone_subscription_changes(jsonb)', 'bf458e3175bc807a0f8eae53ff0f2778'),
    ('public.my_studio_offers()', '9dd8f9db5981a8832d0addf08e3fb6c9'),
    ('public.accept_studio_offer(uuid, uuid)', '08613a2e759bcc693e6e9186221b5c37')) v(name, body) loop
    if (select md5(prosrc) from pg_catalog.pg_proc where oid = to_regprocedure(f.name)) is distinct from f.body then
      raise exception '0633: % is not the text this file replaces', f.name using errcode = '23514';
    end if;
  end loop;
end $$;

create or replace function public.hone_free_access_stops_at(p_studio uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select least(
    (select (a.free_ends_at at time zone s.timezone + make_interval(days => a.grace_days)) at time zone s.timezone
       from public.hone_studio_agreements a join public.studios s on s.id = a.studio_id
      where a.studio_id = p_studio and a.state = 'accepted' and a.arrangement = 'free_until'
        and not public.hone_subscription_decides(p_studio)),
    (select e.ends_at from public.hone_access_ending(p_studio) e));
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
    receptionist_limit, arrangement, free_through, free_ends_at, grace_days, list_price_minor, statement, text_version,
    basis, accepted_at, reason, created_by, created_by_email)
  values (p_studio,
    (select coalesce(max(v.version), 0) + 1 from public.hone_studio_agreements v where v.studio_id = p_studio),
    p_previous, p_state, p_terms->>'plan', (p_terms->>'practitioner_limit')::integer,
    (p_terms->>'receptionist_limit')::integer, p_terms->>'arrangement', through,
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
  if p_agreement.receptionist_limit = 0 then return; end if;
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
     and not public.hone_studio_pays(new.studio_id) then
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
  raise exception using message = case when free_access then 'free_access_ended'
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
      jsonb_build_object('agreement_id', a.id, 'version', a.version, 'statement', a.statement, 'expires_at', l.expires_at) as terms
    from latest l join public.studios st on st.id = l.studio_id
    left join public.hone_studio_agreements a on a.studio_id = l.studio_id and a.state = 'sent'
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
  if a.state <> 'sent' then return jsonb_build_object('status', 'changed'); end if;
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
      coalesce(agreed.price_minor, (p_prices ->> x.plan)::integer) as monthly_cents, coalesce(agreed.price_currency, 'usd') as currency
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

drop trigger hone_end_offer_price on public.hone_signup_attempts;
drop function public.hone_end_offer_price();
drop function public.my_new_offer(uuid);
drop function public.note_offer_price(uuid);
drop function public.accept_current_offer(uuid, uuid, uuid);
drop function public.withdraw_current_offer(uuid, uuid, uuid, text);
drop function public.offer_to_current_owner(uuid, jsonb, text, uuid, text);
drop function public.hone_offer_price(uuid);
drop function public.hone_accepted_offer(uuid);
drop table public.hone_offer_prices;
alter table public.hone_studio_agreements
  drop constraint hone_studio_agreements_paid_seats,
  drop constraint hone_studio_agreements_offer_months,
  drop constraint hone_studio_agreements_arrangement_check,
  add constraint hone_studio_agreements_arrangement_check check (arrangement in ('complimentary', 'grandfathered', 'internal', 'free_until')),
  drop column offer_months;

commit;
