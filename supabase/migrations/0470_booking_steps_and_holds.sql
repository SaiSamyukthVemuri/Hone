-- ORDER: apply this BEFORE the application change ships
-- Client Portal V6 booking steps. Off for every studio until
-- studios.booking_steps_v6_enabled is set. A client verifies an email, holds a
-- slot, completes the required steps, and only then confirms. A hold blocks
-- other holds, never staff and never an appointment. Confirmation re-runs the
-- public booking command, so a slot taken meanwhile is refused.
-- Lock order everywhere: studios, studio capacity lock, services, holds.
begin;
set local lock_timeout = '5s';

alter table public.studios
  add column booking_steps_v6_enabled boolean not null default false;

alter table public.clients
  add column awaiting_first_booking boolean not null default false;

create function public.clients_clear_awaiting_first_booking()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.clients c
     set awaiting_first_booking = false
   where c.id = new.client_id
     and c.studio_id = new.studio_id
     and c.awaiting_first_booking;
  return null;
end;
$$;
revoke all on function public.clients_clear_awaiting_first_booking() from public, anon, authenticated, service_role;

create trigger appointments_clear_awaiting_first_booking
  after insert on public.appointments
  for each row when (new.client_id is not null)
  execute function public.clients_clear_awaiting_first_booking();

