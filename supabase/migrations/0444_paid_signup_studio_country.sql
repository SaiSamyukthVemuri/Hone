-- ORDER: apply this BEFORE the application change ships
-- 0444 (HON-89, Sam, 7 Dec): a self-serve studio's payment country and client currency are the owner's own answer.
-- Paid signup asks "Canada or United States" with no default; the answer is stored on the purchase (hone_signup_attempts.
-- payment_country) before Checkout opens, and the studio the purchase pays for gets that country and its currency (CA is
-- cad, US is usd) through 0214's set_studio_payment_jurisdiction, exactly as the admin path sets it. Until now 0430's
-- hone_finish_paid_attempt recorded every paid studio as US/usd. Hone's own subscription stays USD: nothing here touches
-- its prices, invoices or the webhook's USD check. 0387, 0424 and 0430 stay frozen; this file replaces their functions.
--
-- A. THE ANSWER. claim_hone_signup and claim_hone_another_studio take p_country and refuse ('country_required') without
--    CA or US. The old signatures are DROPPED, not overloaded, so no caller can open a purchase without a country: an app
--    build older than this file fails closed (signup unavailable), and so does this file's app build against a database
--    without it (the RPC is missing). That is the guard that keeps the signup flag from working before this is applied.
--    A purchase's country is fixed when it is first claimed; a later claim with another answer returns the same purchase
--    and the app reports the open checkout, as it does for a different plan. Purchases made before this file (sandbox
--    only; production has none) were made under 0430's US-only rule and are recorded as US, the studio they would get.
-- B. EVERY PATH. The first purchase and "another studio" provision a new studio with the answer. A webhook replay reads
--    the stored answer, so it is exact; the Checkout metadata (hone_payment_country) mirrors it for the record only.
-- C. THE BINDING. A first purchase binds to a studio the operator made while Checkout was open only when that studio's
--    jurisdiction matches the owner's answer or is unset (it then gets the answer); otherwise it is held as
--    'studio_currency', as before. The operator's resolve 'bind' applies the same rule; 'new_studio' uses the answer.
-- D. ON TOP OF 0437. claim_hone_signup and apply_hone_billing_invoice are 0437's text with only the country changes, so a
--    team's invitation still never blocks a claim or holds a first payment; only operator_origin does. This file refuses
--    to apply without 0437, because the plpgsql bodies read operator_origin only when called.
-- Proved in tests/db/paid-signup-country-0444.db.test.ts; source contract in tests/migrations/paid-signup-country-0444.test.ts.
begin;
set local lock_timeout = '5s';

do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public'
                   and table_name = 'pending_invitations' and column_name = 'operator_origin')
     or to_regprocedure('public.claim_hone_signup(uuid,text,text,text)') is null then
    raise exception '0444: 0437 (pending_invitations.operator_origin) must be applied first' using errcode = 'check_violation';
  end if;
end;
$$;

alter table public.hone_signup_attempts add column payment_country text check (payment_country in ('CA','US'));
update public.hone_signup_attempts set payment_country = 'US' where payment_country is null;
alter table public.hone_signup_attempts alter column payment_country set not null;
comment on column public.hone_signup_attempts.payment_country is
  '0444 (HON-89). The owner''s answer at checkout: the country of the studio this purchase pays for. Its clients are charged in that country''s currency (CA cad, US usd). Hone''s own subscription is USD regardless.';

-- The client currency of a supported payment country (0214's pairs). Null for anything else, which no check accepts.
create function public.hone_signup_currency(p_country text) returns text
language sql immutable set search_path = '' as $$
  select case p_country when 'CA' then 'cad' when 'US' then 'usd' end;
$$;

drop function public.claim_hone_signup(uuid,text,text,text);
drop function public.claim_hone_another_studio(uuid,text,uuid,text,text);
drop function public.hone_paid_attempt_blocker(text,uuid);

-- A. 0437's first-signup claim (0430's, where only the operator's invitation blocks), with the owner's country.
create function public.claim_hone_signup(p_user uuid, p_plan text, p_studio text, p_owner text, p_country text)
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
               and operator_origin)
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

