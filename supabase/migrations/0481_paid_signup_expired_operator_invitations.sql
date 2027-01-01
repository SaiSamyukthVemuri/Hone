-- 0481. Exclude expired invitations from paid signup eligibility and from every seat count.
-- ORDER: apply this BEFORE the application change ships
-- Require 0447 and preserve the applied 0437/0444 purchase behavior apart from expiry.
-- Nothing schedules expire_pending_invitations(), so an invitation past expires_at can still read 'pending'. It can no
-- longer be accepted, so it holds no seat: the 0389 team count (and with it the 0388 trigger), the 0444 signup seat check
-- and the 0390 Front Desk claim and summaries count only unexpired invitations.

begin;
set local lock_timeout = '5s';

do $$
begin
  if not exists (select 1 from pg_catalog.pg_attribute
      where attrelid = 'public.pending_invitations'::regclass and attname = 'expires_at'
        and atttypid = 'pg_catalog.timestamptz'::regtype and attnotnull and not attisdropped) then
    raise exception 'paid signup expiry: the 0447 invitation expiry column is required'
      using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.hone_paid_attempt_candidates(uuid,text)'))
      is distinct from '7b987190f47a9965d35c6f6816fb2970' then
    raise exception 'paid signup expiry apply guard: unexpected public.hone_paid_attempt_candidates body'
      using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.claim_hone_signup(uuid,text,text,text,text)'))
      is distinct from 'db07c17f3ffcf30d1163b885e6059dca' then
    raise exception 'paid signup expiry apply guard: unexpected public.claim_hone_signup body'
      using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.apply_hone_billing_invoice(text,uuid,uuid,text,text,text,text,text,timestamptz)'))
      is distinct from '5af28c541018d60a4f12b5e23c30ff7b' then
    raise exception 'paid signup expiry apply guard: unexpected public.apply_hone_billing_invoice body'
      using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.hone_team_seat_counts(uuid)'))
      is distinct from '25e8a61b71c0822889e0fcf09223d9dd' then
    raise exception 'paid signup expiry apply guard: unexpected public.hone_team_seat_counts body'
      using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.hone_paid_attempt_blocker(text,uuid,text)'))
      is distinct from '10d674b280ba7f26aea0510e049717e2' then
    raise exception 'paid signup expiry apply guard: unexpected public.hone_paid_attempt_blocker body'
      using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.front_desk_seat_claim(uuid,uuid,uuid)'))
      is distinct from '9a2d4dd0304e651947cce50f6d850193' then
    raise exception 'paid signup expiry apply guard: unexpected public.front_desk_seat_claim body'
      using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.admin_list_front_desk(uuid)'))
      is distinct from '697dff5e214dfb51207a92a427c69332' then
    raise exception 'paid signup expiry apply guard: unexpected public.admin_list_front_desk body'
      using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.owner_front_desk_summary(uuid,uuid)'))
      is distinct from 'b1f5c7b616ca2db259a99254b4ce02a8' then
    raise exception 'paid signup expiry apply guard: unexpected public.owner_front_desk_summary body'
      using errcode = 'check_violation';
  end if;
end;
$$;

create or replace function public.hone_paid_attempt_candidates(p_user uuid, p_email text) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct c.studio_id order by c.studio_id), '{}') from (
    select p.studio_id from public.practitioners p where p.user_id = p_user and p.role = 'owner' and p.active
    union
    select i.studio_id from public.pending_invitations i
     where lower(i.email) = lower(p_email) and i.status = 'pending' and i.role = 'owner' and i.operator_origin and i.expires_at > now()
  ) c
  where not exists (select 1 from public.hone_signup_attempts b where b.studio_id = c.studio_id and b.state = 'paid');
$$;

