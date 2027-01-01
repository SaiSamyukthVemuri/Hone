-- ORDER: apply this BEFORE the application change ships
-- 0650 HON-93: who owns each studio's texting number at Twilio.
--
-- Hone works with two parent accounts at Twilio. 'legacy' is the one in use before this file. 'hone' is the commercial account: every new
-- studio, in Canada or the United States, gets a subaccount of its own there. The owner, the subaccount and the studio's verified country
-- are three separate facts on the sender. The application routes by the stored owner, never by the country, and uses no number whose owner is not known.
--
-- WHO WRITES THEM. The trigger below, when 0191's claim makes the row or claims it again before a number was bought: the studio's active
-- subaccount and its verified country (0214). No command takes the owner or the subaccount for a sender as a parameter, no API role can
-- write either table, and nothing is granted to a browser. Once written they never change for the life of the row.
--
-- OLDER SENDERS. Until this file there was one parent account, so every sender that holds a number now is 'legacy', whatever its country.
-- A sender that holds no number yet has no owner until its next claim. The shared number has no sender row; it is always 'legacy'.
--
-- NO SET-UP WITHOUT AN ACCOUNT. A claim for a studio that has no active subaccount is refused, so the application that ran before this
-- file cannot begin to buy a number that nobody would own afterwards. Only the release that makes subaccounts can set a number up.
--
-- TEXTS THAT COULD NOT BE CHECKED. An incoming text counts only after its signature was checked with the subaccount's key. When that key
-- could not be read, the account is marked here and its incoming texts are read from Twilio soon after. Every account in use is read four
-- times a day as well, for the case that Hone itself could not be reached. sms_inbound_receipts (0410) keeps each one from counting twice.
--
-- NO SECRET IS STORED. The application asks the parent account for a subaccount's token when it needs it.
--
-- LOCKS: brief ACCESS EXCLUSIVE on studio_sms_senders (a few rows).
begin;
set local lock_timeout = '5s';

create table public.studio_twilio_accounts (
  id               uuid primary key default gen_random_uuid(),
  studio_id        uuid unique references public.studios(id) on delete set null,
  reference        text not null unique default 'hone-' || gen_random_uuid()::text,
  account_sid      text unique,
  state            text not null default 'making',
  lease_token      uuid,
  lease_expires_at timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  inbound_unchecked_at    timestamptz,
  inbound_lease_until     timestamptz,
  inbound_checked_through timestamptz not null default now(),
  constraint studio_twilio_accounts_state_check check (state in ('making', 'active', 'suspended', 'closed')),
  constraint studio_twilio_accounts_sid_check check (account_sid ~ '^AC[0-9a-f]{32}$'),
  constraint studio_twilio_accounts_sid_when_made_check check ((state = 'making') = (account_sid is null)),
  constraint studio_twilio_accounts_lease_pair_check check ((lease_token is null) = (lease_expires_at is null))
);
comment on table public.studio_twilio_accounts is
  'HON-93 (0650): one Twilio subaccount for each studio, under Hone''s commercial account. reference is its name at Twilio, so one made but not saved is found again; it names no studio. Holds no token. A deleted studio leaves its row, because the subaccount still exists at Twilio.';

alter table public.studio_twilio_accounts enable row level security;
revoke all on table public.studio_twilio_accounts from public, anon, authenticated, service_role;

alter table public.studio_sms_senders
  add column account_owner text,
  add column account_sid text,
  add column account_country text,
  add constraint studio_sms_senders_account_owner_check check (account_owner in ('legacy', 'hone')),
  add constraint studio_sms_senders_account_sid_check check (account_sid is null or account_owner = 'hone'),
  add constraint studio_sms_senders_account_hone_complete_check
    check (account_owner is distinct from 'hone' or (account_sid is not null and account_country is not null));

comment on column public.studio_sms_senders.account_owner is
  'HON-93 (0650): the parent Twilio account that owns this sender: legacy (in use before 0650) or hone (the commercial account). Write-once. Null means not known; the application neither buys, reads nor texts for such a row.';
