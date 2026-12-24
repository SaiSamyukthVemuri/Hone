-- 0424 (HON-87, Sam 6 Dec): no ACCIDENTAL second studio across paid signup, the operator's admin path and webhook
-- retries, and no orphaned subscription. A second studio is always an explicit action. There is no permanent
-- one-studio-per-owner limit, and different emails are never linked.
--
-- Rules, each proved in tests/db/paid-signup-one-studio-rules.db.test.ts:
--   R1 One signup attempt maps to at most one studio (unchanged: the attempt lock and already_provisioned).
--   R3 A FIRST paid invoice, under the attempt lock, looks for the studio the operator already made for this owner:
--      one where the paying account is an active owner, or where the verified email has a pending OWNER
--      invitation, and which no paid attempt already pays for.
--        * exactly one such studio, in US/usd or with no currency yet, within the plan's seats -> BIND the purchase
--          to it (no new studio); the subscription is kept and pays for that studio;
--        * otherwise, when the account already works in, or is invited to, any studio -> HOLD for the operator:
--          no studio is created, the customer, subscription and invoice are recorded on the attempt (kept, not
--          bound, not lost), and a replay stays held;
--        * otherwise -> provision ONE new studio, as before.
--      Once held, every later first-invoice event for the attempt answers 'held' until the operator resolves it.
--   R4 The operator resolves a held purchase explicitly (resolve_held_hone_signup): bind it to a named candidate
--      studio, provision a SECOND studio on purpose, or release it after cancelling and refunding at Stripe.
--   R5 A paid self-serve studio, and a bound studio with no currency yet, is recorded as US/usd through the audited
--      0214 command (self-serve billing is USD-only, for US studios).
-- A held attempt's renewal events are answered retry_after_initial (503) until it is resolved, as for any attempt
-- whose first invoice has not been applied.
-- The admin path reads hone_owner_signup_state() to refuse a second studio unless the operator confirms it.

begin;
set local lock_timeout = '5s';

alter table public.hone_signup_attempts
  add column held_at timestamptz,
  add column held_reason text check (held_reason in ('ambiguous_studio','studio_currency','seat_limit','owner_works_elsewhere')),
  add column held_invoice text,
  add column held_resolution text check (held_resolution in ('bind','new_studio','release')),
  add column held_resolved_by text check (length(btrim(held_resolved_by)) between 1 and 200),
  add column held_resolved_at timestamptz,
  add constraint hone_signup_held_shape check (
    (held_at is null or (state = 'open' and held_reason is not null and held_invoice is not null
                         and customer_id is not null and subscription_id is not null)));

-- Why a purchase may not be bound to a studio: a different currency, or more clinical seats in use than the plan has.
create function public.hone_paid_attempt_blocker(p_plan text, p_target uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = p_target
                 and (j.payment_country, j.payment_currency) is distinct from ('US', 'usd')) then 'studio_currency'
    when (select count(*) from public.practitioners p where p.studio_id = p_target and p.active)
       + (select count(*) from public.pending_invitations i where i.studio_id = p_target and i.status = 'pending'
          and i.role is distinct from 'receptionist')
       > case p_plan when 'solo' then 1 else 3 end then 'seat_limit'
  end;
$$;

-- The studios a purchase may bind to: the account is an active owner, or its verified email holds a pending owner
-- invitation, and no paid attempt already pays for the studio.
create function public.hone_paid_attempt_candidates(p_user uuid, p_email text) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct c.studio_id order by c.studio_id), '{}') from (
    select p.studio_id from public.practitioners p where p.user_id = p_user and p.role = 'owner' and p.active
    union
    select i.studio_id from public.pending_invitations i
     where lower(i.email) = lower(p_email) and i.status = 'pending' and i.role = 'owner'
  ) c
  where not exists (select 1 from public.hone_signup_attempts b where b.studio_id = c.studio_id and b.state = 'paid');
$$;

-- Completes a paid attempt on p_target (an existing studio) or on a new studio (p_target null). The caller holds the
-- attempt lock. For an existing studio the currency is settled FIRST, so a refusal writes nothing and is returned.
create function public.hone_finish_paid_attempt(p_attempt uuid, p_target uuid, p_invoice text, p_customer text,
  p_subscription text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_signup_attempts;
  verified_email text;
  target uuid := p_target;
  outcome text := 'bound_existing';
  r text;
begin
  select * into strict a from public.hone_signup_attempts where id = p_attempt;
  select email into strict verified_email from auth.users where id = a.user_id and email_confirmed_at is not null;
  if target is null then
    insert into public.studios(name, owner_email, onboarding_v2_enabled, slug)
      values (a.studio_name, verified_email, true, 'studio-' || gen_random_uuid()::text) returning id into target;
    insert into public.practitioners(studio_id, user_id, display_name, email, role, active)
      values (target, a.user_id, a.owner_name, verified_email, 'owner', true);
    outcome := 'provisioned';
  end if;
  if not exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = target) then
    select out_result into r from public.set_studio_payment_jurisdiction(target, 'US', 'usd',
      'hone-billing-signup', 'Paid Hone subscription in USD; self-serve billing is for US studios', false,
      'Collected USD subscription invoice ' || p_invoice);
    if r is distinct from 'initialized' then
      if outcome = 'provisioned' then raise exception 'paid_signup_jurisdiction_%', coalesce(r, 'null'); end if;
      return 'refused_currency';
    end if;
  end if;
  update public.hone_signup_attempts set state = 'paid', studio_id = target, customer_id = p_customer,
    subscription_id = p_subscription, session_url = null, signup_alert_due_at = now(), held_at = null,
    held_reason = null, held_invoice = null
   where id = a.id;
  insert into public.hone_subscription_notices(attempt_id, invoice_id, kind) values (a.id, p_invoice, 'receipt')
    on conflict do nothing;
  return outcome;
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
    select email into strict verified_email from auth.users where id=a.user_id and email_confirmed_at is not null;
    candidates := public.hone_paid_attempt_candidates(a.user_id, verified_email);
    if cardinality(candidates) = 1 then
      reason := public.hone_paid_attempt_blocker(a.plan, candidates[1]);
      if reason is null then
        outcome := public.hone_finish_paid_attempt(a.id, candidates[1], p_invoice, p_customer, p_subscription);
        if outcome <> 'refused_currency' then return outcome; end if;
        reason := 'studio_currency';
      end if;
    elsif cardinality(candidates) > 1 then
      reason := 'ambiguous_studio';
    elsif exists (select 1 from public.practitioners p where p.user_id=a.user_id and p.active)
       or exists (select 1 from public.studio_receptionists r where r.user_id=a.user_id and r.active)
       or exists (select 1 from public.pending_invitations i where lower(i.email)=lower(verified_email) and i.status='pending') then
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

