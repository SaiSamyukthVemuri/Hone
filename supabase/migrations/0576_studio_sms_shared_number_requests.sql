-- ORDER: apply this BEFORE the application change ships
-- 0576 HON-93: a Canadian studio's request to text from Hone's shared Canadian number, and Hone's answer.
--
-- One row per request. The newest open or approved row is the studio's state; a declined row stays as history, so a declined studio can
-- correct its details and ask again. Until this file, the only approval was the environment list HONE_SMS_STUDIO_ALLOWLIST. That list keeps
-- working exactly as it did and never consults this table; an approved row is a second way in, never a reason to refuse a listed studio.
--
-- THE OWNER'S AGREEMENT is a 0429 consent row with the new action 'shared': the exact wording and version shown, both choices, and the
-- texting name and support contact, which that writer also makes the studio's current identity. As with 0429's toll-free wording, the
-- first statement (text_test_text) says what the number does and that no test text is sent. The request row points at that consent row.
--
-- WHO DECIDES. decide_studio_sms_shared_number is the only way to approve or decline: service_role only, naming who decided, once per
-- request. No browser role can call it, so an owner cannot approve. To stop an approved studio's texts, use the 0427 studio pause.
--
-- ACCESS. RLS forced, no policy, every table privilege revoked from every API role including service_role; the three commands are the
-- only way in. No client data and no client phone number is stored here.
--
-- LOCKS: brief ACCESS EXCLUSIVE on studio_sms_sender_owner_consents (a few owner rows) to widen one check.
begin;
set local lock_timeout = '5s';

alter table public.studio_sms_sender_owner_consents
  drop constraint studio_sms_sender_owner_consents_action_check,
  add constraint studio_sms_sender_owner_consents_action_check check (action in ('select', 'connect', 'shared'));

-- 0429's writer, unchanged but for accepting the action 'shared'.
create or replace function public.record_studio_sms_sender_owner_consent(
  p_studio_id                uuid,
  p_owner_user_id            uuid,
  p_consent_version          text,
  p_text_test_text           text,
  p_text_clients_opt_in      text,
  p_accepted_test_text       boolean,
  p_accepted_clients_opt_in  boolean,
  p_action                   text,
  p_sms_display_name         text,
  p_help_contact             text
) returns table (result text, consent_id uuid)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_id uuid;
  v_at timestamptz;
begin
  if p_studio_id is null or p_owner_user_id is null
     or p_consent_version is null or p_consent_version !~ '^sms_sender_owner_consent_v[0-9]{1,4}$'
     or p_text_test_text is null or char_length(p_text_test_text) not between 1 and 2000
     or p_text_clients_opt_in is null or char_length(p_text_clients_opt_in) not between 1 and 2000
     or p_action is null or p_action not in ('select', 'connect', 'shared')
     or p_sms_display_name is null or char_length(p_sms_display_name) not between 1 and 30
     or p_sms_display_name <> btrim(p_sms_display_name) or p_sms_display_name ~ '[[:cntrl:]]'
     or p_help_contact is null or char_length(p_help_contact) > 254
     or not (p_help_contact ~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$' or p_help_contact ~ '^\+[1-9][0-9]{7,14}$') then
    return query select 'invalid_input'::text, null::uuid;
    return;
  end if;
  -- Both statements must be accepted; anything else is not a consent and is not recorded.
  if p_accepted_test_text is distinct from true or p_accepted_clients_opt_in is distinct from true then
    return query select 'not_accepted'::text, null::uuid;
    return;
  end if;
  -- The consenting user must be an ACTIVE OWNER of this studio (as 0191's claim re-derives it).
  if not exists (
    select 1
      from public.practitioners p
     where p.studio_id = p_studio_id
       and p.user_id   = p_owner_user_id
       and p.active    = true
       and p.role      = 'owner'
  ) then
    return query select 'not_owner'::text, null::uuid;
    return;
  end if;

  insert into public.studio_sms_sender_owner_consents
    (studio_id, owner_user_id, consent_version, text_test_text, text_clients_opt_in,
     accepted_test_text, accepted_clients_opt_in, action, sms_display_name, help_contact)
  values
    (p_studio_id, p_owner_user_id, p_consent_version, p_text_test_text, p_text_clients_opt_in,
     p_accepted_test_text, p_accepted_clients_opt_in, p_action, p_sms_display_name, p_help_contact)
  returning id, consented_at into v_id, v_at;

  -- The studio's current confirmed name and HELP contact: exactly what this owner just confirmed, at this consent's time.
  insert into public.studio_sms_identities
    (studio_id, sms_display_name, sms_help_contact, sms_help_contact_confirmed_at, sms_help_contact_confirmed_by, consent_id)
  values
    (p_studio_id, p_sms_display_name, p_help_contact, v_at, p_owner_user_id, v_id)
  on conflict (studio_id) do update
    set sms_display_name              = excluded.sms_display_name,
        sms_help_contact              = excluded.sms_help_contact,
        sms_help_contact_confirmed_at = excluded.sms_help_contact_confirmed_at,
        sms_help_contact_confirmed_by = excluded.sms_help_contact_confirmed_by,
        consent_id                    = excluded.consent_id;

  return query select 'recorded'::text, v_id;
end;
$$;

revoke execute on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) from public;
revoke execute on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) from anon;
revoke execute on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) from authenticated;
revoke execute on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) from service_role;
grant execute on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) to service_role;