comment on column public.studio_sms_senders.account_sid is
  'HON-93 (0650): the studio''s own Twilio subaccount, for hone senders only. Write-once.';
comment on column public.studio_sms_senders.account_country is
  'HON-93 (0650): the studio''s verified country when the owner was written. It decides which forms the studio needs, never which account is used. Write-once.';

-- Every number held when this file is applied was bought in the one account there was. Released ones too: a late STOP or delivery report
-- can still arrive for them. 0191's guard refuses every change to a released sender, so it is off for this one statement. The table is
-- locked to everybody else from the alter table above until the commit, and an error puts the guard back with everything else.
alter table public.studio_sms_senders disable trigger studio_sms_senders_transition_guard;
update public.studio_sms_senders s
   set account_owner = 'legacy',
       account_country = (select j.payment_country from public.studio_payment_jurisdictions j where j.studio_id = s.studio_id)
 where s.phone_number_sid is not null;
alter table public.studio_sms_senders enable trigger studio_sms_senders_transition_guard;

create or replace function public.studio_sms_senders_account_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
  v_sid     text;
  v_country text;
begin
  if tg_op = 'UPDATE' and old.account_owner is not null then
    if (new.account_owner, new.account_sid, new.account_country)
       is distinct from (old.account_owner, old.account_sid, old.account_country) then
      raise exception 'studio_sms_senders: the owning account is write-once; another account is a new sender'
        using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if new.account_owner is not null or new.account_sid is not null or new.account_country is not null then
    raise exception 'studio_sms_senders: the owning account is written by the database only'
      using errcode = 'check_violation';
  end if;

  -- A new claim on which nothing was bought: its owner is known now, or there is no claim. A row with a number keeps an unknown owner.
  if new.status = 'provisioning' and new.phone_number_sid is null
     and (tg_op = 'INSERT' or new.provisioning_lease_generation > old.provisioning_lease_generation) then
    select a.account_sid, j.payment_country into v_sid, v_country
      from public.studio_twilio_accounts a
      join public.studio_payment_jurisdictions j on j.studio_id = a.studio_id
     where a.studio_id = new.studio_id and a.state = 'active' and j.payment_country in ('CA', 'US');
    if not found then
      raise exception 'studio_sms_senders: a number is set up only for a studio with an active Twilio subaccount of its own'
        using errcode = 'object_not_in_prerequisite_state';
    end if;
    new.account_owner := 'hone';
    new.account_sid := v_sid;
    new.account_country := v_country;
  end if;
  return new;
end;
$$;

create trigger studio_sms_senders_account_guard
  before insert or update on public.studio_sms_senders
  for each row execute function public.studio_sms_senders_account_guard();

-- One worker at a time makes a studio's subaccount. The answer names what to do: make (look for the reference at Twilio first), busy (somebody
-- else is at it), active, suspended, closed, or no_country.
create or replace function public.begin_studio_twilio_account(p_studio_id uuid, p_lease_token uuid)
returns table (result text, reference text, account_sid text)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_row public.studio_twilio_accounts%rowtype;
begin
  if p_studio_id is null or p_lease_token is null then
    return query select 'invalid_input'::text, null::text, null::text;
    return;
  end if;
  select a.* into v_row from public.studio_twilio_accounts a where a.studio_id = p_studio_id for update;
  if not found then
    if not exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id and j.payment_country in ('CA', 'US')) then
      return query select 'no_country'::text, null::text, null::text;
      return;
    end if;
    insert into public.studio_twilio_accounts (studio_id) values (p_studio_id) on conflict (studio_id) do nothing;
    select a.* into v_row from public.studio_twilio_accounts a where a.studio_id = p_studio_id for update;
  end if;
  if v_row.state <> 'making' then
    return query select v_row.state, v_row.reference, v_row.account_sid;
    return;
  end if;
  if v_row.lease_expires_at > clock_timestamp() and v_row.lease_token <> p_lease_token then
    return query select 'busy'::text, null::text, null::text;
    return;
  end if;
  update public.studio_twilio_accounts a
     set lease_token = p_lease_token, lease_expires_at = clock_timestamp() + interval '90 seconds', updated_at = clock_timestamp()
   where a.id = v_row.id;
  return query select 'make'::text, v_row.reference, null::text;
