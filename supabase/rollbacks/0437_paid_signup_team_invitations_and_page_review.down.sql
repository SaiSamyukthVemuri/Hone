-- Reverts 0437: restores 0424/0430's invitation rules (any pending invitation blocks or binds) and drops the
-- purchase revoke trigger and the booking page review table. Invitations already revoked stay revoked.
begin;
set local lock_timeout = '5s';
drop trigger if exists hone_owe_booking_page_review on public.studio_welcome_emails;
drop function if exists public.hone_owe_booking_page_review();
drop table if exists public.studio_booking_page_reviews;
drop trigger if exists hone_revoke_team_invitations_on_purchase on public.hone_signup_attempts;
drop function if exists public.hone_revoke_team_invitations_on_purchase();
create or replace function public.hone_admin_invite_studio_owner(p_studio uuid, p_email text, p_display_name text, p_second_studio boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
begin
  if p_studio is null or v_email = '' or p_second_studio is null then return 'refused'; end if;
  perform public.hone_lock_owner_signup(v_email);
  if not exists (select 1 from public.studios s where s.id = p_studio) then return 'refused'; end if;
  if not p_second_studio and (
       exists (select 1 from public.studios s where s.id <> p_studio and (lower(s.owner_email) = v_email
         or exists (select 1 from public.practitioners p where p.studio_id = s.id and p.role = 'owner' and p.active
                    and lower(p.email) = v_email)))
    or exists (select 1 from public.hone_signup_attempts a where lower(a.owner_email) = v_email
         and (a.state in ('open','paid') or a.held_at is not null))) then
    return 'needs_confirmation';
  end if;
  insert into public.pending_invitations(studio_id, email, role, display_name) values (p_studio, p_email, 'owner', p_display_name);
  return 'invited';
end $$;

drop trigger if exists hone_pending_invitation_origin_guard on public.pending_invitations;
drop function if exists public.hone_pending_invitation_origin_guard();
alter table public.pending_invitations drop column if exists operator_origin;
create or replace function public.hone_paid_attempt_candidates(p_user uuid, p_email text) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct c.studio_id order by c.studio_id), '{}') from (
    select p.studio_id from public.practitioners p where p.user_id = p_user and p.role = 'owner' and p.active
    union
    select i.studio_id from public.pending_invitations i
     where lower(i.email) = lower(p_email) and i.status = 'pending' and i.role = 'owner'
  ) c
  where not exists (select 1 from public.hone_signup_attempts b where b.studio_id = c.studio_id and b.state = 'paid');
$$;

create or replace function public.claim_hone_signup(p_user uuid, p_plan text, p_studio text, p_owner text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_signup_attempts;
  verified_email text;
begin
  select email into verified_email from auth.users where id=p_user and email_confirmed_at is not null for update;
  if verified_email is null or exists (select 1 from public.practitioners where user_id=p_user and active)
    or exists (select 1 from public.studio_receptionists where user_id=p_user and active)
    or exists (select 1 from public.pending_invitations where lower(email)=lower(verified_email) and status='pending')
    then return jsonb_build_object('state','ineligible'); end if;
  select * into a from public.hone_signup_attempts where user_id=p_user and intent='first' and state <> 'expired';
  if found then
    update public.hone_signup_attempts set last_activity_at=now() where id=a.id;
  else
    insert into public.hone_signup_attempts(user_id,plan,studio_name,owner_name,owner_email)
    values(p_user,p_plan,btrim(p_studio),btrim(p_owner),verified_email) returning * into a;
  end if;
  perform public.hone_stamp_signup_consent(a.id);
  return jsonb_build_object('id',a.id,'state',a.state,'plan',a.plan,'email',a.owner_email,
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

commit;