create or replace function public.claim_hone_signup(p_user uuid, p_plan text, p_studio text, p_owner text, p_country text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_signup_attempts;
  verified_email text;
begin
  if p_country is null or p_country not in ('CA','US') then return jsonb_build_object('state','country_required'); end if;
  select email into verified_email from auth.users where id=p_user and email_confirmed_at is not null for update;
  if verified_email is null or exists (select 1 from public.practitioners where user_id=p_user and active)
    or exists (select 1 from public.studio_receptionists where user_id=p_user and active)
    or exists (select 1 from public.pending_invitations where lower(email)=lower(verified_email) and status='pending'
               and operator_origin and expires_at > now())
    then return jsonb_build_object('state','ineligible'); end if;
  select * into a from public.hone_signup_attempts where user_id=p_user and intent='first' and state <> 'expired';
  if found then
    update public.hone_signup_attempts set last_activity_at=now() where id=a.id;
  else
    insert into public.hone_signup_attempts(user_id,plan,studio_name,owner_name,owner_email,payment_country)
    values(p_user,p_plan,btrim(p_studio),btrim(p_owner),verified_email,p_country) returning * into a;
  end if;
  perform public.hone_stamp_signup_consent(a.id);
  return jsonb_build_object('id',a.id,'state',a.state,'plan',a.plan,'country',a.payment_country,'email',a.owner_email,
    'created',floor(extract(epoch from a.created_at)), 'session',a.session_id,'url',a.session_url);
end $$;

create or replace function public.apply_hone_billing_invoice(p_event text, p_attempt uuid, p_user uuid, p_plan text,
  p_customer text, p_subscription text, p_invoice text, p_kind text, p_event_at timestamptz)
returns text language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_signup_attempts;
  verified_email text;
  candidates uuid[];
  reason text;
  outcome text;
begin
  if p_kind not in ('initial_paid','renewal_failed','renewal_paid') or
    nullif(p_customer,'') is null or nullif(p_subscription,'') is null or nullif(p_invoice,'') is null
    then raise exception 'invalid_billing_invoice'; end if;
  select * into a from public.hone_signup_attempts where id=p_attempt for update;
  if not found or a.user_id<>p_user or (p_kind='initial_paid' and a.state<>'paid' and a.plan<>p_plan) or a.state='expired'
     or (a.customer_id is not null and a.customer_id<>p_customer)
     or (a.subscription_id is not null and a.subscription_id<>p_subscription)
    then return 'refused'; end if;
  if p_kind<>'initial_paid' and a.state<>'paid' then return 'retry_after_initial'; end if;
  insert into public.hone_billing_events values(p_event) on conflict do nothing;
  if not found then return 'duplicate'; end if;
  if p_kind='initial_paid' then
    if a.state='paid' then return 'already_provisioned'; end if;
    -- Held stays held: a later first-invoice event never re-decides, even when the hold reason has gone away. Only
    -- resolve_held_hone_signup moves a held purchase on (Codex P2 on aa756c0dc).
    if a.held_at is not null then return 'held'; end if;
    -- 0430 (Sam, 6 Dec): the owner asked for ANOTHER studio, explicitly (claim_hone_another_studio). R3's bind and hold exist
    -- to stop an ACCIDENTAL second studio; this purchase is a deliberate one, so it provisions ONE new studio. R1 still holds:
    -- the attempt lock above, already_provisioned, held stays held and duplicate events.
    if a.intent = 'another' then
      return public.hone_finish_paid_attempt(a.id, null, p_invoice, p_customer, p_subscription);
    end if;
    select email into strict verified_email from auth.users where id=a.user_id and email_confirmed_at is not null;
    -- E (Codex P2 4818364629): the admin path invites an owner under this same lock, so the studio chosen here and its
    -- owner check-and-invite never act on each other's half-made state.
    perform public.hone_lock_owner_signup(verified_email);
    candidates := public.hone_paid_attempt_candidates(a.user_id, verified_email);
    if cardinality(candidates) = 1 then
      reason := public.hone_paid_attempt_blocker(a.plan, candidates[1], a.payment_country);
      if reason is null then
        outcome := public.hone_finish_paid_attempt(a.id, candidates[1], p_invoice, p_customer, p_subscription);
        if outcome <> 'refused_currency' then return outcome; end if;
        reason := 'studio_currency';
      end if;
    elsif cardinality(candidates) > 1 then
      reason := 'ambiguous_studio';
    elsif exists (select 1 from public.practitioners p where p.user_id=a.user_id and p.active)
       or exists (select 1 from public.studio_receptionists r where r.user_id=a.user_id and r.active)
       or exists (select 1 from public.pending_invitations i where lower(i.email)=lower(verified_email) and i.status='pending'
                  and i.operator_origin and i.expires_at > now()) then
      reason := 'owner_works_elsewhere';
    else
      return public.hone_finish_paid_attempt(a.id, null, p_invoice, p_customer, p_subscription);
    end if;
    update public.hone_signup_attempts set held_at=coalesce(held_at, now()), held_reason=reason, held_invoice=p_invoice,
      customer_id=p_customer, subscription_id=p_subscription, session_url=null, last_activity_at=now()
     where id=a.id;
    return 'held';
  end if;
  insert into public.hone_renewal_invoices as i(invoice_id,attempt_id,failed_at,paid,settled_at)
  values(p_invoice,a.id,case when p_kind='renewal_failed' then p_event_at end,p_kind='renewal_paid',case when p_kind='renewal_paid' then now() end)
  on conflict(invoice_id) do update set paid=i.paid or excluded.paid,
    settled_at=coalesce(i.settled_at,excluded.settled_at),failed_at=least(i.failed_at,excluded.failed_at) where i.attempt_id=excluded.attempt_id;
  if not found then raise exception 'invoice_binding_mismatch'; end if;
  if p_kind='renewal_paid' then
    insert into public.hone_subscription_notices(attempt_id,invoice_id,kind)
      values(a.id,p_invoice,'receipt') on conflict do nothing;
  else
    insert into public.hone_subscription_notices(attempt_id,invoice_id,kind)
      values(a.id,p_invoice,'warning'),(a.id,p_invoice,'paused') on conflict do nothing;
  end if;
  return 'recorded';
end $$;

create or replace function public.hone_team_seat_counts(p_studio uuid)
returns table(plan text, practitioner_used int, practitioner_limit int, receptionist_used int, receptionist_limit int)
language plpgsql stable security definer set search_path = '' as $$
begin
  return query
  select a.plan,
    (select count(*) from public.practitioners p where p.studio_id=a.studio_id and p.active)::int + pending.clinical,
    case when a.plan='solo' or a.change_target='solo' then 1 when a.plan='studio' then 3 end,
    (select count(*) from public.studio_receptionists r where r.studio_id=a.studio_id and r.active)::int + pending.desk,
    greatest(public.front_desk_seat_limit(a.studio_id) - case when a.change_target='solo' then
      coalesce((select sum(g.seats) from public.studio_front_desk_seats g where g.studio_id=a.studio_id and g.source='plan_included'
        and g.revoked_at is null and (g.expires_at is null or g.expires_at > now())),0) else 0 end, 0)::int
  from public.hone_signup_attempts a
  cross join lateral (
    select count(*) filter (where i.role is distinct from 'receptionist')::int as clinical,
           count(*) filter (where i.role='receptionist')::int as desk
    from public.pending_invitations i where i.studio_id=a.studio_id and i.status='pending'
      and i.expires_at > now()
  ) pending
  where a.state='paid' and a.studio_id=p_studio;
end $$;

create or replace function public.hone_paid_attempt_blocker(p_plan text, p_target uuid, p_country text) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = p_target
                 and (j.payment_country, j.payment_currency) is distinct from (p_country, public.hone_signup_currency(p_country))) then 'studio_currency'
    when (select count(*) from public.practitioners p where p.studio_id = p_target and p.active)
       + (select count(*) from public.pending_invitations i where i.studio_id = p_target and i.status = 'pending'
          and i.role is distinct from 'receptionist' and i.expires_at > now())
       > case p_plan when 'solo' then 1 else 3 end then 'seat_limit'
  end;
