-- ORDER: apply this BEFORE the application change ships
-- 0437: a studio team's pending invitation never stops a self-serve purchase (AUD1878-06), and a self-serve studio's
-- booking page is kept out of search until an operator reviews it (AUD1878-07). Sam, 7 Dec.
--
-- A. Any studio owner can invite any address. Before this, a pending invitation for the buyer's address made
--    claim_hone_signup answer 'ineligible' and made a first paid invoice hold as 'owner_works_elsewhere', so any owner
--    could stop a stranger from buying a studio. Now only the OPERATOR's own owner invitation keeps its 0424 meaning:
--    it blocks a new claim, it is the studio a first purchase binds to, and it is still a reason to hold. A studio
--    team's invitation no longer blocks, and it is no longer a studio the purchase may bind to, so a team owner's
--    'owner' invitation cannot make a buyer pay for that team's studio.
--    Which is which is pending_invitations.operator_origin (Sam, 7 Dec, option B), not invited_by: an owner inserts
--    through the Data API (0007 "invitations_owner_insert") and could leave invited_by null. A BEFORE trigger lets
--    only the service role and definer functions (current_user postgres) set it; any other writer's insert OR update
--    leaves it false, so an owner cannot re-point an accepted operator invitation at a stranger by updating it back to
--    pending with a new email. A service_role insert of an owner invitation with no inviter is marked the operator's
--    (main's admin path, which predates the column). Owners' insert and update policies are unchanged. The operator path,
--    hone_admin_invite_studio_owner (0430), is restated to set it; existing PENDING rows with no inviter are
--    backfilled as the operator's (the rule this migration used before the column); no other row is marked.
--    When a purchase is paid (state becomes 'paid'), each pending TEAM invitation for the buyer's verified address to
--    another studio is revoked, with one admin_action_events row each. No email is sent: revoking an invitation has
--    never emailed the inviter, and this follows that.
--    The four functions are 0424/0430's text with only the operator_origin condition or column added (0424 and 0430
--    are sealed and not edited); tests/migrations/paid-signup-team-invitations-0437.test.ts pins that the rest is
--    unchanged.
-- B. studio_booking_page_reviews: one row per self-serve studio, made when the paid provisioning owes the studio its
--    welcome email (studio_welcome_emails.source = 'paid', 0430, one row per provisioned studio, ever). While the row's
--    reviewed_at is null the public booking page carries robots noindex. A separate table, not a studios column,
--    because owners may update their own studios row through the Data API (0001); this one is service-role only.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.claim_hone_signup(uuid,text,text,text)') is null
     or to_regprocedure('public.apply_hone_billing_invoice(text,uuid,uuid,text,text,text,text,text,timestamptz)') is null
     or to_regprocedure('public.hone_paid_attempt_candidates(uuid,text)') is null
     or to_regprocedure('public.hone_admin_invite_studio_owner(uuid,text,text,boolean)') is null
     or to_regclass('public.studio_welcome_emails') is null or to_regclass('public.hone_signup_attempts') is null
     or to_regclass('public.admin_action_events') is null then
    raise exception '0437: a paid-signup object this migration builds on is missing' using errcode = 'check_violation';
  end if;
  if to_regclass('public.studio_booking_page_reviews') is not null
     or exists (select 1 from information_schema.columns where table_schema = 'public'
                  and table_name = 'pending_invitations' and column_name = 'operator_origin')
     or to_regprocedure('public.hone_revoke_team_invitations_on_purchase()') is not null
     or to_regprocedure('public.hone_owe_booking_page_review()') is not null then
    raise exception '0437: an object this migration creates already exists' using errcode = 'check_violation';
  end if;
end;
$$;