-- A. 0430's another-studio claim, with the owner's country.
create function public.claim_hone_another_studio(p_user uuid, p_plan text, p_request uuid, p_studio text, p_owner text,
  p_country text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_signup_attempts;
  verified_email text;
begin
  if p_plan is null or p_plan not in ('solo','studio') or p_request is null then
    return jsonb_build_object('state','ineligible'); end if;
  if p_country is null or p_country not in ('CA','US') then return jsonb_build_object('state','country_required'); end if;
  select email into verified_email from auth.users where id=p_user and email_confirmed_at is not null for update;
  if verified_email is null
    or not exists (select 1 from public.practitioners where user_id=p_user and role='owner' and active)
    or exists (select 1 from public.studio_receptionists where user_id=p_user and active)
    then return jsonb_build_object('state','ineligible'); end if;
  select * into a from public.hone_signup_attempts where request_id=p_request;
  if found and a.user_id<>p_user then return jsonb_build_object('state','ineligible'); end if;
  if not found then
    select * into a from public.hone_signup_attempts where user_id=p_user and state='open';
  end if;
  if found then
    update public.hone_signup_attempts set last_activity_at=now() where id=a.id and state='open';
  else
    insert into public.hone_signup_attempts(user_id,plan,studio_name,owner_name,owner_email,intent,request_id,payment_country)
    values(p_user,p_plan,btrim(p_studio),btrim(p_owner),verified_email,'another',p_request,p_country) returning * into a;
  end if;
  perform public.hone_stamp_signup_consent(a.id);
  return jsonb_build_object('id',a.id,'state',a.state,'plan',a.plan,'country',a.payment_country,'email',a.owner_email,'intent',a.intent,
    'request',a.request_id,'studio',a.studio_id,
    'created',floor(extract(epoch from a.created_at)),'session',a.session_id,'url',a.session_url);
end $$;

-- C. 0424's blocker: the studio's jurisdiction must match the owner's answer, or be unset.
create function public.hone_paid_attempt_blocker(p_plan text, p_target uuid, p_country text) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = p_target
                 and (j.payment_country, j.payment_currency) is distinct from (p_country, public.hone_signup_currency(p_country))) then 'studio_currency'
    when (select count(*) from public.practitioners p where p.studio_id = p_target and p.active)
       + (select count(*) from public.pending_invitations i where i.studio_id = p_target and i.status = 'pending'
          and i.role is distinct from 'receptionist')
       > case p_plan when 'solo' then 1 else 3 end then 'seat_limit'
  end;
$$;

-- C. 0437's apply (0430's, where only the operator's invitation holds), with the purchase's country passed to the blocker.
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
                  and i.operator_origin) then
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