create table public.studio_sms_shared_number_requests (
  id               uuid        primary key default gen_random_uuid(),
  studio_id        uuid        not null references public.studios (id) on delete cascade,
  consent_id       uuid        not null unique references public.studio_sms_sender_owner_consents (id),
  -- The auth user who asked. No FK, as on the consent row, so the evidence outlives a removed login.
  requested_by     uuid        not null,
  requested_at     timestamptz not null default pg_catalog.clock_timestamp(),
  status           text        not null default 'awaiting_approval' check (status in ('awaiting_approval', 'approved', 'declined')),
  decided_at       timestamptz,
  decided_by       text        check (char_length(decided_by) between 3 and 100 and decided_by = btrim(decided_by) and decided_by !~ '[[:cntrl:]]'),
  decline_reason   text        check (char_length(decline_reason) between 3 and 200 and decline_reason = btrim(decline_reason) and decline_reason !~ '[[:cntrl:]]'),
  constraint studio_sms_shared_number_requests_decision_ck check (
    (status = 'awaiting_approval' and decided_at is null and decided_by is null and decline_reason is null)
    or (status = 'approved' and decided_at is not null and decided_by is not null and decline_reason is null)
    or (status = 'declined' and decided_at is not null and decided_by is not null and decline_reason is not null))
);

create unique index studio_sms_shared_number_requests_one_standing
  on public.studio_sms_shared_number_requests (studio_id) where status in ('awaiting_approval', 'approved');
create index studio_sms_shared_number_requests_studio_idx
  on public.studio_sms_shared_number_requests (studio_id, requested_at desc);

alter table public.studio_sms_shared_number_requests enable row level security;
alter table public.studio_sms_shared_number_requests force row level security;
revoke all on table public.studio_sms_shared_number_requests from public;
revoke all on table public.studio_sms_shared_number_requests from anon;
revoke all on table public.studio_sms_shared_number_requests from authenticated;
revoke all on table public.studio_sms_shared_number_requests from service_role;

comment on table public.studio_sms_shared_number_requests is
  'HON-93 (0576): a Canadian studio owner''s request to text from Hone''s shared Canadian number, and Hone''s decision with who and when. Written only by request_studio_sms_shared_number and decide_studio_sms_shared_number (service_role). The agreement itself is the 0429 consent row it names. Deleted only with its studio.';

-- A request is decided once and is otherwise permanent; the one allowed delete is the cascade from its studio.
create or replace function public.studio_sms_shared_number_requests_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE'
     and not exists (select 1 from public.studios s where s.id = old.studio_id) then
    return old;
  end if;
  if tg_op = 'UPDATE'
     and old.status = 'awaiting_approval' and new.status in ('approved', 'declined')
     and (new.id, new.studio_id, new.consent_id, new.requested_by, new.requested_at)
         is not distinct from (old.id, old.studio_id, old.consent_id, old.requested_by, old.requested_at) then
    return new;
  end if;
  raise exception 'a shared-number request is decided once and never rewritten' using errcode = 'check_violation';
end;
$$;