$$;

create or replace function public.front_desk_seat_claim(p_studio uuid, p_exclude_receptionist uuid, p_exclude_invitation uuid)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_limit    integer;
  v_active   integer;
  v_reserved integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('hone:front-desk-seats:' || p_studio::text, 0));
  if not public.platform_rollout_enabled_for('front_desk', p_studio) then
    return 'front_desk_off';
  end if;
  v_limit := public.front_desk_seat_limit(p_studio);
  select count(*) into v_active
    from public.studio_receptionists sr
   where sr.studio_id = p_studio and sr.active and sr.id is distinct from p_exclude_receptionist;
  select count(*) into v_reserved
    from public.pending_invitations pi
   where pi.studio_id = p_studio and pi.role = 'receptionist' and pi.status = 'pending'
     and pi.id is distinct from p_exclude_invitation and pi.expires_at > now();
  if v_active + v_reserved + 1 > v_limit then
    return 'seat_limit';
  end if;
  return 'ok';
end;
$$;

create or replace function public.admin_list_front_desk(p_studio_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_limit    integer := public.front_desk_seat_limit(p_studio_id);
  v_active   integer;
  v_reserved integer;
begin
  select count(*) into v_active from public.studio_receptionists sr where sr.studio_id = p_studio_id and sr.active;
  select count(*) into v_reserved from public.pending_invitations pi
   where pi.studio_id = p_studio_id and pi.role = 'receptionist' and pi.status = 'pending' and pi.expires_at > now();
  return jsonb_build_object(
    'switch_on', public.platform_rollout_enabled_for('front_desk', p_studio_id),
    'seat_limit', v_limit,
    'seats_active', v_active,
    'seats_reserved', v_reserved,
    'seats_available', greatest(0, v_limit - v_active - v_reserved),
    'seats_over_limit', greatest(0, v_active - v_limit),
    'seats', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', g.id, 'seats', g.seats, 'source', g.source, 'reason', g.reason, 'granted_at', g.granted_at,
               'expires_at', g.expires_at, 'revoked_at', g.revoked_at,
               'state', case when g.revoked_at is not null then 'revoked'
                             when g.expires_at is not null and g.expires_at <= now() then 'expired'
                             else 'live' end)
             order by g.granted_at desc, g.id)
        from public.studio_front_desk_seats g where g.studio_id = p_studio_id), '[]'::jsonb));
