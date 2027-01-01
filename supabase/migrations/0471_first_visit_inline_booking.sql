-- ORDER: apply this BEFORE the application change ships
-- HON-142 inline first-visit booking. A new client books from the booking page
-- without an email detour. The server creates a fresh, isolated client (never an
-- existing one: a typed address that already belongs to a client of the studio is
-- kept only as pending_email, so nothing is claimed, merged or disclosed), a 0470
-- hold, and a booking-scoped portal session bound to that hold. Booking scope never
-- opens the full portal. Owner policies say what a first visit needs before it is
-- confirmed: a card (with its authorization), the intake, and which consent forms.
-- Every default keeps today's behaviour. Lock order as 0470: studios, studio
-- capacity lock, services, holds.
begin;
set local lock_timeout = '5s';

alter table public.studios
  add column booking_card_policy text not null default 'disabled'
    constraint studios_booking_card_policy_check
    check (booking_card_policy in ('disabled', 'optional', 'required')),
  add column booking_intake_policy text not null default 'before_confirmation'
    constraint studios_booking_intake_policy_check
    check (booking_intake_policy in ('before_confirmation', 'after_booking', 'not_requested'));

-- A studio that already requires a card on file keeps that rule for first visits.
-- The studio-wide null-mode row wins, as in get_studio_payment_settings_display.
update public.studios s
   set booking_card_policy = 'required'
 where coalesce(
         (select ph.require_card_on_file
            from public.studio_payment_settings ph
           where ph.studio_id = s.id and ph.stripe_livemode is null),
         (select bool_or(m.require_card_on_file)
            from public.studio_payment_settings m
           where m.studio_id = s.id and m.stripe_livemode is not null),
         false);

-- Null keeps the 0470 rule for the form: due before booking unless it is a card
-- authorization (the card step) or a photo consent (always optional).
alter table public.consent_form_templates
  add column booking_requirement text
    constraint consent_form_templates_booking_requirement_check
    check (booking_requirement in ('before_booking', 'after_booking', 'not_requested'));

alter table public.clients
  add column first_visit_isolated_at timestamptz,
  add column pending_email text,
  add constraint clients_pending_email_isolated
    check (pending_email is null or (first_visit_isolated_at is not null and email is null));

alter table public.client_portal_sessions
  add column scope text not null default 'full'
    constraint client_portal_sessions_scope_check check (scope in ('full', 'booking')),
  add column booking_hold_id uuid references public.public_booking_holds (id) on delete cascade,
  add constraint client_portal_sessions_booking_hold
    check ((scope = 'booking') = (booking_hold_id is not null));