create trigger studio_sms_shared_number_requests_row_guard
  before update or delete on public.studio_sms_shared_number_requests
  for each row execute function public.studio_sms_shared_number_requests_guard();
create trigger studio_sms_shared_number_requests_truncate_guard
  before truncate on public.studio_sms_shared_number_requests
  for each statement execute function public.studio_sms_shared_number_requests_guard();

revoke all privileges on function public.studio_sms_shared_number_requests_guard() from public, anon, authenticated, service_role;

create or replace function public.request_studio_sms_shared_number(
  p_studio_id               uuid,
  p_owner_user_id           uuid,
  p_consent_version         text,
  p_text_shared_number      text,
  p_text_clients_opt_in     text,
  p_accepted_shared_number  boolean,
  p_accepted_clients_opt_in boolean,
  p_sms_display_name        text,
  p_help_contact            text
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_standing text;
  v_result   text;
  v_consent  uuid;
begin
  if p_studio_id is null or p_owner_user_id is null then
    return 'invalid_input';
  end if;
  -- One request at a time per studio, so two clicks make one row.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('studio_sms_shared_number:' || p_studio_id::text, 0));

  if not exists (
    select 1 from public.practitioners p
     where p.studio_id = p_studio_id and p.user_id = p_owner_user_id and p.active = true and p.role = 'owner'
  ) then
    return 'not_owner';
  end if;
  if not exists (
    select 1 from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id and j.payment_country = 'CA'
  ) then
    return 'not_canadian';
  end if;
  if exists (select 1 from public.studio_sms_senders s where s.studio_id = p_studio_id and s.status = 'active') then
    return 'has_own_number';
  end if;

  select r.status into v_standing
    from public.studio_sms_shared_number_requests r
   where r.studio_id = p_studio_id and r.status in ('awaiting_approval', 'approved');
  if v_standing = 'approved' then
    return 'already_approved';
  elsif v_standing is not null then
    return 'already_requested';
  end if;

  select c.result, c.consent_id into v_result, v_consent
    from public.record_studio_sms_sender_owner_consent(
      p_studio_id, p_owner_user_id, p_consent_version, p_text_shared_number, p_text_clients_opt_in,
      p_accepted_shared_number, p_accepted_clients_opt_in, 'shared', p_sms_display_name, p_help_contact) c;
  if v_result is distinct from 'recorded' then
    return coalesce(v_result, 'invalid_input');
  end if;

  insert into public.studio_sms_shared_number_requests (studio_id, consent_id, requested_by)
  values (p_studio_id, v_consent, p_owner_user_id);
  return 'requested';
end;
$$;

comment on function public.request_studio_sms_shared_number(uuid, uuid, text, text, text, boolean, boolean, text, text) is
  'HON-93 (0576): an active owner of a Canadian studio with no active number of its own asks to use Hone''s shared number. Records the agreement through the 0429 writer in the same transaction. A repeat answers already_requested or already_approved and writes nothing. service_role only.';