-- R4: the operator's explicit resolution of a held purchase. bind: to p_studio, which must be a candidate for this
-- owner and pass the same currency and seat checks; new_studio: a SECOND studio, on purpose (p_studio null);
-- release: no studio (cancel and refund the subscription at Stripe first). Anything else is 'refused'.
create function public.resolve_held_hone_signup(p_attempt uuid, p_action text, p_studio uuid, p_actor text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_signup_attempts;
  verified_email text;
  outcome text;
begin
  if p_action is null or p_action not in ('bind','new_studio','release')
     or length(btrim(coalesce(p_actor,''))) not between 1 and 200
     or (p_action = 'bind') <> (p_studio is not null) then return 'refused'; end if;
  select * into a from public.hone_signup_attempts where id=p_attempt for update;
  if not found or a.state <> 'open' or a.held_at is null then return 'refused'; end if;
  if p_action = 'release' then
    update public.hone_signup_attempts set state='expired', held_resolution='release', held_resolved_by=btrim(p_actor),
      held_resolved_at=now(), held_at=null where id=a.id;
    return 'released';
  end if;
  if p_action = 'bind' then
    select email into strict verified_email from auth.users where id=a.user_id and email_confirmed_at is not null;
    if not (p_studio = any(public.hone_paid_attempt_candidates(a.user_id, verified_email)))
       or public.hone_paid_attempt_blocker(a.plan, p_studio) is not null then return 'refused'; end if;
  end if;
  outcome := public.hone_finish_paid_attempt(a.id, case when p_action='bind' then p_studio end, a.held_invoice,
    a.customer_id, a.subscription_id);
  if outcome = 'refused_currency' then return 'refused'; end if;
  update public.hone_signup_attempts set held_resolution=p_action, held_resolved_by=btrim(p_actor), held_resolved_at=now()
   where id=a.id;
  return outcome;
end $$;

-- R2 support for the admin path: what this email already owns or is buying. Read by app/admin/studios/new.
create function public.hone_owner_signup_state(p_email text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'owned_studios', (select count(distinct s.id) from public.studios s
       where lower(s.owner_email) = lower(btrim(p_email))
          or exists (select 1 from public.practitioners p where p.studio_id = s.id and p.role = 'owner' and p.active
                     and lower(p.email) = lower(btrim(p_email)))),
    'open_attempt', exists (select 1 from public.hone_signup_attempts a
       where lower(a.owner_email) = lower(btrim(p_email)) and a.state = 'open'),
    'held_attempt', exists (select 1 from public.hone_signup_attempts a
       where lower(a.owner_email) = lower(btrim(p_email)) and a.held_at is not null),
    'paid_attempt', exists (select 1 from public.hone_signup_attempts a
       where lower(a.owner_email) = lower(btrim(p_email)) and a.state = 'paid'));
$$;

revoke all on function public.hone_paid_attempt_blocker(text,uuid), public.hone_paid_attempt_candidates(uuid,text),
  public.hone_finish_paid_attempt(uuid,uuid,text,text,text),
  public.apply_hone_billing_invoice(text,uuid,uuid,text,text,text,text,text,timestamptz),
  public.resolve_held_hone_signup(uuid,text,uuid,text), public.hone_owner_signup_state(text)
  from public, anon, authenticated, service_role;
grant execute on function public.apply_hone_billing_invoice(text,uuid,uuid,text,text,text,text,text,timestamptz),
  public.resolve_held_hone_signup(uuid,text,uuid,text), public.hone_owner_signup_state(text) to service_role;

comment on function public.resolve_held_hone_signup(uuid,text,uuid,text) is
  '0424 (HON-87). The operator''s explicit resolution of a held paid signup: bind (to a candidate studio that passes the currency and seat checks), new_studio (a second studio, on purpose) or release (after cancelling and refunding at Stripe). service_role only.';
comment on function public.hone_owner_signup_state(text) is
  '0424 (HON-87). For the admin new-studio path: how many studios an email owns and whether it has an open, held or paid self-serve purchase. service_role only.';

commit;