end;
$$;
comment on function public.begin_studio_twilio_account(uuid, uuid) is
  'HON-93 (0650): takes the 90 second lease for making a studio''s Twilio subaccount, or says that it exists, is being made or is stopped. service_role only.';

create or replace function public.save_studio_twilio_account(p_studio_id uuid, p_lease_token uuid, p_account_sid text)
returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_row public.studio_twilio_accounts%rowtype;
begin
  if p_studio_id is null or p_lease_token is null or p_account_sid is null or p_account_sid !~ '^AC[0-9a-f]{32}$' then
    return 'invalid_input';
  end if;
  select a.* into v_row from public.studio_twilio_accounts a where a.studio_id = p_studio_id for update;
  if not found then
    return 'not_begun';
  end if;
  if v_row.state <> 'making' then
    return case when v_row.account_sid = p_account_sid then 'saved' else 'conflict' end;
  end if;
  if v_row.lease_token is distinct from p_lease_token then
    return 'lease_lost';
  end if;
  if exists (select 1 from public.studio_twilio_accounts a where a.account_sid = p_account_sid) then
    return 'conflict';
  end if;
  update public.studio_twilio_accounts a
     set account_sid = p_account_sid, state = 'active', lease_token = null, lease_expires_at = null, updated_at = clock_timestamp()
   where a.id = v_row.id;
  return 'saved';
end;
$$;
comment on function public.save_studio_twilio_account(uuid, uuid, text) is
  'HON-93 (0650): records the subaccount made or found under the lease. A repeat with the same subaccount answers saved again. service_role only.';

-- For an operator in the database console. The application has no right to call it, so it can never suspend or close a studio's account.
create or replace function public.set_studio_twilio_account_state(p_studio_id uuid, p_state text)
returns text
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
  v_row public.studio_twilio_accounts%rowtype;
begin
  select a.* into v_row from public.studio_twilio_accounts a where a.studio_id = p_studio_id for update;
  if not found or v_row.state = 'making' then
    return 'no_account';
  end if;
  if p_state is null or p_state not in ('active', 'suspended', 'closed') then
    return 'invalid_state';
  end if;
  if v_row.state = 'closed' then
    return case when p_state = 'closed' then 'closed' else 'already_closed' end;
  end if;
  if p_state = 'closed' and exists (
    select 1 from public.studio_sms_senders s where s.account_sid = v_row.account_sid and s.status <> 'released'
  ) then
    return 'release_the_number_first';
  end if;
  update public.studio_twilio_accounts a set state = p_state, updated_at = clock_timestamp() where a.id = v_row.id;
  return p_state;
end;
$$;
comment on function public.set_studio_twilio_account_state(uuid, text) is
  'HON-93 (0650): an operator records that a studio''s Twilio subaccount was suspended, opened again or closed. No API role may call it.';