create or replace function public.decide_studio_sms_shared_number(
  p_request_id  uuid,
  p_decision    text,
  p_decided_by  text,
  p_reason      text
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_row    public.studio_sms_shared_number_requests;
  v_by     text := btrim(p_decided_by);
  v_reason text := nullif(btrim(p_reason), '');
begin
  if p_request_id is null or p_decision is null or p_decision not in ('approved', 'declined')
     or v_by is null or char_length(v_by) not between 3 and 100 or v_by ~ '[[:cntrl:]]'
     or (p_decision = 'approved' and v_reason is not null)
     or (p_decision = 'declined' and (v_reason is null or char_length(v_reason) not between 3 and 200 or v_reason ~ '[[:cntrl:]]')) then
    return 'invalid_input';
  end if;

  select * into v_row from public.studio_sms_shared_number_requests r where r.id = p_request_id for update;
  if not found then
    return 'not_found';
  end if;
  if v_row.status <> 'awaiting_approval' then
    return case when v_row.status = p_decision then 'unchanged' else 'already_decided' end;
  end if;
  if p_decision = 'approved' and not exists (
    select 1 from public.studio_payment_jurisdictions j where j.studio_id = v_row.studio_id and j.payment_country = 'CA'
  ) then
    return 'not_canadian';
  end if;

  update public.studio_sms_shared_number_requests r
     set status = p_decision, decided_at = pg_catalog.clock_timestamp(), decided_by = v_by, decline_reason = v_reason
   where r.id = p_request_id;
  return p_decision;
end;
$$;

comment on function public.decide_studio_sms_shared_number(uuid, text, text, text) is
  'HON-93 (0576): Hone''s one command to approve or decline a waiting shared-number request, naming who decided; a decline needs a short reason the owner will read. Each request is decided once. service_role only: no owner can call it.';

create or replace function public.studio_sms_shared_number_state(p_studio_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(
    (select pg_catalog.jsonb_build_object('state', r.status, 'request_id', r.id, 'requested_at', r.requested_at, 'reason', r.decline_reason)
       from public.studio_sms_shared_number_requests r
      where r.studio_id = p_studio_id
      order by (r.status <> 'declined') desc, r.requested_at desc
      limit 1),
    pg_catalog.jsonb_build_object('state', 'not_requested'));
$$;

comment on function public.studio_sms_shared_number_state(uuid) is
  'HON-93 (0576): where a studio''s shared-number request stands: not_requested, awaiting_approval, approved or declined with its reason. Read by the settings page and by the sender resolver. service_role only.';

revoke execute on function public.request_studio_sms_shared_number(uuid, uuid, text, text, text, boolean, boolean, text, text) from public;
revoke execute on function public.request_studio_sms_shared_number(uuid, uuid, text, text, text, boolean, boolean, text, text) from anon;
revoke execute on function public.request_studio_sms_shared_number(uuid, uuid, text, text, text, boolean, boolean, text, text) from authenticated;
revoke execute on function public.request_studio_sms_shared_number(uuid, uuid, text, text, text, boolean, boolean, text, text) from service_role;
grant execute on function public.request_studio_sms_shared_number(uuid, uuid, text, text, text, boolean, boolean, text, text) to service_role;
revoke execute on function public.decide_studio_sms_shared_number(uuid, text, text, text) from public;
revoke execute on function public.decide_studio_sms_shared_number(uuid, text, text, text) from anon;
revoke execute on function public.decide_studio_sms_shared_number(uuid, text, text, text) from authenticated;
revoke execute on function public.decide_studio_sms_shared_number(uuid, text, text, text) from service_role;
grant execute on function public.decide_studio_sms_shared_number(uuid, text, text, text) to service_role;
revoke execute on function public.studio_sms_shared_number_state(uuid) from public;
revoke execute on function public.studio_sms_shared_number_state(uuid) from anon;
revoke execute on function public.studio_sms_shared_number_state(uuid) from authenticated;
revoke execute on function public.studio_sms_shared_number_state(uuid) from service_role;
grant execute on function public.studio_sms_shared_number_state(uuid) to service_role;

do $$
declare
  v_role text;
  v_fn   text;
begin
  foreach v_fn in array array[
    'public.request_studio_sms_shared_number(uuid, uuid, text, text, text, boolean, boolean, text, text)',
    'public.decide_studio_sms_shared_number(uuid, text, text, text)',
    'public.studio_sms_shared_number_state(uuid)',
    'public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text)'
  ] loop
    if has_function_privilege('anon', v_fn, 'execute') or has_function_privilege('authenticated', v_fn, 'execute')
       or not has_function_privilege('service_role', v_fn, 'execute') then
      raise exception '0576 self-check: % is not service_role only', v_fn using errcode = 'check_violation';
    end if;
  end loop;
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    if has_table_privilege(v_role, 'public.studio_sms_shared_number_requests', 'select, insert, update, delete, truncate, references, trigger') then
      raise exception '0576 self-check: % holds a privilege on studio_sms_shared_number_requests', v_role using errcode = 'check_violation';
    end if;
    if has_function_privilege(v_role, 'public.studio_sms_shared_number_requests_guard()', 'execute') then
      raise exception '0576 self-check: % can execute the request guard', v_role using errcode = 'check_violation';
    end if;
  end loop;
  if not (select c.relrowsecurity and c.relforcerowsecurity from pg_catalog.pg_class c where c.oid = 'public.studio_sms_shared_number_requests'::regclass) then
    raise exception '0576 self-check: row level security is not forced on studio_sms_shared_number_requests' using errcode = 'check_violation';
  end if;
end;
$$;

commit;