-- B, C. 0430's finish: the studio gets the owner's answer; a bound studio with another jurisdiction is refused.
create or replace function public.hone_finish_paid_attempt(p_attempt uuid, p_target uuid, p_invoice text, p_customer text,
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
  -- E (Codex P2 4818364629): every provisioning path (the first invoice, another studio, an operator's held resolution)
  -- holds the owner lock that the admin path's check-and-invite takes. Re-entrant: apply already holds it for a first purchase.
  perform public.hone_lock_owner_signup(verified_email);
  if target is null then
    insert into public.studios(name, owner_email, onboarding_v2_enabled, slug)
      values (a.studio_name, verified_email, true, 'studio-' || gen_random_uuid()::text) returning id into target;
    -- E (Codex P2 4817689370): the owner's recorded acceptance travels with the membership, as an invited owner's does.
    insert into public.practitioners(studio_id, user_id, display_name, email, role, active,
        terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
      values (target, a.user_id, a.owner_name, verified_email, 'owner', true,
        a.terms_accepted_at, a.terms_version, a.privacy_accepted_at, a.privacy_version);
    outcome := 'provisioned';
  end if;
  -- 0444: the studio's payment country and client currency are the owner's own answer at checkout, never a default.
  if not exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = target) then
    select out_result into r from public.set_studio_payment_jurisdiction(target, a.payment_country,
      public.hone_signup_currency(a.payment_country), 'hone-billing-signup',
      'The owner chose the studio''s country at self-serve checkout; its clients are charged in that country''s currency',
      false, 'Owner''s checkout answer ' || a.payment_country || '; collected Hone subscription invoice ' || p_invoice);
    if r is distinct from 'initialized' then
      if outcome = 'provisioned' then raise exception 'paid_signup_jurisdiction_%', coalesce(r, 'null'); end if;
      return 'refused_currency';
    end if;
  elsif exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = target
                and (j.payment_country, j.payment_currency)
                    is distinct from (a.payment_country, public.hone_signup_currency(a.payment_country))) then
    return 'refused_currency';
  end if;
  update public.hone_signup_attempts set state = 'paid', studio_id = target, customer_id = p_customer,
    subscription_id = p_subscription, session_url = null, signup_alert_due_at = now(), held_at = null,
    held_reason = null, held_invoice = null
   where id = a.id;
  insert into public.hone_subscription_notices(attempt_id, invoice_id, kind) values (a.id, p_invoice, 'receipt')
    on conflict do nothing;
  if outcome = 'provisioned' then
    -- 0430: the new studio's ONE "Welcome to Hone" email is owed in the studio's own transaction (one row per studio, ever).
    insert into public.studio_welcome_emails(studio_id, plan, source) values (target, a.plan, 'paid') on conflict do nothing;
    -- 0430 (Sam, 6 Dec): a NEWLY provisioned Studio-plan studio gets Front Desk switched on: it joins the per-studio list.
    -- Only here. Binding to an existing studio, a Solo to Studio upgrade, the admin path and every existing row are
    -- untouched, and the platform mode is not changed: while front_desk is 'off' the list switches nothing on.
    if a.plan = 'studio' then
      insert into public.platform_rollout_studios(rollout_key, studio_id, added_by) values ('front_desk', target, null)
        on conflict do nothing;
      if found then
        insert into public.admin_action_events(actor_email, actor_role, studio_id, target_type, target_id, action, outcome, source, metadata)
        values ('hone-billing', 'billing', target, 'platform_rollout', 'front_desk', 'platform_rollout_studio_added', 'succeeded', 'billing',
          jsonb_build_object('studio_id', target::text, 'reason', 'new_studio_plan_studio'));
      end if;
    end if;
  end if;
  return outcome;
end $$;

-- C. 0424's operator resolution, with the purchase's country passed to the blocker.
create or replace function public.resolve_held_hone_signup(p_attempt uuid, p_action text, p_studio uuid, p_actor text)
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
       or public.hone_paid_attempt_blocker(a.plan, p_studio, a.payment_country) is not null then return 'refused'; end if;
  end if;
  outcome := public.hone_finish_paid_attempt(a.id, case when p_action='bind' then p_studio end, a.held_invoice,
    a.customer_id, a.subscription_id);
  if outcome = 'refused_currency' then return 'refused'; end if;
  update public.hone_signup_attempts set held_resolution=p_action, held_resolved_by=btrim(p_actor), held_resolved_at=now()
   where id=a.id;
  return outcome;
end $$;

revoke all on function public.claim_hone_signup(uuid,text,text,text,text),
  public.claim_hone_another_studio(uuid,text,uuid,text,text,text),
  public.hone_paid_attempt_blocker(text,uuid,text), public.hone_signup_currency(text)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_hone_signup(uuid,text,text,text,text),
  public.claim_hone_another_studio(uuid,text,uuid,text,text,text) to service_role;

comment on function public.claim_hone_signup(uuid,text,text,text,text) is
  '0444 (HON-89). Opens or returns the account''s first self-serve purchase, recording the owner''s studio country (CA or US). service_role only.';
comment on function public.claim_hone_another_studio(uuid,text,uuid,text,text,text) is
  '0444 (HON-89). An owner''s explicit request for another studio, recording that studio''s country (CA or US). service_role only.';

commit;
