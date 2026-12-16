-- 0481. Exclude expired operator invitations from paid signup eligibility.
-- ORDER: apply this BEFORE the application change ships
-- Require 0447 and preserve the applied 0437/0444 purchase behavior apart from expiry.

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
end;
$$;

commit;
