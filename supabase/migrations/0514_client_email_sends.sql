-- 0514. Client email send claims, and the switch for the declined-fee-charge client email (Linear HON-285).
-- ORDER: apply this BEFORE the application change ships
--
-- WHY. Stage 4 client emails are keyed by things other than an appointment: a payment attempt, a card, a form version, an
-- invitation. The existing claim pair (claim_email_send / record_email_result, 0080 and 0098) is keyed by appointment id and a
-- fixed column per email type, so it cannot dedupe them. This adds one shared claim store keyed by
-- (studio_id, template_key, dedupe_key), plus an optional suppression key so that two different emails about the same card
-- (a declined charge now, a card update request later) are not sent within a chosen window.
--
-- WHAT THE TABLE HOLDS. No recipient, subject, body, name or amount: only the studio, a template key, the dedupe key the caller
-- builds from internal ids (for example card_declined:<payment attempt id>), the suppression key (card:<Stripe payment method id>
-- or client:<client id>), the state and timestamps. Row-level security is on with no policy; only the service role reaches it,
-- and only through the two functions below.
--
-- THE SWITCH. studios.send_card_declined_email, default false, so no studio sends this email after the apply. Until the operator
-- approves the email for studios, only the service role may change it: a trigger refuses anon and authenticated (an owner's own
-- session), the same shape as the 0506 activation guard. A later migration relaxes the trigger when owners get the setting.
--
-- ROLLBACK. supabase/rollbacks/0514_client_email_sends.down.sql. It refuses while any studio has the switch on, then drops the
-- trigger, functions, table and column. Dropping the table forgets which emails were already sent.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.client_email_sends') is not null then
    raise exception '0514: public.client_email_sends already exists' using errcode = 'check_violation';
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'studios'
               and column_name = 'send_card_declined_email') then
    raise exception '0514: studios.send_card_declined_email already exists' using errcode = 'check_violation';
  end if;
end;
$$;

alter table public.studios add column send_card_declined_email boolean not null default false;

create function public.guard_send_card_declined_email() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if new.send_card_declined_email is distinct from old.send_card_declined_email
     and current_user in ('anon', 'authenticated') then
    raise exception 'send_card_declined_email is operator-controlled; role % may not change it', current_user
      using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function public.guard_send_card_declined_email() from public, anon, authenticated, service_role;
create trigger studios_guard_send_card_declined_email
  before update of send_card_declined_email on public.studios
  for each row execute function public.guard_send_card_declined_email();

create table public.client_email_sends (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null references public.studios(id) on delete cascade,
  template_key text not null check (template_key ~ '^[a-z][a-z0-9_]{1,62}$'),
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 200),
  suppress_key text check (suppress_key is null or char_length(suppress_key) between 1 and 200),
  status text not null check (status in ('claimed', 'sent', 'failed')),
  attempts integer not null default 1 check (attempts between 1 and 3),
  first_claimed_at timestamptz not null default now(),
  claimed_at timestamptz not null default now(),
  sent_at timestamptz,
  updated_at timestamptz not null default now(),
  check ((status = 'sent') = (sent_at is not null)),
  constraint client_email_sends_once unique (studio_id, template_key, dedupe_key)
);
create index client_email_sends_suppress_idx
  on public.client_email_sends (studio_id, suppress_key, claimed_at)
  where suppress_key is not null;
alter table public.client_email_sends enable row level security;
revoke all on public.client_email_sends from public, anon, authenticated, service_role;
grant select on public.client_email_sends to service_role;

