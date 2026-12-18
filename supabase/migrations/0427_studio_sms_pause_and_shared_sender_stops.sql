-- ===========================================================================
-- 0427: HON-93 studio SMS pause, and Hone's own sending identities kept apart from studio senders.
-- ===========================================================================
--
-- 1. STUDIO SMS PAUSE (operator control, audited).
--    Sam chose ONE Hone Twilio account with a Messaging Service and approved number per studio. If one studio's traffic draws a
--    carrier or Twilio complaint, operations must stop THAT studio's texts at once, without a deploy, and the record must say who did
--    it and why. HONE_SMS_STUDIO_ALLOWLIST (#1998) can do the first part only after a redeploy, and records no actor.
--
--    studio_sms_pause_events is an append-only history (pause / resume, actor, reason, time). The current state is the latest event.
--    set_studio_sms_pause(...) is the only writer (service_role only). resolve_approved_studio_sms_sender (0423) is redefined to
--    return NO sender for a paused studio, so every send path that resolves the studio's sender (appointment confirmations and
--    reminders, waitlist invitations and join acknowledgements) sends nothing for it from the next statement on. Other studios are
--    untouched. The 0229 campaign binding is NOT used for this: it records what the provider reported, has no actor, and a provider
--    sync would overwrite a hand-written status.
--
-- 2. STOP AND START ARE PER SENDING NUMBER (Sam, 11 Dec 2026, replacing the 7 Dec phone-wide rule).
--    A STOP to Hone's shared number blocks texts from the shared number; a START to it restores the shared number's texts the client had
--    agreed to. A STOP or START to a studio's own number affects that number only. So a STOP to one studio's number never blocks another
--    studio, and a STOP to the shared number never blocks a studio's own number (or the reverse). This is Twilio's own scope: an opt-out
--    applies to the number that received it, and, when the send names a Messaging Service, to that service; every studio sender has its
--    own Messaging Service (0191 makes messaging_service_sid unique) holding its one approved number, so per number is per service here.
--    0426's sms_send_permission_facts already reports each sender's STOP and START by sequence, so 0427 does NOT redefine it; the writer's
--    "does this START lift anything" test is per number in 0423. Unchanged and still fail closed: a STOP whose sender is unknown (the
--    legacy backfill, an unusable To) blocks every sender and no START lifts it; a START never creates consent and never lifts a
--    practitioner-recorded withdrawal on a client row.
--
-- 3. PLATFORM NUMBERS (Privacy addendum D.1, finding 1). sms_platform_numbers lists Hone's own sending identities (no real number is
--    seeded here: an operator registers them with scripts/sms-platform-number.mjs). A trigger on studio_sms_senders refuses any claim,
--    adoption or finalize that would give a studio a listed number or Messaging Service, so a STOP or START to Hone's shared number can
--    never act on a studio's own sender.
--
-- STUDIO DELETION (finding 2). Sender rows are deleted with their studio (0191 cascade). A STOP sent to a deleted studio's former
-- number stays keyed to that number: it blocks that number if it is ever used again, and no other.
--
-- PRIVILEGES. The table and the helper are revoked from public, anon, authenticated AND service_role by name. EXECUTE on the writer
-- and the state reader, and on the redefined resolver, is revoked from all four by name and granted back to service_role only.
-- ===========================================================================
-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is in production; the receipt names the tests that prove it)

begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1a. The pause history
-- ---------------------------------------------------------------------------
create table public.studio_sms_pause_events (
  id         bigint      generated always as identity primary key,
  studio_id  uuid        not null references public.studios (id) on delete cascade,
  action     text        not null check (action in ('paused', 'resumed')),
  -- Why: free text from the operator. Never a client name, a phone number or a message body (the runbook says so).
  reason     text        not null check (char_length(btrim(reason)) between 3 and 500),
  -- Who: the operator's handle as typed, plus the database role that ran the command.
  actor      text        not null check (char_length(btrim(actor)) between 1 and 80),
  -- session_user, not current_user: inside the definer writer current_user is the function owner, not the caller.
  db_user    text        not null default session_user,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index studio_sms_pause_events_studio_latest on public.studio_sms_pause_events (studio_id, id desc);

alter table public.studio_sms_pause_events enable row level security;
alter table public.studio_sms_pause_events force row level security;
revoke all on public.studio_sms_pause_events from public, anon, authenticated, service_role;

-- Append-only. A row leaves only when its studio is deleted (the cascade), never by hand.
create or replace function public.studio_sms_pause_events_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.studios s where s.id = old.studio_id) then
    return old;
  end if;
  raise exception 'studio_sms_pause_events is append-only' using errcode = 'check_violation';
