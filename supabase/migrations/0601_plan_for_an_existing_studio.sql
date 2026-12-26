-- ORDER: apply this BEFORE the application change ships
-- It needs 0481 and 0536, and is independent of 0599, 0600 and 0602.
-- 0601: an owner chooses a paid plan for the studio they already have.
-- A. The purchase names its studio (intent 'existing', target_studio_id). Its payment pays for that studio or is held for
--    the operator. It never makes a new studio, and it never goes to another one the owner has.
-- B. claim_hone_studio_plan opens that purchase: only for an active owner, a studio nobody pays for, a team that fits the
--    plan (open invitations and front desk included), and while no other owner is paying for the same studio.
-- C. An owner who asks for ANOTHER studio while their ordinary Checkout is open pays for the new studio with it. Until now
--    that payment went to the studio they have. use_hone_checkout_for_another_studio changes the purchase at the moment the
--    application sends the owner there, so a refused request changes nothing. A held purchase, and one that names its studio,
--    are not changed.
-- D. An owner who pays for a studio they already had keeps the invitations other studios sent them. 0437 withdraws those
--    from somebody who buys a studio of their own.
-- E. hone_held_purchase tells the server why a payment is held, so that the alert names an action that works.
-- 0603 holds a payment that would go by itself to a studio with free access (studio_has_agreement). A purchase that names its
-- studio is the owner's own choice of a plan for it, so that answer alone never stops it. The other answers do.
-- No row is written for any studio: a studio without a purchase stays exactly as it is.
-- Proved in tests/db/existing-studio-plan-0601.db.test.ts.
begin;
set local lock_timeout = '5s';

alter table public.hone_signup_attempts
  drop constraint hone_signup_attempts_intent_check,
  drop constraint hone_signup_attempts_held_reason_check,
  add column target_studio_id uuid references public.studios(id) on delete cascade;
alter table public.hone_signup_attempts
  add constraint hone_signup_attempts_intent_check check (intent in ('first','another','existing')),
  add constraint hone_signup_attempts_held_reason_check check (held_reason in
    ('ambiguous_studio','studio_currency','seat_limit','owner_works_elsewhere','studio_unavailable','studio_has_agreement')),
  add constraint hone_signup_attempts_target check ((intent = 'existing') = (target_studio_id is not null)
    and (intent <> 'existing' or studio_id is null or studio_id = target_studio_id));
create index hone_signup_attempts_target on public.hone_signup_attempts (target_studio_id) where target_studio_id is not null;
comment on column public.hone_signup_attempts.target_studio_id is
  '0601. The studio an owner is choosing a plan for. The payment pays for this studio or is held, never for another one.';

create function public.hone_lock_studio_plan(p_studio uuid) returns void
language sql security definer set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('hone_studio_plan:' || p_studio::text, 0));
$$;