-- A0. Who made an invitation: only the service role and definer functions can say "the operator". A service_role insert
--     of an OWNER invitation with no inviter is the operator's: that is main's admin path (app/admin/studios/new/actions.ts
--     before #1878's code), which inserts directly and sets neither column, so an operator invitation made between this
--     apply and #1878's deploy is still the operator's. No other path inserts that shape: an owner's team invitation goes
--     through the Data API as authenticated (and names invited_by), and definer functions run as postgres.
alter table public.pending_invitations add column operator_origin boolean not null default false;

create function public.hone_pending_invitation_origin_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user not in ('service_role', 'postgres') then
    new.operator_origin := false;
  elsif tg_op = 'INSERT' and current_user = 'service_role' and new.role = 'owner' and new.invited_by is null then
    new.operator_origin := true;
  end if;
  return new;
end;
$$;

create trigger hone_pending_invitation_origin_guard
  before insert or update on public.pending_invitations
  for each row execute function public.hone_pending_invitation_origin_guard();

update public.pending_invitations set operator_origin = true where invited_by is null and status = 'pending';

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
  insert into public.pending_invitations(studio_id, email, role, display_name, operator_origin) values (p_studio, p_email, 'owner', p_display_name, true);
  return 'invited';
end $$;

-- A. Only the operator's owner invitation (operator_origin) is a studio to bind to, or a reason to refuse or hold.
create or replace function public.hone_paid_attempt_candidates(p_user uuid, p_email text) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct c.studio_id order by c.studio_id), '{}') from (
    select p.studio_id from public.practitioners p where p.user_id = p_user and p.role = 'owner' and p.active
    union
    select i.studio_id from public.pending_invitations i
     where lower(i.email) = lower(p_email) and i.status = 'pending' and i.role = 'owner' and i.operator_origin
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
    or exists (select 1 from public.pending_invitations where lower(email)=lower(verified_email) and status='pending'
               and operator_origin)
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


-- A. On a paid purchase, revoke the buyer's pending team invitations to other studios, and record each.
create function public.hone_revoke_team_invitations_on_purchase() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  buyer_email text;
  inv record;
begin
  select u.email into buyer_email from auth.users u where u.id = new.user_id;
  if buyer_email is null then return new; end if;
  for inv in
    update public.pending_invitations i set status = 'revoked'
     where lower(i.email) = lower(buyer_email) and i.status = 'pending' and not i.operator_origin
       and i.studio_id is distinct from new.studio_id
    returning i.id, i.studio_id, i.role
  loop
    insert into public.admin_action_events(actor_email, actor_role, studio_id, target_type, target_id, action, outcome,
        source, metadata)
    values ('hone-billing', 'billing', inv.studio_id, 'pending_invitation', inv.id::text,
        'pending_invitation_revoked_on_purchase', 'succeeded', 'billing',
        jsonb_build_object('attempt_id', new.id::text, 'role', inv.role, 'purchased_studio_id', new.studio_id::text));
  end loop;
  return new;
end;
$$;

create trigger hone_revoke_team_invitations_on_purchase
  after update of state on public.hone_signup_attempts
  for each row when (new.state = 'paid' and old.state is distinct from 'paid')
  execute function public.hone_revoke_team_invitations_on_purchase();

-- B. A self-serve studio's booking page stays out of search until an operator marks it reviewed.
create table public.studio_booking_page_reviews (
  studio_id uuid primary key references public.studios(id) on delete cascade,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by text check (reviewed_by is null or length(btrim(reviewed_by)) between 1 and 320),
  constraint studio_booking_page_reviews_shape check ((reviewed_at is null) = (reviewed_by is null))
);
alter table public.studio_booking_page_reviews enable row level security;
revoke all on public.studio_booking_page_reviews from public, anon, authenticated, service_role;
grant select, update (reviewed_at, reviewed_by) on public.studio_booking_page_reviews to service_role;

create function public.hone_owe_booking_page_review() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.source = 'paid' then
    insert into public.studio_booking_page_reviews(studio_id) values (new.studio_id) on conflict do nothing;
  end if;
  return new;
end;
$$;

create trigger hone_owe_booking_page_review
  after insert on public.studio_welcome_emails
  for each row execute function public.hone_owe_booking_page_review();

revoke all on function public.hone_revoke_team_invitations_on_purchase() from public, anon, authenticated, service_role;
revoke all on function public.hone_owe_booking_page_review() from public, anon, authenticated, service_role;
revoke all on function public.hone_pending_invitation_origin_guard() from public, anon, authenticated, service_role;

comment on table public.studio_booking_page_reviews is
  'One row per self-serve studio (0437, AUD1878-07). While reviewed_at is null its public booking page is noindex. Service role only.';
comment on column public.pending_invitations.operator_origin is
  'True only for an invitation the operator made (admin path); only the service role or a definer function can set it (0437).';
comment on function public.hone_revoke_team_invitations_on_purchase() is
  'On a paid self-serve purchase, revokes the buyer''s pending team invitations to other studios and audits each (0437, AUD1878-06).';

commit;