end;
$$;
revoke all privileges on function public.studio_sms_pause_events_guard() from public, anon, authenticated, service_role;

create trigger studio_sms_pause_events_row_guard before update or delete on public.studio_sms_pause_events
  for each row execute function public.studio_sms_pause_events_guard();
create trigger studio_sms_pause_events_truncate_guard before truncate on public.studio_sms_pause_events
  for each statement execute function public.studio_sms_pause_events_guard();

comment on table public.studio_sms_pause_events is
  'HON-93 (0427). Append-only history of operator pauses and resumes of one studio''s SMS: action, reason, actor, database role, time. The latest event is the current state; no event means not paused. Written only by set_studio_sms_pause. No client data.';

-- ---------------------------------------------------------------------------
-- 1b. Internal helper: is this studio paused now? No API role calls it.
-- ---------------------------------------------------------------------------
create or replace function public.studio_sms_paused(p_studio_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce((
    select e.action = 'paused'
      from public.studio_sms_pause_events e
     where e.studio_id = p_studio_id
     order by e.id desc
     limit 1
  ), false);
$$;
revoke execute on function public.studio_sms_paused(uuid) from public;
revoke execute on function public.studio_sms_paused(uuid) from anon;
revoke execute on function public.studio_sms_paused(uuid) from authenticated;
revoke execute on function public.studio_sms_paused(uuid) from service_role;

-- ---------------------------------------------------------------------------
-- 1c. The only writer
-- ---------------------------------------------------------------------------
create or replace function public.set_studio_sms_pause(
  p_studio_id uuid,
  p_pause     boolean,
  p_actor     text,
  p_reason    text
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_paused boolean;
begin
  if p_studio_id is null or p_pause is null
     or p_actor is null or char_length(btrim(p_actor)) not between 1 and 80
     or p_reason is null or char_length(btrim(p_reason)) not between 3 and 500 then
    return 'invalid_input';
  end if;
  if not exists (select 1 from public.studios s where s.id = p_studio_id) then
    return 'studio_not_found';
  end if;

  -- One change per studio at a time, so two operators cannot both read "not paused" and write two pauses.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('studio_sms_pause:' || p_studio_id::text, 0));

  v_paused := public.studio_sms_paused(p_studio_id);
  if p_pause and v_paused then
    return 'already_paused';
  end if;
  if not p_pause and not v_paused then
    return 'already_resumed';
  end if;

  insert into public.studio_sms_pause_events (studio_id, action, reason, actor)
  values (p_studio_id, case when p_pause then 'paused' else 'resumed' end, btrim(p_reason), btrim(p_actor));

  return case when p_pause then 'paused' else 'resumed' end;
end;
$$;
revoke execute on function public.set_studio_sms_pause(uuid, boolean, text, text) from public;
revoke execute on function public.set_studio_sms_pause(uuid, boolean, text, text) from anon;
revoke execute on function public.set_studio_sms_pause(uuid, boolean, text, text) from authenticated;
revoke execute on function public.set_studio_sms_pause(uuid, boolean, text, text) from service_role;
grant execute on function public.set_studio_sms_pause(uuid, boolean, text, text) to service_role;

comment on function public.set_studio_sms_pause(uuid, boolean, text, text) is
  'HON-93 (0427). Pause (p_pause true) or resume one studio''s SMS, with the operator''s handle and a reason. Appends one studio_sms_pause_events row. Returns paused | resumed | already_paused | already_resumed | studio_not_found | invalid_input. A paused studio resolves no approved sender (resolve_approved_studio_sms_sender), so it sends no SMS. service_role only.';

-- ---------------------------------------------------------------------------
-- 1d. The state reader (operator script and runbook)
-- ---------------------------------------------------------------------------
create or replace function public.studio_sms_pause_state(p_studio_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object(
    'paused', coalesce(e.action = 'paused', false),
    'since', e.created_at,
    'actor', e.actor,
    'reason', e.reason)
    from (select 1) one
    left join lateral (
      select x.action, x.created_at, x.actor, x.reason
        from public.studio_sms_pause_events x
       where x.studio_id = p_studio_id
       order by x.id desc
       limit 1
    ) e on true;
$$;
revoke execute on function public.studio_sms_pause_state(uuid) from public;
revoke execute on function public.studio_sms_pause_state(uuid) from anon;
revoke execute on function public.studio_sms_pause_state(uuid) from authenticated;
revoke execute on function public.studio_sms_pause_state(uuid) from service_role;
grant execute on function public.studio_sms_pause_state(uuid) to service_role;

comment on function public.studio_sms_pause_state(uuid) is
  'HON-93 (0427). One studio''s current SMS pause state: paused, and the latest event''s time, actor and reason (nulls when never paused). service_role only.';

-- ---------------------------------------------------------------------------
-- 1e. 0423's resolver, redefined: a paused studio has no approved sender
-- ---------------------------------------------------------------------------
create or replace function public.resolve_approved_studio_sms_sender(
  p_studio_id uuid
)
returns table (messaging_service_sid text, phone_number text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select s.messaging_service_sid, s.phone_number
    from public.studio_sms_senders s
    join public.studio_sms_sender_campaign_bindings b
      on b.sender_id = s.id
     and b.studio_id = s.studio_id
   where s.studio_id = p_studio_id
     and s.status = 'active'
     and s.phone_number is not null
     and s.messaging_service_sid is not null
     and b.campaign_status = 'verified'
     and b.phone_number = s.phone_number
     and b.messaging_service_sid = s.messaging_service_sid
     -- 0427: an operator pause (set_studio_sms_pause) takes the sender away until resumed.
     and not public.studio_sms_paused(p_studio_id);
$$;

comment on function public.resolve_approved_studio_sms_sender(uuid) is
  'HON-93. The APPROVED sender a studio''s outbound SMS must leave from: its messaging_service_sid AND its number. Approved = status active AND the sender''s 0229 campaign binding is verified for the same number and Messaging Service AND (0427) the studio is not paused by an operator. Zero rows means no approved sender; this function never falls back, and only an allowlisted, unpaused studio then texts from Hone''s shared number (decided in the application). Returns a set so a broken one-live-sender invariant surfaces as ambiguity. service_role only.';

revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from public;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from anon;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from authenticated;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from service_role;
grant execute on function public.resolve_approved_studio_sms_sender(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Hone's own sending identities (platform numbers): never a studio's sender
-- ---------------------------------------------------------------------------
create table public.sms_platform_numbers (
  id                    bigint      generated always as identity primary key,
  -- Hone's own number (E.164), or null when only the Messaging Service is listed.
  phone_e164            text        unique check (phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  -- ONE canonical spelling (MG + lowercase hex; Privacy addendum I.1): every comparison is case-blind, and the list holds no duplicates by case.
  messaging_service_sid text        unique check (messaging_service_sid is null or messaging_service_sid ~ '^MG[0-9a-f]{32}$'),
  actor                 text        not null check (char_length(btrim(actor)) between 1 and 80),
  db_user               text        not null default session_user,
  created_at            timestamptz not null default pg_catalog.clock_timestamp(),
  constraint sms_platform_numbers_something check (phone_e164 is not null or messaging_service_sid is not null)
);
alter table public.sms_platform_numbers enable row level security;
alter table public.sms_platform_numbers force row level security;
revoke all on public.sms_platform_numbers from public, anon, authenticated, service_role;

-- Append-only: removing a row would let a studio claim Hone's number and reopen the hole this closes.
create or replace function public.sms_platform_numbers_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  raise exception 'sms_platform_numbers is append-only' using errcode = 'check_violation';
end;
$$;
revoke all privileges on function public.sms_platform_numbers_guard() from public, anon, authenticated, service_role;
create trigger sms_platform_numbers_row_guard before update or delete on public.sms_platform_numbers
  for each row execute function public.sms_platform_numbers_guard();
create trigger sms_platform_numbers_truncate_guard before truncate on public.sms_platform_numbers
  for each statement execute function public.sms_platform_numbers_guard();

comment on table public.sms_platform_numbers is
  'HON-93 (0427). Hone''s own sending identities (the shared number and its Messaging Service). Never a studio sender: a trigger on studio_sms_senders refuses them, so a STOP or START to one acts on Hone''s own number only. Append-only; written only by register_sms_platform_number.';

create or replace function public.register_sms_platform_number(
  p_phone_e164            text,
  p_messaging_service_sid text,
  p_actor                 text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_phone_new   boolean;
  v_service_new boolean;
  v_added       text[] := array[]::text[];
  v_mg          text;
  v_held        boolean;
begin
  if (p_phone_e164 is null and p_messaging_service_sid is null)
     or (p_phone_e164 is not null and p_phone_e164 !~ '^\+[1-9][0-9]{7,14}$')
     or (p_messaging_service_sid is not null and p_messaging_service_sid !~ '^MG[0-9a-fA-F]{32}$')
     or p_actor is null or char_length(btrim(p_actor)) not between 1 and 80 then
    return jsonb_build_object('result', 'invalid_input', 'added', '[]'::jsonb);
  end if;
  -- The canonical spelling of the Messaging Service id: MG + lowercase hex, whatever case the operator typed.
  v_mg := case when p_messaging_service_sid is null then null else 'MG' || lower(substr(p_messaging_service_sid, 3)) end;
  -- Studio sender writes take a row-exclusive table lock before their trigger checks the platform list.
  lock table public.studio_sms_senders in share mode;
  lock table public.sms_platform_numbers in share row exclusive mode;
  -- EACH supplied identity is checked on its own: a known service never hides a new number, or the reverse.
  v_phone_new := p_phone_e164 is not null and not exists (
    select 1 from public.sms_platform_numbers x where x.phone_e164 = p_phone_e164);
  v_service_new := p_messaging_service_sid is not null and not exists (
    select 1 from public.sms_platform_numbers x where x.messaging_service_sid = v_mg);
  -- Whether a studio sender that is not released holds ANY supplied identity, on EVERY call: a repeat registration must not report
  -- success while a studio still holds the identity, or the launch gate clears wrongly (Codex P2 4819484468).
  v_held := exists (
    select 1 from public.studio_sms_senders ss
     where ss.status <> 'released'
       and ((p_phone_e164 is not null and (ss.phone_number = p_phone_e164 or ss.claimed_phone_number = p_phone_e164))
            or (v_mg is not null and lower(ss.messaging_service_sid) = lower(v_mg))));
  if not v_phone_new and not v_service_new then
    return jsonb_build_object(
      'result', case when v_held then 'registered_held_by_studio' else 'already_registered' end,
      'added', '[]'::jsonb);
  end if;
  -- Append-only: one row carrying exactly the identities not yet listed.
  insert into public.sms_platform_numbers (phone_e164, messaging_service_sid, actor)
  values (case when v_phone_new then p_phone_e164 end, case when v_service_new then v_mg end, btrim(p_actor));
  if v_phone_new then v_added := array_append(v_added, 'phone'::text); end if;
  if v_service_new then v_added := array_append(v_added, 'messaging_service'::text); end if;
  -- A number approved before 0427 (deploy-first) had no approval trigger; a newly listed shared number carries its STOPs to it now.
  if v_phone_new then
    perform public.sms_carry_shared_stops_to_approved_senders();
  end if;
  -- Registered even when a studio sender already holds it, and reported, so the launch gate fails until that studio's sender is released.
  return jsonb_build_object(
    'result', case when v_held then 'registered_held_by_studio' else 'registered' end,
    'added', to_jsonb(v_added));
end;
$$;
revoke execute on function public.register_sms_platform_number(text, text, text) from public;
revoke execute on function public.register_sms_platform_number(text, text, text) from anon;
revoke execute on function public.register_sms_platform_number(text, text, text) from authenticated;
revoke execute on function public.register_sms_platform_number(text, text, text) from service_role;
grant execute on function public.register_sms_platform_number(text, text, text) to service_role;

comment on function public.register_sms_platform_number(text, text, text) is
  'HON-93 (0427). List one of Hone''s own sending identities (number and/or Messaging Service). Appends every supplied identity not yet listed. Returns {result: registered | registered_held_by_studio | already_registered | invalid_input, added: [phone, messaging_service]}; already_registered only when every supplied identity is listed and no studio sender that is not released holds any of them; otherwise registered_held_by_studio, on a first call or a repeat. service_role only.';

-- The refusal for every writer of studio_sms_senders: the 0191 claim, adoption, provisioning finalize, anything later.
create or replace function public.studio_sms_senders_refuse_platform_number()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if exists (
    select 1 from public.sms_platform_numbers x
     where (x.phone_e164 is not null and x.phone_e164 in (new.claimed_phone_number, new.phone_number))
        -- Case-blind (Privacy addendum I.1): studio_sms_senders accepts either case, so the same id in the other case is still refused.
        or (x.messaging_service_sid is not null and lower(x.messaging_service_sid) = lower(new.messaging_service_sid))
  ) then
    raise exception 'sms_platform_number: Hone''s own sending identity cannot be a studio sender' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all privileges on function public.studio_sms_senders_refuse_platform_number() from public, anon, authenticated, service_role;
create trigger studio_sms_senders_refuse_platform_number
  before insert or update of claimed_phone_number, phone_number, messaging_service_sid on public.studio_sms_senders
  for each row execute function public.studio_sms_senders_refuse_platform_number();

-- ---------------------------------------------------------------------------
-- 4. Legacy STOPs belong to the shared number (Sam, 11 Dec 2026, decision 2)
-- ---------------------------------------------------------------------------
-- Before this stack Hone had ONE sender, the shared number, so every STOP 0410 backfilled from a client or waitlist row stamp
-- (source legacy_row_opt_out, sender NULL) was a STOP to the shared number. No migration knows that number, so the operator names it
-- once, after listing it as a platform number. The backfilled rows then carry it as their sender: a STOP to the shared number blocks
-- the shared number only, and a START to it lifts them. Until then, and for every other row with no sender (an inbound STOP whose To
-- was unusable), the STOP blocks every number and no START lifts it. The number is recorded once; naming another number is refused,
-- and the shared fallback refuses to send from any number other than this one, so a wrong number fails closed, never open.
create table public.sms_legacy_stop_attribution (
  id            bigint      generated always as identity primary key,
  one_row       boolean     not null default true unique check (one_row),
  sender_e164   text        not null check (sender_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  rows_updated  integer     not null check (rows_updated >= 0),
  actor         text        not null check (char_length(btrim(actor)) between 1 and 80),
  db_user       text        not null default session_user,
  created_at    timestamptz not null default pg_catalog.clock_timestamp()
);
alter table public.sms_legacy_stop_attribution enable row level security;
alter table public.sms_legacy_stop_attribution force row level security;
revoke all on public.sms_legacy_stop_attribution from public, anon, authenticated, service_role;
create trigger sms_legacy_stop_attribution_row_guard before update or delete on public.sms_legacy_stop_attribution
  for each row execute function public.sms_platform_numbers_guard();
create trigger sms_legacy_stop_attribution_truncate_guard before truncate on public.sms_legacy_stop_attribution
  for each statement execute function public.sms_platform_numbers_guard();

create or replace function public.attribute_legacy_sms_stops(p_phone_e164 text, p_actor text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_named text;
  v_rows  integer;
begin
  if p_phone_e164 is null or p_phone_e164 !~ '^\+[1-9][0-9]{7,14}$'
     or p_actor is null or char_length(btrim(p_actor)) not between 1 and 80 then
    return jsonb_build_object('result', 'invalid_input', 'rows', 0);
  end if;
  lock table public.sms_platform_numbers in share mode;
  if not exists (select 1 from public.sms_platform_numbers x where x.phone_e164 = p_phone_e164) then
    return jsonb_build_object('result', 'not_a_platform_number', 'rows', 0);
  end if;
  if exists (
    select 1 from public.studio_sms_senders ss
     where ss.status <> 'released' and p_phone_e164 in (ss.phone_number, ss.claimed_phone_number)) then
    return jsonb_build_object('result', 'held_by_studio', 'rows', 0);
  end if;
  lock table public.sms_legacy_stop_attribution in share row exclusive mode;
  select a.sender_e164 into v_named from public.sms_legacy_stop_attribution a;
  if v_named is not null and v_named <> p_phone_e164 then
    return jsonb_build_object('result', 'attributed_to_another_number', 'rows', 0);
  end if;
  -- Writers wait while the rows change. A START read before this commits saw no STOP on the shared number and lifted nothing, so the
  -- client stays stopped until they send START again: fail closed.
  lock table public.sms_keyword_events in share row exclusive mode;
  perform pg_catalog.set_config('hone.sms_legacy_attribution', 'on', true);
  update public.sms_keyword_events k
     set sender_e164 = p_phone_e164
   where k.sender_e164 is null and k.kind = 'stop' and k.source = 'legacy_row_opt_out';
  get diagnostics v_rows = row_count;
  perform pg_catalog.set_config('hone.sms_legacy_attribution', 'off', true);
  -- The attributed STOPs now stand on the shared number only, so every number approved before 0427 takes them over here.
  perform public.sms_carry_shared_stops_to_approved_senders();
  if v_named is null then
    insert into public.sms_legacy_stop_attribution (sender_e164, rows_updated, actor) values (p_phone_e164, v_rows, btrim(p_actor));
    return jsonb_build_object('result', 'attributed', 'rows', v_rows);
  end if;
  return jsonb_build_object('result', 'already_attributed', 'rows', v_rows);
end;
$$;
revoke execute on function public.attribute_legacy_sms_stops(text, text) from public;
revoke execute on function public.attribute_legacy_sms_stops(text, text) from anon;
revoke execute on function public.attribute_legacy_sms_stops(text, text) from authenticated;
revoke execute on function public.attribute_legacy_sms_stops(text, text) from service_role;
grant execute on function public.attribute_legacy_sms_stops(text, text) to service_role;
comment on function public.attribute_legacy_sms_stops(text, text) is
  'HON-93 (0427). Names the shared number that received every pre-stack STOP: the 0410 backfilled STOPs with no sender take it as their sender, so a START to it lifts them. Only a listed platform number no studio holds; once named, another number is refused. Returns {result: attributed | already_attributed | not_a_platform_number | held_by_studio | attributed_to_another_number | invalid_input, rows}. service_role only.';

-- The shared fallback reads this before it sends: a shared number other than the one named above never sends (fail closed).
create or replace function public.sms_legacy_stop_sender()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object('sender', (select a.sender_e164 from public.sms_legacy_stop_attribution a));
$$;
revoke execute on function public.sms_legacy_stop_sender() from public;
revoke execute on function public.sms_legacy_stop_sender() from anon;
revoke execute on function public.sms_legacy_stop_sender() from authenticated;
revoke execute on function public.sms_legacy_stop_sender() from service_role;
grant execute on function public.sms_legacy_stop_sender() to service_role;
comment on function public.sms_legacy_stop_sender() is
  'HON-93 (0427). {sender}: the shared number the pre-stack STOPs were attributed to, or null before the operator names it. service_role only.';

-- The once-per-sender carry marker (section 5): one row per sender and number whose move from the shared number has run.
create table public.sms_shared_stop_carries (
  sender_id    uuid        not null,
  sender_e164  text        not null check (sender_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  created_at   timestamptz not null default pg_catalog.clock_timestamp(),
  primary key (sender_id, sender_e164)
);
alter table public.sms_shared_stop_carries enable row level security;
alter table public.sms_shared_stop_carries force row level security;
revoke all on public.sms_shared_stop_carries from public, anon, authenticated, service_role;
create trigger sms_shared_stop_carries_row_guard before update or delete on public.sms_shared_stop_carries
  for each row execute function public.sms_platform_numbers_guard();
create trigger sms_shared_stop_carries_truncate_guard before truncate on public.sms_shared_stop_carries
  for each statement execute function public.sms_platform_numbers_guard();

-- A studio whose own number has a keyword row (a STOP or START sent to it, or a STOP carried to it) never falls back to the shared
-- number: STOP is per sending number, so a STOP to its own number would not block the shared one. A studio whose own number never
-- sent or never received a keyword keeps the shared number while its approval is pending (review P1: no studio loses texting).
-- A studio that has moved to its own number (a carry marker exists for any of its senders) never falls back either, even when that
-- number lapses: a STOP sent to the shared number after the move is not carried at re-approval, so it must never have been possible
-- (privacy P1, fail closed). While its own number is lapsed it sends no texts; email continues.
create or replace function public.studio_sms_shared_fallback_refused(p_studio_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1
      from public.studio_sms_senders s
      join public.sms_keyword_events k on k.sender_e164 in (s.phone_number, s.claimed_phone_number)
     where s.studio_id = p_studio_id)
  or exists (
    select 1
      from public.studio_sms_senders s
      join public.sms_shared_stop_carries c on c.sender_id = s.id
     where s.studio_id = p_studio_id);
$$;
revoke execute on function public.studio_sms_shared_fallback_refused(uuid) from public;
revoke execute on function public.studio_sms_shared_fallback_refused(uuid) from anon;
revoke execute on function public.studio_sms_shared_fallback_refused(uuid) from authenticated;
revoke execute on function public.studio_sms_shared_fallback_refused(uuid) from service_role;
grant execute on function public.studio_sms_shared_fallback_refused(uuid) to service_role;
comment on function public.studio_sms_shared_fallback_refused(uuid) is
  'HON-93 (0427). true when any number this studio holds has a keyword row, or the studio has moved to its own number (a carry marker), so its texts never fall back to the shared number. service_role only.';

-- ---------------------------------------------------------------------------
-- 5. A STOP carries over when a studio moves from the shared number to its own (Sam, 11 Dec 2026)
-- ---------------------------------------------------------------------------
-- Changing senders must not get around an opt-out. When a studio's own number becomes its approved sender (the 0423 resolver's
-- condition: the sender row active, its campaign binding verified for that number and service), every STOP standing on a Hone
-- platform number is copied to the new number: same phone, same time, source carried_from_shared. It then blocks the new number like
-- a STOP sent to it, and only a START to the new number lifts it; a separate consent withdrawal is untouched. The copy is written in
-- the same transaction as the approval, so if it fails the approval fails and the studio sends nothing (fail closed).
-- Carry when the provider ledger or an appointment SMS claim shows the studio may have texted before approval. Before approval,
-- those texts use the shared number. A studio with no such send evidence does not inherit the shared number's STOPs. Another
-- studio's sender is never touched. A STOP to the shared number already lifted by a START to it is not standing, so nothing carries;
-- a STOP to the shared number after the move stays the shared number's. The carry runs once per sender and number, at the move: a
-- marker row is written with it, so a later campaign-binding refresh or re-approval carries nothing, neither a later shared-number
-- STOP nor again a STOP the client has since lifted with a START to the new number.
alter table public.sms_keyword_events drop constraint if exists sms_keyword_events_source_check;
alter table public.sms_keyword_events add constraint sms_keyword_events_source_check
  check (source in ('twilio_inbound', 'legacy_row_opt_out', 'provider_21610', 'carried_from_shared'));

create or replace function public.sms_carry_shared_stops(p_sender_id uuid)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_studio uuid;
  v_phone  text;
  v_rows   integer;
begin
  select s.studio_id, s.phone_number into v_studio, v_phone
    from public.studio_sms_senders s
    join public.studio_sms_sender_campaign_bindings b on b.sender_id = s.id and b.studio_id = s.studio_id
   where s.id = p_sender_id
     and s.status = 'active' and s.phone_number is not null and s.messaging_service_sid is not null
     and b.campaign_status = 'verified' and b.phone_number = s.phone_number and b.messaging_service_sid = s.messaging_service_sid;
  if v_phone is null then
    return 0;
  end if;
  -- Order (review P1): until the operator names the shared number (attribute_legacy_sms_stops), a pre-stack STOP has no sender and
  -- blocks every number, this one included, so no studio number is approved before it. The refusal fails the approval transaction.
  if exists (select 1 from public.sms_keyword_events k
              where k.sender_e164 is null and k.kind = 'stop' and k.source = 'legacy_row_opt_out') then
    raise exception 'sms_carry_shared_stops: run attribute_legacy_sms_stops before approving a studio number'
      using errcode = '55000', hint = 'legacy_stops_unattributed';
  end if;
  -- The move happens once per sender and number. A concurrent approval waits on the key and then carries nothing.
  insert into public.sms_shared_stop_carries (sender_id, sender_e164) values (p_sender_id, v_phone) on conflict do nothing;
  if not found then
    return 0;
  end if;
  -- Appointment sends claim the appointment even when the outbound delivery ledger cannot record a row.
  -- A claimed waitlist message can be in flight, and an unknown delivery may have reached Twilio.
  if not exists (
       select 1 from public.sms_outbound_messages m where m.studio_id = v_studio
         and (m.provider_message_sid is not null or m.status = 'unknown'
           or (m.status = 'claimed' and m.purpose in ('waitlist_invitation', 'waitlist_join_acknowledgement')))
     )
     and not exists (
       select 1 from public.appointments a where a.studio_id = v_studio
         and greatest(a.sms_confirmation_send_attempts, a.sms_reminder_24h_send_attempts, a.sms_reminder_2h_send_attempts) > 0
     ) then
    return 0;
  end if;
  -- Keyword writers wait, so no STOP or START on the shared number lands between the read and the copy.
  lock table public.sms_keyword_events in share row exclusive mode;
  insert into public.sms_keyword_events (sender_e164, phone_e164, phone_hash, hash_key_id, kind, source, message_sid, occurred_at)
  select v_phone, st.phone_e164, st.phone_hash, st.hash_key_id, 'stop', 'carried_from_shared', null, st.occurred_at
    from (
      -- One phone is one identity: its hash under a key when it has one (a backfilled row keeps its plaintext too), else the plaintext.
      -- A plaintext row and a hash-only row of the same phone cannot be matched here, so each is read on its own: at worst a STOP its
      -- START lifted under the other spelling is carried, which blocks (fail closed), never sends.
      select distinct on (k.sender_e164, ident)
             k.sender_e164, k.phone_e164, k.hash_key_id, k.phone_hash, k.kind, k.occurred_at,
             coalesce(k.hash_key_id || ':' || pg_catalog.encode(k.phone_hash, 'hex'), k.phone_e164) as ident
        from public.sms_keyword_events k
       where k.sender_e164 in (select x.phone_e164 from public.sms_platform_numbers x where x.phone_e164 is not null)
       order by k.sender_e164, ident, k.seq desc
    ) st
   where st.kind = 'stop'
     and not exists (
       select 1 from public.sms_keyword_events c
        where c.sender_e164 = v_phone and c.source = 'carried_from_shared'
          and coalesce(c.hash_key_id || ':' || pg_catalog.encode(c.phone_hash, 'hex'), c.phone_e164) = st.ident)
   order by st.occurred_at;
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;
revoke all privileges on function public.sms_carry_shared_stops(uuid) from public, anon, authenticated, service_role;

-- Review P2: an approval that predates 0427 never fired the triggers below, so its carry runs when the shared number is listed or
-- its pre-stack STOPs are named. While a pre-stack STOP has no sender it blocks every number already, and nothing is carried yet.
create or replace function public.sms_carry_shared_stops_to_approved_senders()
returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_id    uuid;
  v_total integer := 0;
begin
  if exists (select 1 from public.sms_keyword_events k
              where k.sender_e164 is null and k.kind = 'stop' and k.source = 'legacy_row_opt_out') then
    return 0;
  end if;
  for v_id in select s.id from public.studio_sms_senders s where s.status = 'active' order by s.id loop
    v_total := v_total + public.sms_carry_shared_stops(v_id);
  end loop;
  return v_total;
end;
$$;
revoke all privileges on function public.sms_carry_shared_stops_to_approved_senders() from public, anon, authenticated, service_role;

create or replace function public.sms_carry_shared_stops_on_approval()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_table_name = 'studio_sms_senders' then
    perform public.sms_carry_shared_stops(new.id);
  else
    perform public.sms_carry_shared_stops(new.sender_id);
  end if;
  return null;
end;
$$;
revoke all privileges on function public.sms_carry_shared_stops_on_approval() from public, anon, authenticated, service_role;
create trigger studio_sms_senders_carry_shared_stops
  after insert or update of status, phone_number, messaging_service_sid on public.studio_sms_senders
  for each row execute function public.sms_carry_shared_stops_on_approval();
create trigger studio_sms_sender_campaign_bindings_carry_shared_stops
  after insert or update of campaign_status, phone_number, messaging_service_sid on public.studio_sms_sender_campaign_bindings
  for each row execute function public.sms_carry_shared_stops_on_approval();

-- ---------------------------------------------------------------------------
-- In-file self-check
-- ---------------------------------------------------------------------------
do $$
declare
  v_role text;
  v_fn   text;
  v_tbl  text;
begin
  foreach v_fn in array array[
    'public.set_studio_sms_pause(uuid, boolean, text, text)',
    'public.studio_sms_pause_state(uuid)',
    'public.register_sms_platform_number(text, text, text)',
    'public.attribute_legacy_sms_stops(text, text)',
    'public.sms_legacy_stop_sender()',
    'public.resolve_approved_studio_sms_sender(uuid)',
    'public.studio_sms_shared_fallback_refused(uuid)'] loop
    foreach v_role in array array['anon', 'authenticated'] loop
      if has_function_privilege(v_role, v_fn, 'execute') then
        raise exception '0427 self-check: % can execute %', v_role, v_fn using errcode = 'check_violation';
      end if;
    end loop;
    if not has_function_privilege('service_role', v_fn, 'execute') then
      raise exception '0427 self-check: service_role cannot execute %', v_fn using errcode = 'check_violation';
    end if;
  end loop;
  foreach v_fn in array array[
    'public.studio_sms_paused(uuid)',
    'public.studio_sms_pause_events_guard()',
    'public.sms_platform_numbers_guard()',
    'public.studio_sms_senders_refuse_platform_number()',
    'public.sms_carry_shared_stops(uuid)',
    'public.sms_carry_shared_stops_on_approval()'] loop
    foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
      if has_function_privilege(v_role, v_fn, 'execute') then
        raise exception '0427 self-check: % can execute %', v_role, v_fn using errcode = 'check_violation';
      end if;
    end loop;
  end loop;
  foreach v_tbl in array array['public.studio_sms_pause_events', 'public.sms_platform_numbers', 'public.sms_legacy_stop_attribution',
                                'public.sms_shared_stop_carries'] loop
    foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
      if has_table_privilege(v_role, v_tbl, 'select, insert, update, delete, truncate, references, trigger') then
        raise exception '0427 self-check: % holds a privilege on %', v_role, v_tbl using errcode = 'check_violation';
      end if;
    end loop;
  end loop;
end $$;

commit;