-- B. States besides those of the other claims: already_paid, seat_limit, studio_currency, other_owner_paying.
create function public.claim_hone_studio_plan(p_user uuid, p_studio uuid, p_plan text, p_request uuid, p_owner text, p_country text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_signup_attempts;
  verified_email text;
  country text;
  studio_name text;
  blocker text;
begin
  if p_plan is null or p_plan not in ('solo','studio') or p_request is null then return jsonb_build_object('state','ineligible'); end if;
  select u.email into verified_email from auth.users u where u.id=p_user and u.email_confirmed_at is not null
    and (exists (select 1 from auth.identities i where i.user_id = u.id
        and lower(i.identity_data->>'email') = lower(u.email) and i.identity_data->>'email_verified' = 'true')
      or exists (select 1 from auth.sessions s join auth.mfa_amr_claims c on c.session_id = s.id where s.user_id = u.id
        and c.authentication_method in ('otp', 'magiclink', 'oauth', 'invite', 'email/signup', 'recovery', 'email_change')))
    for update of u;
  if verified_email is null
    or not exists (select 1 from public.practitioners where user_id=p_user and studio_id=p_studio and role='owner' and active)
    then return jsonb_build_object('state','ineligible'); end if;
  -- The purchase first, then the studio: the payment takes them in this order too.
  perform 1 from public.hone_signup_attempts where user_id=p_user and state='open' for update;
  perform public.hone_lock_studio_plan(p_studio);
  if exists (select 1 from public.hone_signup_attempts where studio_id=p_studio and state='paid') then
    return jsonb_build_object('state','already_paid'); end if;
  select * into a from public.hone_signup_attempts where request_id=p_request;
  if found and (a.user_id<>p_user or a.target_studio_id is distinct from p_studio) then return jsonb_build_object('state','ineligible'); end if;
  if not found then
    select * into a from public.hone_signup_attempts where user_id=p_user and state='open';
  end if;
  -- A Checkout for something else comes back as it is, with its intent and studio. The caller never sends the owner there.
  if a.id is null or (a.target_studio_id = p_studio and a.state = 'open' and a.held_at is null) then
    select coalesce((select j.payment_country from public.studio_payment_jurisdictions j where j.studio_id=p_studio), p_country) into country;
    if country is null or country not in ('CA','US') then return jsonb_build_object('state','country_required'); end if;
    blocker := nullif(public.hone_paid_attempt_blocker(p_plan, p_studio, country), 'studio_has_agreement');
    if blocker is null and
        (select count(*) from public.studio_receptionists r where r.studio_id=p_studio and r.active)
      + (select count(*) from public.pending_invitations i where i.studio_id=p_studio and i.status='pending' and i.role='receptionist' and i.expires_at > now())
      > (case p_plan when 'solo' then 0 else greatest(1, public.front_desk_seat_limit(p_studio)) end) then blocker := 'seat_limit'; end if;
    if blocker is not null then return jsonb_build_object('state',blocker); end if;
  end if;
  if a.id is null then
    -- 35 minutes since the last try, which can open a new Checkout: it closes after 31, and its payment message can follow.
    if exists (select 1 from public.hone_signup_attempts o where o.target_studio_id=p_studio and o.user_id<>p_user and o.state='open'
               and (o.held_at is not null or o.last_activity_at > now() - interval '35 minutes')) then
      return jsonb_build_object('state','other_owner_paying'); end if;
    select left(btrim(s.name), 100) into studio_name from public.studios s where s.id=p_studio;
    insert into public.hone_signup_attempts(user_id,plan,studio_name,owner_name,owner_email,intent,request_id,payment_country,target_studio_id)
    values(p_user,p_plan,coalesce(nullif(studio_name,''),'Studio'),btrim(p_owner),verified_email,'existing',p_request,country,p_studio) returning * into a;
  elsif a.target_studio_id = p_studio then
    update public.hone_signup_attempts set last_activity_at=now() where id=a.id and state='open';
  end if;
  if a.target_studio_id = p_studio then perform public.hone_stamp_signup_consent(a.id); end if;
  return jsonb_build_object('id',a.id,'state',a.state,'plan',a.plan,'country',a.payment_country,'email',a.owner_email,'intent',a.intent,
    'request',a.request_id,'target',a.target_studio_id,'held',a.held_at is not null,
    'created',floor(extract(epoch from a.created_at)),'session',a.session_id,'url',a.session_url);
end $$;

-- A. The payment of such a purchase. The caller holds the purchase's row.
create function public.hone_finish_studio_plan(p_attempt uuid, p_invoice text, p_customer text, p_subscription text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_signup_attempts;
  reason text;
  outcome text;
begin
  select * into strict a from public.hone_signup_attempts where id=p_attempt;
  perform public.hone_lock_studio_plan(a.target_studio_id);
  if exists (select 1 from public.hone_signup_attempts where studio_id=a.target_studio_id and state='paid')
    or not exists (select 1 from public.practitioners where user_id=a.user_id and studio_id=a.target_studio_id and role='owner' and active) then
    reason := 'studio_unavailable';
  else
    reason := nullif(public.hone_paid_attempt_blocker(a.plan, a.target_studio_id, a.payment_country), 'studio_has_agreement');
  end if;
  if reason is null then
    outcome := public.hone_finish_paid_attempt(a.id, a.target_studio_id, p_invoice, p_customer, p_subscription);
    if outcome <> 'refused_currency' then return outcome; end if;
    reason := 'studio_currency';
  end if;
  update public.hone_signup_attempts set held_at=now(), held_reason=reason, held_invoice=p_invoice,
    customer_id=p_customer, subscription_id=p_subscription, session_url=null, last_activity_at=now() where id=a.id;
  return 'held';
end $$;

-- C. True when the purchase now pays for another studio.
create function public.use_hone_checkout_for_another_studio(p_attempt uuid, p_user uuid, p_request uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_request is null then return false; end if;
  update public.hone_signup_attempts set intent='another', request_id=p_request
   where id=p_attempt and user_id=p_user and state='open' and held_at is null and intent='first'
     and exists (select 1 from public.practitioners p where p.user_id=p_user and p.role='owner' and p.active);
  return found;
end $$;

-- E. The studio is the one the purchase names, or the only one it could pay for. Null when no payment is held.
create function public.hone_held_purchase(p_attempt uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('reason', a.held_reason, 'intent', a.intent,
    'studio', coalesce(a.target_studio_id, case when cardinality(c.studios) = 1 then c.studios[1] end))
  from public.hone_signup_attempts a
  cross join lateral (select public.hone_paid_attempt_candidates(a.user_id, a.owner_email) as studios) c
  where a.id = p_attempt and a.state = 'open' and a.held_at is not null;
$$;

-- A. One read in each of two functions changes; the rest of each body stays what it is.
do $migration$
declare
  v_change record;
  v_definition text;
begin
  for v_change in select * from (values
    ('public.apply_hone_billing_invoice(text,uuid,uuid,text,text,text,text,text,timestamptz)',
      $b$if a.intent = 'another' then$b$,
      $b$if a.intent = 'existing' then
      return public.hone_finish_studio_plan(a.id, p_invoice, p_customer, p_subscription);
    end if;
    if a.intent = 'another' then$b$),
    ('public.resolve_held_hone_signup(uuid,text,uuid,text)',
      $c$if p_action = 'bind' then
    select email into strict verified_email from auth.users where id=a.user_id and email_confirmed_at is not null;
    if not (p_studio = any(public.hone_paid_attempt_candidates(a.user_id, verified_email)))
       or public.hone_paid_attempt_blocker(a.plan, p_studio, a.payment_country) is not null then return 'refused'; end if;$c$,
      $c$if a.intent = 'existing' and (p_action <> 'bind' or p_studio is distinct from a.target_studio_id) then return 'refused'; end if;
  if p_action = 'bind' then
    select email into strict verified_email from auth.users where id=a.user_id and email_confirmed_at is not null;
    if not (p_studio = any(public.hone_paid_attempt_candidates(a.user_id, verified_email)))
       or nullif(public.hone_paid_attempt_blocker(a.plan, p_studio, a.payment_country),
                 case when a.intent = 'existing' then 'studio_has_agreement' end) is not null then return 'refused'; end if;$c$)
  ) as c(signature, before, after) loop
    select pg_get_functiondef(p.oid) into v_definition from pg_proc p where p.oid = to_regprocedure(v_change.signature) and p.prosecdef;
    if v_definition is null or length(v_definition) - length(replace(v_definition, v_change.before, '')) <> length(v_change.before) then
      raise exception '0601: % differs from the reviewed implementation', v_change.signature using errcode = '23514';
    end if;
    execute replace(v_definition, v_change.before, v_change.after);
  end loop;
end;
$migration$;

-- D.
drop trigger hone_revoke_team_invitations_on_purchase on public.hone_signup_attempts;
create trigger hone_revoke_team_invitations_on_purchase
  after update of state on public.hone_signup_attempts
  for each row when (new.state = 'paid' and old.state is distinct from 'paid' and new.intent <> 'existing')
  execute function public.hone_revoke_team_invitations_on_purchase();

revoke all on function public.hone_lock_studio_plan(uuid), public.hone_finish_studio_plan(uuid,text,text,text),
  public.claim_hone_studio_plan(uuid,uuid,text,uuid,text,text), public.use_hone_checkout_for_another_studio(uuid,uuid,uuid),
  public.hone_held_purchase(uuid) from public, anon, authenticated, service_role;
grant execute on function public.claim_hone_studio_plan(uuid,uuid,text,uuid,text,text),
  public.use_hone_checkout_for_another_studio(uuid,uuid,uuid), public.hone_held_purchase(uuid) to service_role;
comment on function public.claim_hone_studio_plan(uuid,uuid,text,uuid,text,text) is
  '0601. Opens or returns an owner''s purchase of a plan for the studio they already have. service_role only.';

commit;
