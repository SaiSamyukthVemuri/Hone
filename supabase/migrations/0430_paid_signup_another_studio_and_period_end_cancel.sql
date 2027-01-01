-- 0430 (HON-70, Sam's signup feedback of 6 Dec): an explicit second studio, end-of-period cancellation with undo, a
-- once-per-studio "Welcome to Hone" email, and Front Desk switched on for NEWLY provisioned Studio-plan studios.
-- 0387, 0389, 0406 and 0424 are applied on the sandbox and stay frozen: this file adds columns, a table and commands, and
-- replaces functions with CREATE OR REPLACE (grants are kept). Behaviour is proved in
-- tests/db/paid-signup-followups-0430.db.test.ts; the source contract in tests/migrations/paid-signup-followups-0430.test.ts.
--
-- A. ANOTHER STUDIO, NEVER BY ACCIDENT. An attempt now has an intent: 'first' (the ordinary signup, unchanged) or 'another'
--    (an owner asked for an additional studio). The invariant: an account has at most one live FIRST signup (0387's index,
--    narrowed to intent 'first', is the same guarantee) and at most one OPEN attempt of any kind, so never two checkouts in
--    flight. An 'another' attempt exists only through claim_hone_another_studio with the request token of the owner's
--    explicit choice, and the same token always returns the same attempt: a double submit, the back button and a
--    returning tab reach that attempt (or the one already open), never a new one. Its first paid invoice provisions ONE
--    new studio; R1 of 0424 (the attempt lock, already_provisioned, held stays held, duplicates) is unchanged.
-- B. FRONT DESK FOR NEW STUDIO-PLAN STUDIOS. hone_finish_paid_attempt lists a studio it PROVISIONED on the Studio plan in
--    the per-studio front_desk list. Nothing else is listed or delisted; the platform mode, the operator's activation
--    control, is not touched. The included receptionist seat already comes from 0387's plan sync.
-- C. WELCOME TO HONE, ONCE PER STUDIO. studio_welcome_emails holds one row per studio, owed by paid provisioning (in the
--    studio's own transaction) or by the admin create action (owe_studio_welcome_email). claim/finish lease it; 'sent' is
--    terminal. The provider idempotency key is the row's delivery_key, kept across retries of an ambiguous send and
--    replaced only after a definite rejection, so a crash between the provider's acceptance and finish cannot send twice.
-- D. CANCEL AT THE END OF THE PAID PERIOD, WITH UNDO. cancel_at is the paid-through date while a cancellation is scheduled.
--    An owner's 'cancel' or 'resume' request is applied at Stripe (cancel_at_period_end true or false) and settled with
--    finish_hone_cancel_change; Stripe's own subscription updates are mirrored by record_hone_cancel_schedule, newest event
--    wins. Neither stamps canceled_at: the subscription's deletion at the period end does, through 0389's unchanged
--    record_hone_subscription_canceled, and that is what starts the lock, so the whole team keeps access until then.
--    A newly scheduled cancellation owes one 'cancel_scheduled' email showing the paid-through date. A scheduled
--    cancellation no longer suppresses the payment-failed and paused emails: the seven-day unpaid lock still applies.
--    A restart after the subscription ended (0389) starts the new subscription with no schedule.
-- E. REVIEW FIXES (Codex, 7 Dec). Policy acceptance: both purchase commands record the owner's acceptance of the current
--    Terms of Service and Privacy Policy on the open purchase, with the server's versions, exactly as
--    admin_accept_pending_invitation (0141) does for an invited owner; their only caller, the checkout server action,
--    refuses unless the owner ticked the unchecked-by-default box. A provisioned owner membership carries that acceptance
--    (Codex P2 4817689370). One owner-scoped lock serializes the admin path's owner
--    check-and-invite with paid provisioning's choice of studio (Codex P2 4818364629). The welcome email freezes its
--    payload per delivery key and stops ambiguous retries after 23 hours (Codex P2 4819923160, 4819923167).
begin;
set local lock_timeout = '5s';

alter table public.hone_signup_attempts
  add column intent text not null default 'first' check (intent in ('first','another')),
  add column request_id uuid unique,
  add column cancel_at timestamptz,
  add column cancel_state_at timestamptz,
  add column cancel_schedule_id uuid;
alter table public.hone_signup_attempts
  add constraint hone_signup_another_request check (intent = 'first' or request_id is not null);
-- E. The owner's acceptance of the current policies, recorded by the server when they continue to payment.
alter table public.hone_signup_attempts
  add column terms_accepted_at timestamptz,
  add column terms_version text,
  add column privacy_accepted_at timestamptz,
  add column privacy_version text,
  add constraint hone_signup_attempts_consent_shape check (
    (terms_accepted_at is null) = (terms_version is null) and (privacy_accepted_at is null) = (privacy_version is null)
    and (terms_accepted_at is null) = (privacy_accepted_at is null));

-- A. The FIRST-signup guarantee of 0387, unchanged for intent 'first'; and one checkout in flight per account.
drop index public.hone_signup_one_purchase;
create unique index hone_signup_one_first on public.hone_signup_attempts(user_id) where intent = 'first' and state <> 'expired';
create unique index hone_signup_one_open on public.hone_signup_attempts(user_id) where state = 'open';

alter table public.hone_signup_attempts drop constraint hone_signup_attempts_change_target_check;
alter table public.hone_signup_attempts
  add constraint hone_signup_attempts_change_target_check check (change_target in ('solo','studio','cancel','resume'));
alter table public.hone_subscription_notices drop constraint hone_subscription_notices_kind_check;
alter table public.hone_subscription_notices
  add constraint hone_subscription_notices_kind_check check (kind in ('receipt','warning','paused','cancel_scheduled'));

-- C. One row per studio, ever. No client role has any access; the service-role commands below are the only way in.
create table public.studio_welcome_emails (
  studio_id uuid primary key references public.studios(id) on delete cascade,
  plan text not null check (plan in ('solo','studio')),
  source text not null check (source in ('paid','admin')),
  status text not null default 'pending' check (status in ('pending','sending','sent','unconfirmed')),
  delivery_key uuid not null default gen_random_uuid(),
  lease uuid,
  lease_until timestamptz,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  -- Codex P2 4819923160 / 4819923167: the exact message first handed to the provider under delivery_key, and when. Every
  -- retry under that key sends these bytes, so the provider deduplicates it instead of seeing a changed payload; a
  -- definite rejection clears both with the key. Past 23 hours from first_send_at the key may be forgotten (Resend keeps
  -- 24), so the row becomes 'unconfirmed' (may have been sent) and is never re-sent: 0413's rule for signup alerts.
  payload jsonb check (payload is null or jsonb_typeof(payload) = 'object'),
  first_send_at timestamptz,
  constraint studio_welcome_emails_sent_shape check ((status = 'sent') = (sent_at is not null))
);
alter table public.studio_welcome_emails enable row level security;
revoke all on public.studio_welcome_emails from public, anon, authenticated, service_role;
comment on table public.studio_welcome_emails is
  'One row per studio: whether its owner''s one "Welcome to Hone" email was owed, is being sent or was sent (0430). Service-role commands only.';

-- A. The first signup's lookup is narrowed to intent 'first'; everything else is 0387's.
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

-- A. 0424's apply, with one branch: an 'another' attempt provisions a new studio (see the header).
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

-- B, C. 0424's finish, plus the welcome email row and the Front Desk listing for a PROVISIONED studio only.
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

-- D. 0406's request, plus 'resume' and the scheduled-cancellation answers.
create or replace function public.request_hone_subscription_change(p_studio uuid,p_target text,p_version uuid,p_team_version text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.hone_signup_attempts;
begin
  if p_target is null or p_target not in ('solo','studio','cancel','resume') then return null; end if;
  select * into a from public.hone_signup_attempts where studio_id=p_studio and state='paid'
    and public.is_studio_owner(p_studio) for update;
  if not found then return null; end if;
  if a.canceled_at is not null then return jsonb_build_object('result','canceled'); end if;
  if p_target='solo' and a.user_id<>auth.uid() then
    return jsonb_build_object('result','billing_owner'); end if;
  if a.change_target=p_target then return jsonb_build_object('result','pending','id',a.change_id); end if;
  -- 0430: cancellation is scheduled for the end of the paid period. Asking again changes nothing; undo is 'resume', only
  -- while the end date is still ahead; a tier change waits until the owner undoes the scheduled cancellation.
  if a.change_target is null and p_target='cancel' and a.cancel_at is not null then
    return jsonb_build_object('result','scheduled','cancel_at',a.cancel_at); end if;
  if a.change_target is null and p_target='resume' and (a.cancel_at is null or a.cancel_at<=now()) then
    return jsonb_build_object('result','unchanged'); end if;
  if a.change_target is null and p_target in ('solo','studio') and a.cancel_at is not null then
    return jsonb_build_object('result','cancel_scheduled'); end if;
  if a.change_id is distinct from p_version or a.change_target is not null then
    return jsonb_build_object('result','stale'); end if;
  if p_target=a.plan then return jsonb_build_object('result','unchanged'); end if;
  if p_target='solo' and (p_team_version is null or
      p_team_version is distinct from (public.my_hone_solo_impact(p_studio)->>'version')) then
    return jsonb_build_object('result','team_changed');
  end if;
  if p_target in ('solo','studio') and exists(select from public.hone_renewal_invoices where attempt_id=a.id and former_subscription is null and not paid and failed_at is not null)
    then return jsonb_build_object('result','overdue'); end if;
  update public.hone_signup_attempts set change_id=gen_random_uuid(),change_target=p_target,retry_change_at=now()
    where id=a.id returning * into a;
  return jsonb_build_object('result','pending','id',a.change_id);
end $$;

-- D. 0389's status: a scheduled cancellation is 'canceling' with its date; an unpaid invoice is shown first.
create or replace function public.my_hone_billing_status(p_studio uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('plan', a.plan,
    'change_id',a.change_id,'pending',a.change_target,'canceled_at',a.canceled_at,'cancel_at',a.cancel_at,
    'overdue', overdue.invoice_id is not null, 'deadline', overdue.deadline, 'status', case
      when a.canceled_at is not null then 'canceled'
      when overdue.invoice_id is not null and now() >= overdue.deadline then 'paused'
      when overdue.invoice_id is not null then 'past_due'
      when a.cancel_at is not null or a.change_target='cancel' then 'canceling'
      else 'active' end)
  from public.hone_signup_attempts a
  left join lateral (
    select i.invoice_id, i.failed_at + interval '168 hours' as deadline
    from public.hone_renewal_invoices i
    where i.attempt_id=a.id and i.former_subscription is null and not i.paid and i.failed_at is not null
    order by i.failed_at, i.invoice_id limit 1
  ) overdue on true
  where a.studio_id=p_studio and exists (select 1 from public.practitioners p where p.studio_id=a.studio_id
    and p.user_id=auth.uid() and p.role='owner' and p.active);
$$;

-- D. 0389's due notices: cancel_scheduled added (deadline is the paid-through date, which authorize binds); a scheduled
-- cancellation no longer suppresses warning and paused; cancel_at is appended for the email copy, and studio_id so each
-- email's link opens the billed studio (an owner of several studios lands on the right one, #1878).
create or replace view public.hone_due_subscription_notices with (security_invoker=true) as
select n.id, n.kind, n.invoice_id, a.customer_id, coalesce(n.former_subscription,a.subscription_id) as subscription_id, a.plan,
  u.email as recipient, s.timezone,
  case when n.kind='cancel_scheduled' then a.cancel_at else i.failed_at + interval '168 hours' end as deadline,
  a.cancel_at, a.studio_id
from public.hone_subscription_notices n
join public.hone_signup_attempts a on a.id=n.attempt_id and a.state='paid'
join auth.users u on u.id=a.user_id and u.email_confirmed_at is not null
join public.studios s on s.id=a.studio_id
left join public.hone_renewal_invoices i on i.invoice_id=n.invoice_id and i.attempt_id=a.id
where n.sent_at is null and exists (
  select 1 from public.practitioners p where p.studio_id=a.studio_id
    and p.user_id=u.id and p.active and p.role='owner'
) and (n.kind='receipt' or (
  n.kind='cancel_scheduled' and n.former_subscription is null and a.canceled_at is null and a.cancel_at is not null
  and n.invoice_id=a.cancel_schedule_id::text
) or (
  n.kind in ('warning','paused') and
  n.former_subscription is null and a.canceled_at is null and i.former_subscription is null and not i.paid and i.failed_at is not null
  and (n.kind='paused') = (now() >= i.failed_at + interval '168 hours')
  and not exists (
    select 1 from public.hone_renewal_invoices older where older.attempt_id=a.id and older.former_subscription is null and not older.paid
    and (older.failed_at,older.invoice_id) < (i.failed_at,i.invoice_id)
  )
  and not exists (
    select 1 from public.hone_subscription_notices prior
    join public.hone_renewal_invoices prior_invoice on prior_invoice.invoice_id=prior.invoice_id
    where prior.attempt_id=a.id and prior.former_subscription is null and prior.kind='paused' and prior.sent_at is not null
      and prior.invoice_id<>i.invoice_id and prior_invoice.failed_at<=i.failed_at
      and (prior_invoice.settled_at is null or prior_invoice.settled_at >= i.failed_at + interval '168 hours')
  )
));

-- D. 0389's restart after a cancellation, which now also clears the ended subscription's schedule.
create or replace function public.apply_hone_restart_invoice(p_event text,p_attempt uuid,p_user uuid,p_plan text,
    p_customer text,p_subscription text,p_invoice text,p_kind text,p_event_at timestamptz,p_restart uuid)
returns text language plpgsql security definer set search_path='' as $$
declare a public.hone_signup_attempts;
begin
  select * into a from public.hone_signup_attempts where id=p_attempt for update;
  if not found or a.user_id<>p_user or a.customer_id<>p_customer or a.state<>'paid' then return 'refused'; end if;
  if a.subscription_id=p_subscription then
    return public.apply_hone_billing_invoice(p_event,p_attempt,p_user,p_plan,p_customer,p_subscription,p_invoice,p_kind,p_event_at);
  end if;
  if a.canceled_at is null or a.restart_id is distinct from p_restart or p_restart is null or a.plan<>p_plan
     or not exists(select from public.practitioners where studio_id=a.studio_id and user_id=p_user and role='owner' and active)
    then return 'refused'; end if;
  if p_kind<>'initial_paid' then return 'retry_after_initial'; end if;
  if nullif(p_subscription,'') is null or nullif(p_invoice,'') is null then return 'refused'; end if;
  insert into public.hone_billing_events values(p_event) on conflict do nothing;
  if not found then return 'duplicate'; end if;
  update public.hone_renewal_invoices set former_subscription=a.subscription_id where attempt_id=a.id and former_subscription is null;
  update public.hone_subscription_notices set former_subscription=a.subscription_id where attempt_id=a.id and former_subscription is null;
  -- 0430: the ended subscription's cancellation schedule ends with it; the new subscription starts unscheduled.
  update public.hone_signup_attempts set subscription_id=p_subscription,canceled_at=null,
      change_id=gen_random_uuid(),restart_id=null,restart_started_at=null,
      cancel_at=null,cancel_state_at=null,cancel_schedule_id=null where id=a.id;
  insert into public.hone_subscription_notices(attempt_id,invoice_id,kind) values(a.id,p_invoice,'receipt');
  return 'restarted';
end $$;

-- A. An owner's explicit request for ANOTHER studio. The token is the request id of that one choice: the same token returns
-- the same attempt in any state; any other OPEN attempt of the account is returned instead of a new one. The account row
-- is locked first, as claim_hone_signup does, so two concurrent requests are serialized.
create function public.claim_hone_another_studio(p_user uuid, p_plan text, p_request uuid, p_studio text, p_owner text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_signup_attempts;
  verified_email text;
begin
  if p_plan is null or p_plan not in ('solo','studio') or p_request is null then
    return jsonb_build_object('state','ineligible'); end if;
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
    insert into public.hone_signup_attempts(user_id,plan,studio_name,owner_name,owner_email,intent,request_id)
    values(p_user,p_plan,btrim(p_studio),btrim(p_owner),verified_email,'another',p_request) returning * into a;
  end if;
  perform public.hone_stamp_signup_consent(a.id);
  return jsonb_build_object('id',a.id,'state',a.state,'plan',a.plan,'email',a.owner_email,'intent',a.intent,
    'request',a.request_id,'studio',a.studio_id,
    'created',floor(extract(epoch from a.created_at)),'session',a.session_id,'url',a.session_url);
end $$;

-- C. The admin create action owes the welcome email for the studio it just made (its owner is invited, not yet a member).
create function public.owe_studio_welcome_email(p_studio uuid, p_plan text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_plan is null or p_plan not in ('solo','studio') then return false; end if;
  insert into public.studio_welcome_emails(studio_id, plan, source) values (p_studio, p_plan, 'admin') on conflict do nothing;
  return found;
end $$;

-- C. Lease one owed welcome email (p_studio null: the oldest due one). The recipient is the studio's active owner, or, for
-- an admin-made studio whose owner has not accepted yet, the pending OWNER invitation; for that one the email's setup
-- link is the invitation's acceptance page. 'sent' is never claimed again, and a row is retried at most ten times.
create function public.claim_studio_welcome_email(p_studio uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  w public.studio_welcome_emails;
  token uuid := gen_random_uuid();
  studio_name text;
  recipient text;
  owner_name text;
  invited boolean := false;
begin
  -- Past the provider's key window: a lapsed send may have been accepted under a key the provider no longer remembers.
  update public.studio_welcome_emails set status='unconfirmed', lease=null, lease_until=null
   where status='sending' and (lease_until is null or lease_until < now())
     and first_send_at <= now() - interval '23 hours';
  select * into w from public.studio_welcome_emails
   where (p_studio is null or studio_id=p_studio) and status in ('pending','sending') and attempts < 10
     and (lease_until is null or lease_until < now())
     and (first_send_at is null or first_send_at > now() - interval '23 hours')
   order by coalesce(lease_until, created_at), studio_id limit 1 for update skip locked;
  if not found then return null; end if;
  update public.studio_welcome_emails set status='sending', lease=token, lease_until=now()+interval '10 minutes',
    attempts=attempts+1 where studio_id=w.studio_id;
  select s.name into studio_name from public.studios s where s.id=w.studio_id;
  select p.email, p.display_name into recipient, owner_name from public.practitioners p
   where p.studio_id=w.studio_id and p.role='owner' and p.active and p.user_id is not null order by p.created_at limit 1;
  if recipient is null then
    select i.email, i.display_name into recipient, owner_name from public.pending_invitations i
     where i.studio_id=w.studio_id and i.role='owner' and i.status='pending' order by i.created_at limit 1;
    invited := recipient is not null;
  end if;
  return jsonb_build_object('studio',w.studio_id,'studio_name',studio_name,'plan',w.plan,'source',w.source,
    'recipient',recipient,'owner_name',owner_name,'invited',invited,'delivery_key',w.delivery_key,'lease',token);
end $$;

-- C. Freeze the message for this row's delivery key (Codex P2 4819923160): the first call stores the payload and the first
-- send time; every later call under the same key returns the STORED payload, which is what the sender hands the provider.
-- Null when the lease is not this caller's or the 23-hour key window has passed.
create function public.freeze_studio_welcome_email(p_studio uuid, p_lease uuid, p_payload jsonb) returns jsonb
language sql security definer set search_path = '' as $$
  update public.studio_welcome_emails set
    payload = coalesce(payload, p_payload),
    first_send_at = coalesce(first_send_at, now())
  where studio_id = p_studio and lease = p_lease and status = 'sending' and lease_until > now()
    and jsonb_typeof(p_payload) = 'object'
    and (first_send_at is null or first_send_at > now() - interval '23 hours')
  returning payload;
$$;

-- C. Settle a leased welcome email. Sent is terminal. A definite rejection returns it to pending with a NEW delivery key
-- (and no frozen payload) after a short wait; an ambiguous send is never finished here, so its lease lapses and the retry
-- reuses the same key and the same frozen payload.
create function public.finish_studio_welcome_email(p_studio uuid, p_lease uuid, p_sent boolean) returns boolean
language sql security definer set search_path = '' as $$
  with settled as (
    update public.studio_welcome_emails set
      status = case when p_sent then 'sent' else 'pending' end,
      sent_at = case when p_sent then now() end,
      delivery_key = case when p_sent then delivery_key else gen_random_uuid() end,
      payload = case when p_sent then payload end,
      first_send_at = case when p_sent then first_send_at end,
      lease = null,
      lease_until = case when p_sent then null else now() + interval '5 minutes' end
    where studio_id = p_studio and lease = p_lease and status = 'sending' and p_sent is not null
    returning studio_id)
  select exists(select 1 from settled);
$$;

-- D. The one writer of the cancellation schedule. Newest Stripe state wins (p_event_at); a canceled subscription is
-- final. A schedule that STARTS owes one confirmation email; a pending cancel or resume request that this state already
-- reflects is settled, so a lost worker settlement cannot strand it.
create function public.hone_set_cancel_schedule(p_attempt uuid, p_cancel_at timestamptz, p_event_at timestamptz)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_signup_attempts;
  schedule uuid;
begin
  if p_event_at is null then return false; end if;
  select * into a from public.hone_signup_attempts where id=p_attempt and state='paid' for update;
  if not found or a.canceled_at is not null or (a.cancel_state_at is not null and p_event_at < a.cancel_state_at) then
    return false; end if;
  schedule := case when p_cancel_at is not null and a.cancel_at is null then gen_random_uuid() else a.cancel_schedule_id end;
  update public.hone_signup_attempts set cancel_at=p_cancel_at, cancel_state_at=p_event_at, cancel_schedule_id=schedule,
    change_target = case when (change_target='cancel' and p_cancel_at is not null)
                          or (change_target='resume' and p_cancel_at is null) then null else change_target end,
    retry_change_at = case when (change_target='cancel' and p_cancel_at is not null)
                            or (change_target='resume' and p_cancel_at is null) then null else retry_change_at end
   where id=a.id;
  if p_cancel_at is not null and a.cancel_at is null then
    insert into public.hone_subscription_notices(attempt_id, invoice_id, kind) values (a.id, schedule::text, 'cancel_scheduled')
      on conflict do nothing;
  end if;
  return true;
end $$;

-- D. Settle an owner's cancel or resume request after Stripe answered. Applied: the schedule is what Stripe now holds
-- (p_cancel_at, null after a resume). Refused: the request is dropped and nothing else changes.
create function public.finish_hone_cancel_change(p_id uuid, p_applied boolean, p_cancel_at timestamptz, p_event_at timestamptz)
returns boolean language plpgsql security definer set search_path = '' as $$
declare a public.hone_signup_attempts;
begin
  select * into a from public.hone_signup_attempts where change_id=p_id and change_target in ('cancel','resume') for update;
  if not found then return false; end if;
  if p_applied then
    if (a.change_target='cancel') <> (p_cancel_at is not null) then raise exception 'cancel_schedule_mismatch'; end if;
    perform public.hone_set_cancel_schedule(a.id, p_cancel_at, p_event_at);
  end if;
  update public.hone_signup_attempts set change_target=null, retry_change_at=null
   where id=a.id and change_id=p_id and change_target in ('cancel','resume');
  return true;
end $$;

-- D. Stripe's customer.subscription.updated, refetched and bound to its attempt and user: mirror the schedule.
create function public.record_hone_cancel_schedule(p_subscription text, p_customer text, p_attempt uuid, p_user uuid,
  p_cancel_at timestamptz, p_event_at timestamptz)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.hone_signup_attempts where id=p_attempt and user_id=p_user and subscription_id=p_subscription
    and customer_id=p_customer and state='paid';
  if not found then return false; end if;
  return public.hone_set_cancel_schedule(p_attempt, p_cancel_at, p_event_at);
end $$;

-- E (Codex P2 4817689370). The owner ticked the current-policies box when continuing to payment (the checkout server
-- action refuses otherwise): record it on their OPEN purchase, with the server's current versions, never the browser's.
-- Each continue is a fresh acceptance; a paid or expired purchase is never restamped. Internal: no role may call it.
create function public.hone_stamp_signup_consent(p_attempt uuid) returns void
language sql security definer set search_path = '' as $$
  update public.hone_signup_attempts set terms_accepted_at = now(), terms_version = public.current_terms_version(),
    privacy_accepted_at = now(), privacy_version = public.current_privacy_version()
   where id = p_attempt and state = 'open';
$$;

-- E (Codex P2 4818364629). One lock per owner email, taken by paid provisioning before it chooses a studio and by the admin
-- path's owner invitation. Internal: no role may call it.
create function public.hone_lock_owner_signup(p_email text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('hone_owner_signup:' || lower(btrim(coalesce(p_email, ''))), 0));
end $$;

-- E (Codex P2 4818364629). The admin new-studio path's owner invitation, atomic with its owner check. Under the owner lock
-- it re-reads what this email owns or is buying, ignoring the studio being created, and unless the operator confirmed a
-- second studio it refuses rather than invite: a paid signup that completed after the page's own check is seen here. A
-- purchase still open is then bound to this studio by the invitation (0424), never provisioned as another.
create function public.hone_admin_invite_studio_owner(p_studio uuid, p_email text, p_display_name text, p_second_studio boolean)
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

revoke all on function public.claim_hone_another_studio(uuid,text,uuid,text,text),
  public.owe_studio_welcome_email(uuid,text), public.claim_studio_welcome_email(uuid),
  public.finish_studio_welcome_email(uuid,uuid,boolean), public.hone_set_cancel_schedule(uuid,timestamptz,timestamptz),
  public.finish_hone_cancel_change(uuid,boolean,timestamptz,timestamptz),
  public.record_hone_cancel_schedule(text,text,uuid,uuid,timestamptz,timestamptz),
  public.freeze_studio_welcome_email(uuid,uuid,jsonb), public.hone_stamp_signup_consent(uuid),
  public.hone_lock_owner_signup(text), public.hone_admin_invite_studio_owner(uuid,text,text,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_hone_another_studio(uuid,text,uuid,text,text),
  public.owe_studio_welcome_email(uuid,text), public.claim_studio_welcome_email(uuid),
  public.finish_studio_welcome_email(uuid,uuid,boolean), public.finish_hone_cancel_change(uuid,boolean,timestamptz,timestamptz),
  public.record_hone_cancel_schedule(text,text,uuid,uuid,timestamptz,timestamptz),
  public.freeze_studio_welcome_email(uuid,uuid,jsonb), public.hone_admin_invite_studio_owner(uuid,text,text,boolean)
  to service_role;

commit;