end;
$$;

create or replace function public.owner_front_desk_summary(p_studio_id uuid, p_owner_practitioner_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_limit    integer;
  v_active   integer;
  v_reserved integer;
begin
  if not exists (
    select 1 from public.practitioners pr
     where pr.id = p_owner_practitioner_id and pr.studio_id = p_studio_id and pr.active and pr.role = 'owner'
  ) then
    return jsonb_build_object('status', 'not_authorized');
  end if;
  v_limit := public.front_desk_seat_limit(p_studio_id);
  select count(*) into v_active from public.studio_receptionists sr where sr.studio_id = p_studio_id and sr.active;
  select count(*) into v_reserved from public.pending_invitations pi
   where pi.studio_id = p_studio_id and pi.role = 'receptionist' and pi.status = 'pending' and pi.expires_at > now();
  return jsonb_build_object(
    'status', 'ok',
    'switch_on', public.platform_rollout_enabled_for('front_desk', p_studio_id),
    'seat_limit', v_limit,
    'seats_active', v_active,
    'seats_reserved', v_reserved,
    'seats_available', greatest(0, v_limit - v_active - v_reserved),
    'seats_over_limit', greatest(0, v_active - v_limit));
end;
$$;

do $$
begin
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.hone_paid_attempt_candidates(uuid,text)'))
      is distinct from '8c0cae77994b96099166622617c024f0' then
    raise exception 'paid signup expiry apply read-back: unexpected public.hone_paid_attempt_candidates body'
      using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.claim_hone_signup(uuid,text,text,text,text)'))
      is distinct from '0e37c75e2b1afcaac58381197db26bf8' then
    raise exception 'paid signup expiry apply read-back: unexpected public.claim_hone_signup body'
      using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.apply_hone_billing_invoice(text,uuid,uuid,text,text,text,text,text,timestamptz)'))
      is distinct from '20b6e6242d85404460a096316a40f249' then
    raise exception 'paid signup expiry apply read-back: unexpected public.apply_hone_billing_invoice body'
      using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.hone_team_seat_counts(uuid)'))
      is distinct from '154c4725fe624b5a8f360d10b7ec4673' then
    raise exception 'paid signup expiry apply read-back: unexpected public.hone_team_seat_counts body'
      using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.hone_paid_attempt_blocker(text,uuid,text)'))
      is distinct from '79f52b135ede013df95d601767f72a48' then
    raise exception 'paid signup expiry apply read-back: unexpected public.hone_paid_attempt_blocker body'
      using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.front_desk_seat_claim(uuid,uuid,uuid)'))
      is distinct from '6c979a43cf0571b1c6ffc99141fc6b06' then
    raise exception 'paid signup expiry apply read-back: unexpected public.front_desk_seat_claim body'
      using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.admin_list_front_desk(uuid)'))
      is distinct from '246bc2fedbc87b4b0168b145c17d843e' then
    raise exception 'paid signup expiry apply read-back: unexpected public.admin_list_front_desk body'
      using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.owner_front_desk_summary(uuid,uuid)'))
      is distinct from '50eef8d866024378dd4fe1aa7e21a4fc' then
    raise exception 'paid signup expiry apply read-back: unexpected public.owner_front_desk_summary body'
      using errcode = 'check_violation';
  end if;
end;
$$;

commit;