-- The booking steps a client still owes, checked by the database itself. 0470's rule with the
-- owner's policies: the intake only while booking_intake_policy is before_confirmation; a consent
-- form only while its effective requirement is before_booking (card authorization and photo consent
-- never: the first is the card step, the second is optional); and, for a first visit, the card step
-- while booking_card_requirement_met says no. Returns 'intake', 'consents', 'card' or null.
create function public.booking_card_requirement_met(p_studio_id uuid, p_client_id uuid, p_hold_id uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  v_policy text;
  v_card boolean;
  v_authorized boolean;
begin
  select s.booking_card_policy into v_policy from public.studios s where s.id = p_studio_id;
  if v_policy is null or v_policy = 'disabled' then return true; end if;
  if p_hold_id is not null and not exists (
    select 1 from public.public_booking_holds h
     where h.id = p_hold_id and h.studio_id = p_studio_id and h.client_id = p_client_id
  ) then
    return false;
  end if;

  v_card := exists (
    select 1 from public.client_payment_methods m
     where m.studio_id = p_studio_id and m.client_id = p_client_id and m.status = 'active'
  );
  v_authorized := exists (
    select 1 from public.consent_form_templates t
     where t.studio_id = p_studio_id and t.is_live and t.status = 'active'
       and t.form_type = 'card_authorization'
       and (select s.template_version from public.client_consent_signatures s
             where s.studio_id = p_studio_id and s.client_id = p_client_id and s.template_id = t.id
             order by s.signed_at desc limit 1) = t.version
  );
  if v_policy = 'required' then return v_card and v_authorized; end if;
  return not v_card or v_authorized;
end;
$$;

create or replace function public.client_booking_steps_pending(p_studio_id uuid, p_client_id uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  v_intake jsonb;
  v_found boolean;
  v_intake_policy text;
  v_first_visit boolean;
begin
  select s.booking_intake_policy into v_intake_policy from public.studios s where s.id = p_studio_id;
  select f.responses into v_intake from public.client_intake_forms f
   where f.studio_id = p_studio_id and f.client_id = p_client_id
     and f.status in ('submitted', 'reviewed') and f.deleted_at is null
   order by f.created_at desc limit 1;
  get diagnostics v_found = row_count;
  if not v_found and v_intake_policy is distinct from 'after_booking'
     and v_intake_policy is distinct from 'not_requested' then
    return 'intake';
  end if;

  if exists (
    select 1 from public.consent_form_templates t
     where t.studio_id = p_studio_id and t.is_live and t.status = 'active'
       and t.form_type not in ('card_authorization', 'photo_consent')
       and coalesce(t.booking_requirement, 'before_booking') = 'before_booking'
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

  select c.awaiting_first_booking into v_first_visit from public.clients c
   where c.id = p_client_id and c.studio_id = p_studio_id;
  if coalesce(v_first_visit, false) and not public.booking_card_requirement_met(p_studio_id, p_client_id, null) then
    return 'card';
  end if;
  return null;
end;
$$;

-- Outcomes: created, reused (the same booking session's isolated client, which has no appointment
-- yet, takes a new hold), not_enabled, new_client_admission_refused, invalid_details, or a refusal
-- from create_public_booking_hold. Nothing is written unless a hold is created. The caller supplies
-- only typed details and a fresh session token hash; it never supplies a client.
create function public.start_first_visit_booking(
  p_studio_id uuid,
  p_service_id uuid,
  p_practitioner_id uuid,
  p_starts_at timestamptz,
  p_name text,
  p_email text,
  p_phone text,
  p_session_token_hash text,
  p_session_expires_at timestamptz,
  p_previous_session_token_hash text default null
)
returns table (result text, client_id uuid, hold_id uuid, starts_at timestamptz, ends_at timestamptz, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  v_enabled boolean;
  v_mode text;
  v_client uuid;
  v_session uuid;
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_hold record;
begin
  if v_email is null or v_name is null or v_phone is null
     or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     or length(v_name) > 200 or length(v_email) > 254 or length(v_phone) > 40
     or p_session_token_hash is null or length(p_session_token_hash) <> 64
     or p_session_expires_at is null or p_session_expires_at <= now()
     or p_session_expires_at > now() + interval '1 day' then
    return query select 'invalid_details'::text, null::uuid, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;

  select s.booking_steps_v6_enabled, s.new_client_admission_mode into v_enabled, v_mode
    from public.studios s where s.id = p_studio_id for update;
  if not found or not coalesce(v_enabled, false) then
    return query select 'not_enabled'::text, null::uuid, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;
  if v_mode is distinct from 'open' then
    return query select 'new_client_admission_refused'::text, null::uuid, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;

  if p_previous_session_token_hash is not null then
    select ps.id, ps.client_id into v_session, v_client
      from public.client_portal_sessions ps
      join public.clients c on c.id = ps.client_id and c.studio_id = ps.studio_id
     where ps.session_token_hash = p_previous_session_token_hash
       and ps.studio_id = p_studio_id and ps.scope = 'booking'
       and ps.revoked_at is null and ps.expires_at > now()
       and c.first_visit_isolated_at is not null and c.awaiting_first_booking and c.archived_at is null;
  end if;

  -- Constraint: a refused hold rolls back the new client and keeps a reused session's earlier hold.
  begin
    if v_client is null then
      insert into public.clients (studio_id, name, phone, awaiting_first_booking, first_visit_isolated_at)
      values (p_studio_id, v_name, v_phone, true, now())
      returning id into v_client;
    else
      update public.clients c set name = v_name, phone = v_phone where c.id = v_client;
    end if;
    begin
      update public.clients c set email = v_email, pending_email = null where c.id = v_client;
    exception when unique_violation then
      update public.clients c set email = null, pending_email = v_email where c.id = v_client;
    end;

    select * into v_hold from public.create_public_booking_hold(p_studio_id, v_client, p_service_id, p_starts_at, p_practitioner_id) h;
    if v_hold.result is distinct from 'created' then
      raise exception 'first visit hold refused' using errcode = 'HFV01';
    end if;

    if v_session is null then
      insert into public.client_portal_sessions (studio_id, client_id, session_token_hash, expires_at, scope, booking_hold_id)
      values (p_studio_id, v_client, p_session_token_hash, p_session_expires_at, 'booking', v_hold.hold_id);
    else
      update public.client_portal_sessions ps
         set booking_hold_id = v_hold.hold_id, session_token_hash = p_session_token_hash,
             expires_at = p_session_expires_at
       where ps.id = v_session;
    end if;
  exception when sqlstate 'HFV01' then
    return query select coalesce(v_hold.result, 'unavailable')::text, null::uuid, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end;

  return query select case when v_session is null then 'created' else 'reused' end,
                      v_client, v_hold.hold_id, v_hold.starts_at, v_hold.ends_at, v_hold.expires_at;
end;
$$;

revoke all on function public.booking_card_requirement_met(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.client_booking_steps_pending(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.start_first_visit_booking(uuid, uuid, uuid, timestamptz, text, text, text, text, timestamptz, text) from public, anon, authenticated, service_role;
grant execute on function public.booking_card_requirement_met(uuid, uuid, uuid) to service_role;
grant execute on function public.start_first_visit_booking(uuid, uuid, uuid, timestamptz, text, text, text, text, timestamptz, text) to service_role;

commit;