-- Returns 'claimed' (the caller sends, then records the result), 'duplicate' (already sent, or no longer retried), 'in_flight'
-- (another caller holds the claim and may still fail, so a caller that can come back should) or 'suppressed' (another email
-- with the same suppression key was sent, or claimed without a recorded result, inside the window).
-- A failed send, or a claim older than 5 minutes that never recorded a result, may be claimed again, at most 3 attempts
-- and only within 23 hours of the first.
create function public.claim_client_email_send(
  p_studio_id uuid,
  p_template_key text,
  p_dedupe_key text,
  p_suppress_key text,
  p_suppress_seconds integer
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_row public.client_email_sends%rowtype;
  v_found boolean;
begin
  if p_studio_id is null or p_template_key is null or p_dedupe_key is null then
    raise exception 'claim_client_email_send: studio, template key and dedupe key are required' using errcode = '22004';
  end if;
  if (p_suppress_key is null) <> (p_suppress_seconds is null)
     or (p_suppress_seconds is not null and (p_suppress_seconds < 1 or p_suppress_seconds > 31536000)) then
    raise exception 'claim_client_email_send: suppression key and window go together; window 1 s to 1 year' using errcode = '22023';
  end if;

  -- One claimant at a time per suppression key (or per dedupe key when there is none), so two different emails about the same
  -- card cannot both pass the suppression check.
  perform pg_advisory_xact_lock(hashtextextended(
    'client_email_sends:' || p_studio_id::text || ':' || coalesce('s:' || p_suppress_key, 'd:' || p_template_key || ':' || p_dedupe_key), 0));

  select * into v_row from public.client_email_sends
   where studio_id = p_studio_id and template_key = p_template_key and dedupe_key = p_dedupe_key
   for update;
  v_found := found;
  if v_found then
    if v_row.status = 'claimed' and v_row.claimed_at > v_now - interval '5 minutes' then
      return 'in_flight';
    end if;
    -- The provider forgets an idempotency key after 24 hours, so a try that may have arrived is not repeated past 23.
    if v_row.status = 'sent' or v_row.attempts >= 3 or v_row.first_claimed_at <= v_now - interval '23 hours' then
      return 'duplicate';
    end if;
  end if;

  if p_suppress_key is not null and exists (
    select 1 from public.client_email_sends s
     where s.studio_id = p_studio_id
       and s.suppress_key = p_suppress_key
       and not (s.template_key = p_template_key and s.dedupe_key = p_dedupe_key)
       and (
         (s.status = 'sent' and s.sent_at > v_now - make_interval(secs => p_suppress_seconds))
         -- A claim with no recorded result may have been sent, so it suppresses for the whole window too.
         or (s.status = 'claimed' and s.claimed_at > v_now - make_interval(secs => p_suppress_seconds))
       )
  ) then
    return 'suppressed';
  end if;

  if v_found then
    update public.client_email_sends
       set status = 'claimed', attempts = v_row.attempts + 1, claimed_at = v_now, updated_at = v_now,
           suppress_key = p_suppress_key
     where id = v_row.id;
    return 'claimed';
  end if;

  insert into public.client_email_sends (studio_id, template_key, dedupe_key, suppress_key, status, attempts, first_claimed_at, claimed_at, updated_at)
  values (p_studio_id, p_template_key, p_dedupe_key, p_suppress_key, 'claimed', 1, v_now, v_now, v_now)
  on conflict on constraint client_email_sends_once do nothing;
  if not found then
    return 'in_flight';
  end if;
  return 'claimed';
end;
$$;

-- Records the outcome of a claimed send. Returns false when there is no claimed row to settle (never claimed, or already settled).
create function public.record_client_email_result(
  p_studio_id uuid,
  p_template_key text,
  p_dedupe_key text,
  p_sent boolean
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_now timestamptz := clock_timestamp();
begin
  if p_studio_id is null or p_template_key is null or p_dedupe_key is null or p_sent is null then
    raise exception 'record_client_email_result: every argument is required' using errcode = '22004';
  end if;
  update public.client_email_sends
     set status = case when p_sent then 'sent' else 'failed' end,
         sent_at = case when p_sent then v_now else null end,
         updated_at = v_now
   where studio_id = p_studio_id and template_key = p_template_key and dedupe_key = p_dedupe_key
     and status = 'claimed';
  return found;
end;
$$;

revoke execute on function public.claim_client_email_send(uuid, text, text, text, integer) from public, anon, authenticated, service_role;
revoke execute on function public.record_client_email_result(uuid, text, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.claim_client_email_send(uuid, text, text, text, integer) to service_role;
grant execute on function public.record_client_email_result(uuid, text, text, boolean) to service_role;

comment on table public.client_email_sends is
  'One row per client email send claim (HON-285). Holds ids and state only: no recipient, subject, body or amount.';
comment on column public.studios.send_card_declined_email is
  'Send the client an email when a late-cancellation or no-show fee charge is declined (HON-285). Default off; operator-controlled.';

commit;