create or replace function public.studio_twilio_account(p_studio_id uuid, p_account_sid text)
returns table (studio_id uuid, account_sid text, state text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select a.studio_id, a.account_sid, a.state
    from public.studio_twilio_accounts a
   where (p_studio_id is not null or p_account_sid is not null)
     and (p_studio_id is null or a.studio_id = p_studio_id)
     and (p_account_sid is null or a.account_sid = p_account_sid);
$$;
comment on function public.studio_twilio_account(uuid, text) is
  'HON-93 (0650): a studio''s Twilio subaccount and its state, by studio, by subaccount or by both. No row means none. service_role only.';

-- By studio: its sender that is not released. By number: the newest sender that ever held it, because a late STOP or delivery report can
-- arrive for a number that was released.
create or replace function public.studio_sms_sender_account(p_studio_id uuid, p_phone_number text)
returns table (studio_id uuid, account_owner text, account_sid text, account_country text, account_state text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select s.studio_id, s.account_owner, s.account_sid, s.account_country, a.state
    from public.studio_sms_senders s
    left join public.studio_twilio_accounts a on a.account_sid = s.account_sid
   where (p_studio_id is not null or p_phone_number is not null)
     and (p_studio_id is null or (s.studio_id = p_studio_id and s.status <> 'released'))
     and (p_phone_number is null or s.phone_number = p_phone_number)
   order by s.created_at desc, s.id desc
   limit 1;
$$;
comment on function public.studio_sms_sender_account(uuid, text) is
  'HON-93 (0650): the stored owner, subaccount and country of a sender, by studio (its sender that is not released), by number (the newest sender that ever held it) or by both. No row means no such sender. No number or claim key is returned. service_role only.';

-- Called for a text that could not be checked. It takes the word of an unchecked request for one thing only: that this account's texts are
-- to be read from Twilio.
create or replace function public.note_unchecked_twilio_inbound(p_account_sid text)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  update public.studio_twilio_accounts a
     set inbound_unchecked_at = clock_timestamp()
   where a.account_sid = p_account_sid and a.inbound_unchecked_at is null;
  return found or exists (select 1 from public.studio_twilio_accounts a where a.account_sid = p_account_sid);
end;
$$;
comment on function public.note_unchecked_twilio_inbound(text) is
  'HON-93 (0650): marks a subaccount whose incoming text could not be checked, so its texts are read from Twilio. False means no such subaccount. service_role only.';

-- One account at a time, marked ones first. The mark is taken away here and the lease stands in for it, so a text that arrives during the
-- read marks the account again, and a read that never finished comes back when the lease ends.
create or replace function public.claim_twilio_inbound_check()
returns table (account_sid text, studio_id uuid, marked boolean, read_from timestamptz, phone_numbers text[])
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_row public.studio_twilio_accounts%rowtype;
begin
  select a.* into v_row
    from public.studio_twilio_accounts a
   where a.account_sid is not null
     and (a.inbound_lease_until is null or a.inbound_lease_until < clock_timestamp())
     and (a.inbound_unchecked_at is not null
          or a.inbound_lease_until is not null
          or (a.state <> 'closed'
              and a.inbound_checked_through < clock_timestamp() - interval '6 hours'
              and exists (select 1 from public.studio_sms_senders s where s.account_sid = a.account_sid and s.phone_number is not null)))
   order by a.inbound_unchecked_at nulls last, a.inbound_checked_through
   limit 1
     for update skip locked;
  if not found then
    return;
  end if;
  update public.studio_twilio_accounts a
     set inbound_unchecked_at = null, inbound_lease_until = clock_timestamp() + interval '4 minutes'
   where a.id = v_row.id;
  return query
    select v_row.account_sid, v_row.studio_id, v_row.inbound_unchecked_at is not null or v_row.inbound_lease_until is not null,
           greatest(v_row.inbound_checked_through - interval '1 hour', clock_timestamp() - interval '30 days'),
           array(select distinct s.phone_number from public.studio_sms_senders s where s.account_sid = v_row.account_sid and s.phone_number is not null order by 1);
end;
$$;
comment on function public.claim_twilio_inbound_check() is
  'HON-93 (0650): the next subaccount whose incoming texts are to be read from Twilio, with the numbers it held and the time to read from; no row means none is due. service_role only.';

create or replace function public.finish_twilio_inbound_check(p_account_sid text, p_through timestamptz)
returns void
language sql
security definer
set search_path = pg_catalog, pg_temp
as $$
  update public.studio_twilio_accounts a
     set inbound_lease_until = null,
         inbound_checked_through = greatest(a.inbound_checked_through, least(p_through, clock_timestamp()))
   where a.account_sid = p_account_sid;
$$;
comment on function public.finish_twilio_inbound_check(text, timestamptz) is
  'HON-93 (0650): records up to when a subaccount''s incoming texts were read. service_role only.';

create or replace function public.unrecorded_twilio_messages(p_message_sids text[])
returns text[]
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(array_agg(x.sid), '{}')
    from unnest(p_message_sids) as x(sid)
   where not exists (select 1 from public.sms_inbound_receipts r where r.message_sid = x.sid);
$$;
comment on function public.unrecorded_twilio_messages(text[]) is
  'HON-93 (0650): which of these STOP and START messages Hone has no receipt for. service_role only.';

revoke execute on function public.note_unchecked_twilio_inbound(text) from public, anon, authenticated, service_role;
revoke execute on function public.claim_twilio_inbound_check() from public, anon, authenticated, service_role;
revoke execute on function public.finish_twilio_inbound_check(text, timestamptz) from public, anon, authenticated, service_role;
revoke execute on function public.unrecorded_twilio_messages(text[]) from public, anon, authenticated, service_role;
grant execute on function public.note_unchecked_twilio_inbound(text) to service_role;
grant execute on function public.claim_twilio_inbound_check() to service_role;
grant execute on function public.finish_twilio_inbound_check(text, timestamptz) to service_role;
grant execute on function public.unrecorded_twilio_messages(text[]) to service_role;

revoke execute on function public.studio_sms_senders_account_guard() from public, anon, authenticated, service_role;
revoke execute on function public.begin_studio_twilio_account(uuid, uuid) from public, anon, authenticated, service_role;
revoke execute on function public.save_studio_twilio_account(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke execute on function public.set_studio_twilio_account_state(uuid, text) from public, anon, authenticated, service_role;
revoke execute on function public.studio_twilio_account(uuid, text) from public, anon, authenticated, service_role;
revoke execute on function public.studio_sms_sender_account(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.begin_studio_twilio_account(uuid, uuid) to service_role;
grant execute on function public.save_studio_twilio_account(uuid, uuid, text) to service_role;
grant execute on function public.studio_twilio_account(uuid, text) to service_role;
grant execute on function public.studio_sms_sender_account(uuid, text) to service_role;

do $$
declare
  v_role text;
  v_col  text;
  v_fn   record;
begin
  if exists (select 1 from public.studio_sms_senders where phone_number_sid is not null and account_owner is distinct from 'legacy') then
    raise exception '0650 self-check: a sender that holds a number has no owner' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.studio_sms_senders'::regclass
                  and tgname = 'studio_sms_senders_transition_guard' and tgenabled = 'O') then
    raise exception '0650 self-check: the transition guard of 0191 is not back on' using errcode = 'check_violation';
  end if;
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    if has_table_privilege(v_role, 'public.studio_twilio_accounts', 'select, insert, update, delete, truncate') then
      raise exception '0650 self-check: % holds a privilege on studio_twilio_accounts', v_role using errcode = 'check_violation';
    end if;
    foreach v_col in array array['account_owner', 'account_sid', 'account_country'] loop
      if has_column_privilege(v_role, 'public.studio_sms_senders', v_col, 'select, insert, update') then
        raise exception '0650 self-check: % holds a privilege on %', v_role, v_col using errcode = 'check_violation';
      end if;
    end loop;
    for v_fn in select * from (values
      ('public.studio_sms_senders_account_guard()', false),
      ('public.set_studio_twilio_account_state(uuid, text)', false),
      ('public.begin_studio_twilio_account(uuid, uuid)', true),
      ('public.save_studio_twilio_account(uuid, uuid, text)', true),
      ('public.studio_twilio_account(uuid, text)', true),
      ('public.studio_sms_sender_account(uuid, text)', true),
      ('public.note_unchecked_twilio_inbound(text)', true),
      ('public.claim_twilio_inbound_check()', true),
      ('public.finish_twilio_inbound_check(text, timestamptz)', true),
      ('public.unrecorded_twilio_messages(text[])', true)
    ) f(signature, for_service) loop
      if has_function_privilege(v_role, v_fn.signature, 'execute') is distinct from (v_role = 'service_role' and v_fn.for_service) then
        raise exception '0650 self-check: % has the wrong right to run %', v_role, v_fn.signature using errcode = 'check_violation';
      end if;
    end loop;
  end loop;
end;
$$;

commit;