create table public.client_portal_signup_links (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null references public.studios (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  email_normalized text not null
    check (email_normalized = lower(btrim(email_normalized)) and length(email_normalized) between 3 and 320),
  full_name text not null check (length(btrim(full_name)) between 1 and 200),
  phone text check (phone is null or length(phone) <= 40),
  service_id uuid references public.services (id) on delete set null,
  starts_at timestamptz,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now(),
  created_ip_hash text,
  user_agent_hash text
);
create index client_portal_signup_links_expiry_idx on public.client_portal_signup_links (expires_at);
alter table public.client_portal_signup_links enable row level security;
revoke all on public.client_portal_signup_links from public, anon, authenticated, service_role;
grant insert on public.client_portal_signup_links to service_role;

create table public.public_booking_holds (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null,
  client_id uuid not null,
  service_id uuid not null references public.services (id) on delete cascade,
  practitioner_id uuid references public.practitioners (id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  expires_at timestamptz not null,
  released_at timestamptz,
  consumed_at timestamptz,
  appointment_id uuid references public.appointments (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint public_booking_holds_interval check (ends_at > starts_at),
  constraint public_booking_holds_same_studio_fk
    foreign key (studio_id, client_id) references public.clients (studio_id, id) on delete cascade
);
create unique index public_booking_holds_one_open_per_client
  on public.public_booking_holds (client_id)
  where released_at is null and consumed_at is null;
create index public_booking_holds_open_window_idx
  on public.public_booking_holds (studio_id, starts_at)
  where released_at is null and consumed_at is null;
alter table public.public_booking_holds enable row level security;
revoke all on public.public_booking_holds from public, anon, authenticated, service_role;
grant select on public.public_booking_holds to service_role;

-- Outcomes: created, existing (an active client already holds this email),
-- invalid, consumed, expired, archived, admission_refused.
create function public.consume_portal_signup_link(p_token_hash text)
returns table (result text, studio_id uuid, client_id uuid, service_id uuid, starts_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  v_link public.client_portal_signup_links%rowtype;
  v_mode text;
  v_client uuid;
  v_archived boolean;
begin
  select * into v_link from public.client_portal_signup_links l
   where l.token_hash = p_token_hash
   for update;
  if not found then
    return query select 'invalid'::text, null::uuid, null::uuid, null::uuid, null::timestamptz; return;
  end if;
  if v_link.consumed_at is not null then
    return query select 'consumed'::text, null::uuid, null::uuid, null::uuid, null::timestamptz; return;
  end if;
  if v_link.expires_at <= now() then
    return query select 'expired'::text, null::uuid, null::uuid, null::uuid, null::timestamptz; return;
  end if;

  select s.new_client_admission_mode into v_mode
    from public.studios s where s.id = v_link.studio_id for share;

  update public.client_portal_signup_links l set consumed_at = now() where l.id = v_link.id;

  select c.id, c.archived_at is not null into v_client, v_archived
    from public.clients c
   where c.studio_id = v_link.studio_id and c.normalized_email = v_link.email_normalized;
  if found then
    if v_archived then
      return query select 'archived'::text, null::uuid, null::uuid, null::uuid, null::timestamptz; return;
    end if;
    return query select 'existing'::text, v_link.studio_id, v_client, v_link.service_id, v_link.starts_at; return;
  end if;

  if v_mode is distinct from 'open' then
    return query select 'admission_refused'::text, null::uuid, null::uuid, null::uuid, null::timestamptz; return;
  end if;

  begin
    insert into public.clients (studio_id, name, email, phone, awaiting_first_booking)
    values (v_link.studio_id, btrim(v_link.full_name), v_link.email_normalized, v_link.phone, true)
    returning id into v_client;
  exception when unique_violation then
    select c.id, c.archived_at is not null into v_client, v_archived
      from public.clients c
     where c.studio_id = v_link.studio_id and c.normalized_email = v_link.email_normalized;
    if v_client is null or v_archived then
      return query select 'archived'::text, null::uuid, null::uuid, null::uuid, null::timestamptz; return;
    end if;
    return query select 'existing'::text, v_link.studio_id, v_client, v_link.service_id, v_link.starts_at; return;
  end;
  return query select 'created'::text, v_link.studio_id, v_client, v_link.service_id, v_link.starts_at;
end;
$$;

-- Outcomes: created, studio_not_found, not_enabled, client_unavailable,
-- new_client_admission_refused, invalid_service, invalid_time,
-- outside_horizon, slot_held, no_practitioner_available, or any validate_public_booking_slot(_v2) code.
create function public.create_public_booking_hold(
  p_studio_id uuid,
  p_client_id uuid,
  p_service_id uuid,
  p_starts_at timestamptz,
  p_practitioner_id uuid default null
)
returns table (result text, hold_id uuid, starts_at timestamptz, ends_at timestamptz, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  v_tz text;
  v_horizon integer;
  v_mode text;
  v_enabled boolean;
  v_capacity boolean;
  v_booking_on boolean;
  v_buffer integer;
  v_archived boolean;
  v_awaiting boolean;
  v_duration integer;
  v_ends timestamptz;
  v_owner uuid;
  v_avail text;
  v_hold uuid;
  v_expires timestamptz;
begin
  select s.timezone, coalesce(s.public_booking_horizon_months, 3), s.new_client_admission_mode,
         s.booking_steps_v6_enabled, s.practitioner_capacity_enabled,
         coalesce(s.practitioner_capacity_booking_enabled, false), greatest(coalesce(s.buffer_minutes, 0), 0)
    into v_tz, v_horizon, v_mode, v_enabled, v_capacity, v_booking_on, v_buffer
    from public.studios s where s.id = p_studio_id
   for update;
  if not found then
    return query select 'studio_not_found'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;
  if not v_enabled then
    return query select 'not_enabled'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;
  perform public.acquire_studio_capacity_lock(p_studio_id);

  select c.archived_at is not null, c.awaiting_first_booking into v_archived, v_awaiting
    from public.clients c where c.id = p_client_id and c.studio_id = p_studio_id;
  if not found or v_archived then
    return query select 'client_unavailable'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;
  if v_awaiting and v_mode is distinct from 'open' then
    return query select 'new_client_admission_refused'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;

  select sv.default_duration_minutes into v_duration
    from public.services sv
   where sv.id = p_service_id and sv.studio_id = p_studio_id and sv.active = true
   for update;
  if not found or v_duration is null or v_duration <= 0 then
    return query select 'invalid_service'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;

  if p_starts_at is null or p_starts_at <= now() then
    return query select 'invalid_time'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;
  if (p_starts_at at time zone v_tz)::date > (now() at time zone v_tz)::date + (v_horizon * 31) then
    return query select 'outside_horizon'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;
  v_ends := p_starts_at + make_interval(mins => v_duration);

  if p_practitioner_id is not null then
    v_avail := public.validate_public_booking_slot_v2(p_studio_id, p_practitioner_id, p_service_id, p_starts_at, v_ends);
    v_owner := p_practitioner_id;
  elsif v_booking_on then
    -- "Any available" holds use the same resolver confirmation uses (0416), so an owner
    -- who is not eligible for the service cannot refuse a slot an eligible practitioner can take.
    -- The hold stays unassigned; confirmation resolves the practitioner again under its own lock.
    if public.resolve_public_any_available_practitioner(p_studio_id, p_service_id, p_starts_at, v_ends) is null then
      return query select 'no_practitioner_available'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
    end if;
    v_avail := 'ok';
    v_owner := null;
  else
    select case when count(*) = 1 then (array_agg(pr.id))[1] else null end into v_owner
      from (select p.id from public.practitioners p
             where p.studio_id = p_studio_id and p.active = true and p.role = 'owner'
             order by p.id limit 2) pr;
    v_avail := public.validate_public_booking_slot(p_studio_id, v_owner, p_service_id, p_starts_at, v_ends);
    v_owner := null;
  end if;
  if v_avail <> 'ok' then
    return query select v_avail, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;

  if exists (
    select 1 from public.public_booking_holds h
     where h.studio_id = p_studio_id
       and h.client_id <> p_client_id
       and h.released_at is null and h.consumed_at is null
       and h.expires_at > now()
       and h.starts_at < v_ends + make_interval(mins => v_buffer)
       and h.ends_at + make_interval(mins => v_buffer) > p_starts_at
       and (not v_capacity or h.practitioner_id is null or v_owner is null or h.practitioner_id = v_owner)
  ) then
    return query select 'slot_held'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;

  update public.public_booking_holds h
     set released_at = now()
   where h.client_id = p_client_id and h.released_at is null and h.consumed_at is null;

  v_expires := now() + interval '20 minutes';
  insert into public.public_booking_holds
    (studio_id, client_id, service_id, practitioner_id, starts_at, ends_at, expires_at)
  values (p_studio_id, p_client_id, p_service_id, v_owner, p_starts_at, v_ends, v_expires)
  returning id into v_hold;

  return query select 'created'::text, v_hold, p_starts_at, v_ends, v_expires;
end;
$$;

create function public.release_public_booking_hold(p_hold_id uuid, p_client_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.public_booking_holds h
     set released_at = now()
   where h.id = p_hold_id and h.client_id = p_client_id
     and h.released_at is null and h.consumed_at is null;
  return found;
end;
$$;

-- The booking steps a client still owes, checked by the database itself: a submitted intake, then
-- every live active consent except card authorization (the card step) and photo consent (optional),
-- accepted at its current text through a signature or the latest submitted intake. The hash is the
-- one lib/consent/template-snapshot.ts computes. Returns 'intake', 'consents' or null when complete.
create function public.client_booking_steps_pending(p_studio_id uuid, p_client_id uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  v_intake jsonb;
  v_found boolean;
begin
  select f.responses into v_intake from public.client_intake_forms f
   where f.studio_id = p_studio_id and f.client_id = p_client_id
     and f.status in ('submitted', 'reviewed') and f.deleted_at is null
   order by f.created_at desc limit 1;
  get diagnostics v_found = row_count;
  if not v_found then return 'intake'; end if;

  if exists (
    select 1 from public.consent_form_templates t
     where t.studio_id = p_studio_id and t.is_live and t.status = 'active'
       and t.form_type not in ('card_authorization', 'photo_consent')
       and not exists (
         select 1 from public.client_consent_signatures s
          where s.studio_id = p_studio_id and s.client_id = p_client_id and s.template_id = t.id
            and s.response = 'accepted'
            and s.template_hash = encode(pg_catalog.sha256(convert_to(t.title || E'\n---\n' || t.body || E'\n---\n' || t.version::text, 'UTF8')), 'hex')
       )
       and not exists (
         select 1 from jsonb_array_elements(coalesce(v_intake -> 'intake_consent_responses' -> 'forms', '[]'::jsonb)) f
          where f ->> 'template_id' = t.id::text and f ->> 'response' = 'accepted'
            and f ->> 'template_hash' = encode(pg_catalog.sha256(convert_to(t.title || E'\n---\n' || t.body || E'\n---\n' || t.version::text, 'UTF8')), 'hex')
       )
  ) then
    return 'consents';
  end if;
  return null;
end;
$$;

-- Outcomes: hold_not_found, hold_released, hold_consumed, hold_expired,
-- steps_pending, new_client_admission_refused, or the result of create_public_appointment_v2.
-- The hold stays open when required steps are pending or first-visit admission is closed.
-- Both are checked under the studio lock. A refusal from the appointment command releases
-- the hold; 23P01 or HB001 raised by that command rolls everything back.
create function public.confirm_public_booking_hold(
  p_hold_id uuid,
  p_client_id uuid,
  p_cancellation_token_hash text,
  p_notes text default null,
  p_referral_source text default null,
  p_first_visit_sms_phone text default null,
  p_first_visit_marketing_consent boolean default null
)
returns table (
  result text, appointment_id uuid, starts_at timestamptz, ends_at timestamptz,
  duration_minutes integer, practitioner_id uuid, created_at timestamptz,
  first_visit_sms_consent_at timestamptz
)
language plpgsql security definer set search_path = '' as $$
declare
  v_studio uuid;
  v_hold public.public_booking_holds%rowtype;
  v_row record;
  v_enabled boolean;
  v_mode text;
  v_first_booking boolean := false;
  v_sms_consent_at timestamptz;
begin
  select h.studio_id into v_studio from public.public_booking_holds h
   where h.id = p_hold_id and h.client_id = p_client_id;
  if not found then
    return query select 'hold_not_found'::text, null::uuid, null::timestamptz, null::timestamptz, null::integer, null::uuid, null::timestamptz, null::timestamptz; return;
  end if;
  select s.booking_steps_v6_enabled, s.new_client_admission_mode into v_enabled, v_mode
    from public.studios s where s.id = v_studio for update;
  perform public.acquire_studio_capacity_lock(v_studio);

  select * into v_hold from public.public_booking_holds h where h.id = p_hold_id for update;
  if v_hold.consumed_at is not null then
    return query select 'hold_consumed'::text, null::uuid, null::timestamptz, null::timestamptz, null::integer, null::uuid, null::timestamptz, null::timestamptz; return;
  end if;
  if v_hold.released_at is not null then
    return query select 'hold_released'::text, null::uuid, null::timestamptz, null::timestamptz, null::integer, null::uuid, null::timestamptz, null::timestamptz; return;
  end if;
  if v_hold.expires_at <= now() then
    update public.public_booking_holds h set released_at = now() where h.id = p_hold_id;
    return query select 'hold_expired'::text, null::uuid, null::timestamptz, null::timestamptz, null::integer, null::uuid, null::timestamptz, null::timestamptz; return;
  end if;

  perform 1 from public.consent_form_templates t where t.studio_id = v_studio for share;
  if public.client_booking_steps_pending(v_studio, p_client_id) is not null then
    return query select 'steps_pending'::text, null::uuid, null::timestamptz, null::timestamptz, null::integer, null::uuid, null::timestamptz, null::timestamptz; return;
  end if;

  select c.awaiting_first_booking into v_first_booking from public.clients c
   where c.id = v_hold.client_id and c.studio_id = v_studio and c.archived_at is null
   for update;
  if v_first_booking and v_mode is distinct from 'open' then
    return query select 'new_client_admission_refused'::text, null::uuid, null::timestamptz, null::timestamptz, null::integer, null::uuid, null::timestamptz, null::timestamptz; return;
  end if;
  v_first_booking := v_enabled and v_first_booking;

  update public.public_booking_holds h set consumed_at = now() where h.id = p_hold_id;

  select * into v_row from public.create_public_appointment_v2(
    v_hold.studio_id, v_hold.client_id, v_hold.service_id, v_hold.starts_at,
    p_cancellation_token_hash, p_notes, case when v_first_booking then p_referral_source end, v_hold.practitioner_id
  ) c;

  if v_row.result = 'created' then
    update public.public_booking_holds h set appointment_id = v_row.appointment_id where h.id = p_hold_id;
    if v_first_booking and p_first_visit_sms_phone is not null then
      update public.clients c set sms_consent_at = now(), sms_consent_source = 'public_booking'
       where c.id = v_hold.client_id and c.studio_id = v_studio and c.phone = p_first_visit_sms_phone
         and c.sms_consent_at is null and c.sms_opted_out_at is null
       returning c.sms_consent_at into v_sms_consent_at;
    end if;
    if v_first_booking and p_first_visit_marketing_consent is not null then
      insert into public.booking_tracking_consents
        (studio_id, appointment_id, client_id, marketing_analytics_consent, consent_text_version, consent_source)
      values (v_studio, v_row.appointment_id, v_hold.client_id, p_first_visit_marketing_consent, 'marketing_analytics_v1', 'portal');
    end if;
  else
    update public.public_booking_holds h set consumed_at = null, released_at = now() where h.id = p_hold_id;
  end if;

  return query select v_row.result::text, v_row.appointment_id, v_row.starts_at, v_row.ends_at,
                      v_row.duration_minutes, v_row.practitioner_id, v_row.created_at, v_sms_consent_at;
end;
$$;

-- Retention for sign-ups that never book. The owner proposed 30 days; deletion stays DISABLED
-- pending final review, so this migration ships only the eligibility read and NO delete and
-- no schedule. A client is eligible only while still awaiting a first booking, older than the
-- period, with no active new-client waitlist entry for the same studio and address, and no row
-- in ANY table that references the client (appointments in any status, clinical records and
-- notes, payments, signed forms, intake, consents, messages, identity audit rows and any table
-- added later), except the five that hold nothing to retain: portal sessions, portal sign-in
-- links, portal sign-in history (owner decision: it alone never blocks cleanup), booking holds
-- and reminder preferences. The reference list is derived from the catalog at
-- call time, so a new table that points at a client excludes it without a code change.
create function public.portal_signup_retention_references()
returns table (table_name text, column_name text)
language sql stable security definer set search_path = '' as $$
  with refs as (
    select c.conrelid::regclass::text as table_name, a.attname::text as column_name
      from pg_catalog.pg_constraint c
      cross join lateral unnest(c.conkey, c.confkey) as k(src, dst)
      join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.src
      join pg_catalog.pg_attribute fa on fa.attrelid = c.confrelid and fa.attnum = k.dst
     where c.contype = 'f' and c.confrelid = 'public.clients'::regclass and fa.attname = 'id'
    union
    select format('%I.%I', n.nspname, r.relname), a.attname::text
      from pg_catalog.pg_class r
      join pg_catalog.pg_namespace n on n.oid = r.relnamespace
      join pg_catalog.pg_attribute a on a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
     where n.nspname = 'public' and r.relkind in ('r', 'p') and a.attname = 'client_id'
       and a.atttypid = 'uuid'::regtype
  )
  select r.table_name, r.column_name from refs r
   where r.table_name not in (
     'public.clients',
     'client_portal_sessions', 'public.client_portal_sessions',
     'client_portal_magic_links', 'public.client_portal_magic_links',
     'client_portal_access_events', 'public.client_portal_access_events',
     'public_booking_holds', 'public.public_booking_holds',
     'client_reminder_preferences', 'public.client_reminder_preferences'
   )
   order by 1, 2;
$$;

create function public.unbooked_portal_signups_eligible_for_purge(p_older_than_days integer, p_limit integer default 200)
returns table (client_id uuid, studio_id uuid)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_ids uuid[];
  v_held uuid[];
  r record;
begin
  if p_older_than_days is null or p_older_than_days < 1 then
    raise exception 'retention period must be at least one day' using errcode = '22023';
  end if;

  select coalesce(array_agg(c.id order by c.created_at, c.id), '{}') into v_ids
    from (
      select c.id, c.created_at from public.clients c
       where c.awaiting_first_booking
         and c.created_at < now() - make_interval(days => p_older_than_days)
         and not exists (
           select 1 from public.new_client_waitlist_entries w
            where w.studio_id = c.studio_id
              and w.status <> 'removed'
              and w.email_normalized = lower(btrim(coalesce(c.email, '')))
         )
       order by c.created_at, c.id
       limit greatest(coalesce(p_limit, 200), 1)
    ) c;

  for r in select * from public.portal_signup_retention_references() loop
    exit when cardinality(v_ids) = 0;
    execute format('select coalesce(array_agg(distinct %I), ''{}'') from %s where %I = any($1)',
                   r.column_name, r.table_name, r.column_name)
      into v_held using v_ids;
    v_ids := array(select x from unnest(v_ids) x where x <> all (v_held));
  end loop;

  return query select c.id, c.studio_id from public.clients c where c.id = any(v_ids) order by c.created_at, c.id;
end;
$$;

revoke all on function public.client_booking_steps_pending(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.consume_portal_signup_link(text) from public, anon, authenticated, service_role;
revoke all on function public.create_public_booking_hold(uuid, uuid, uuid, timestamptz, uuid) from public, anon, authenticated, service_role;
revoke all on function public.release_public_booking_hold(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.confirm_public_booking_hold(uuid, uuid, text, text, text, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.portal_signup_retention_references() from public, anon, authenticated, service_role;
revoke all on function public.unbooked_portal_signups_eligible_for_purge(integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.consume_portal_signup_link(text) to service_role;
grant execute on function public.create_public_booking_hold(uuid, uuid, uuid, timestamptz, uuid) to service_role;
grant execute on function public.release_public_booking_hold(uuid, uuid) to service_role;
grant execute on function public.confirm_public_booking_hold(uuid, uuid, text, text, text, text, boolean) to service_role;
grant execute on function public.portal_signup_retention_references() to service_role;
grant execute on function public.unbooked_portal_signups_eligible_for_purge(integer, integer) to service_role;
commit;
