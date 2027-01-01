-- 0731: Personal renewal of an existing appointment SMS agreement. Requires 0409, 0426, 0471 and 0730.
-- ORDER: apply this BEFORE the application change ships
-- Keep booking, waitlist, sender, STOP and delivery rights unchanged. No historical evidence is inferred.
begin;
set local lock_timeout = '5s';

alter table public.sms_consent_events drop constraint sms_consent_events_source_check;
alter table public.sms_consent_events add constraint sms_consent_events_source_check
  check (source in ('public_booking', 'legacy_client_row', 'practitioner_requested', 'client_portal'));

-- Absence means the original revision (client id). Keep no copy of either contact address.
create table public.sms_renewal_revisions (
  client_id uuid primary key references public.clients (id) on delete cascade,
  revision uuid not null default pg_catalog.gen_random_uuid(),
  -- Only a successful personal renewal against this client's immutable stamp sets this bit. Never a delivery decision.
  renewed_after_stop boolean not null default false
);
alter table public.sms_renewal_revisions enable row level security;
alter table public.sms_renewal_revisions force row level security;
revoke all on public.sms_renewal_revisions from public, anon, authenticated, service_role;

create function public.rotate_sms_renewal_revision(p_client_id uuid)
returns void language sql set search_path = pg_catalog, pg_temp as $$
  insert into public.sms_renewal_revisions (client_id) values (p_client_id)
  on conflict (client_id) do update set revision = excluded.revision;
$$;
revoke all on function public.rotate_sms_renewal_revision(uuid) from public, anon, authenticated, service_role;

create function public.invalidate_sms_renewal_on_contact_change()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform public.rotate_sms_renewal_revision(new.id);
  if old.sms_phone is distinct from new.sms_phone or old.studio_id is distinct from new.studio_id then
    update public.sms_renewal_revisions set renewed_after_stop = false where client_id = new.id and renewed_after_stop;
  end if;
  return new;
end;
$$;
revoke all on function public.invalidate_sms_renewal_on_contact_change() from public, anon, authenticated, service_role;

-- 0409 retires completed bindings across phone changes. Also retire outstanding links, even on a return to the original contact.
create trigger invalidate_sms_renewal_on_contact_change after update on public.clients
  for each row when (old.sms_consent_at is not null and (
    old.sms_phone is distinct from new.sms_phone
    or old.email is distinct from new.email
    or old.studio_id is distinct from new.studio_id
    or old.archived_at is distinct from new.archived_at
    or old.sms_opted_out_at is distinct from new.sms_opted_out_at
    or old.sms_opt_out_source is distinct from new.sms_opt_out_source
  )) execute function public.invalidate_sms_renewal_on_contact_change();

-- One result per subject. Neither another client's agreement on this phone nor the waitlist can fill a missing purpose.
create function public.sms_renewal_agreement(p_studio_id uuid, p_client_id uuid, p_phone text)
returns text language sql stable set search_path = pg_catalog, pg_temp as $$
  with latest as (
    select distinct on (e.purpose) e.purpose, e.source, e.wording_version
      from public.sms_client_consent_bindings b
      join public.sms_consent_events e on e.id = b.event_id and e.client_id = b.client_id
     where b.client_id = p_client_id and e.studio_id = p_studio_id and e.phone_e164 = p_phone
       and e.purpose in ('appointment_confirmations', 'appointment_reminders')
       and e.source <> 'legacy_client_row'
     order by e.purpose, e.created_at desc, e.id desc
  )
  select case
    when count(*) <> 2 or not bool_and(wording_version in (
      'appointment_sms_consent_v1', 'appointment_sms_consent_v2',
      'appointment_sms_consent_v3', 'appointment_sms_consent_v4'
    )) then 'needed'
    when bool_and(source in ('practitioner_requested', 'client_portal')) then 'renewed'
    else 'current'
  end from latest;
$$;
revoke all on function public.sms_renewal_agreement(uuid, uuid, text) from public, anon, authenticated, service_role;

create function public.sms_renewal_context(
  p_studio_id uuid, p_client_id uuid, p_phone text, p_email text,
  p_phone_hashes jsonb, p_key_ids text[]
) returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_revision uuid;
  v_facts jsonb;
  v_stop_count bigint;
  v_last_stop bigint;
begin
  select coalesce(r.revision, c.id) into v_revision
    from public.clients c left join public.sms_renewal_revisions r on r.client_id = c.id
   where c.studio_id = p_studio_id and c.id = p_client_id
     and c.archived_at is null and c.sms_consent_at is not null
     and c.sms_phone = p_phone
     and btrim(coalesce(c.email, ''), public.sms_trimmable_whitespace()) = p_email;
  if not found or public.sms_renewal_agreement(p_studio_id, p_client_id, p_phone) <> 'needed' then
    return null;
  end if;

  -- Renewal never takes the pre-hash fallback. Require exactly one valid hash for each distinct claimed key.
  if jsonb_typeof(p_phone_hashes) is distinct from 'array' or array_ndims(p_key_ids) is distinct from 1 then
    return null;
  end if;
  if jsonb_array_length(p_phone_hashes) <> cardinality(p_key_ids)
     or exists (select 1 from jsonb_array_elements(p_phone_hashes) h
                 where jsonb_typeof(h->'key_id') is distinct from 'string' or jsonb_typeof(h->'hash') is distinct from 'string')
     or (select array_agg(distinct h_key_id order by h_key_id) from public.sms_phone_hash_set(p_phone_hashes))
          is distinct from (select array_agg(k order by k) from unnest(p_key_ids) k)
     or exists (select 1 from public.waitlist_sms_reconsent_events w
                 where w.choice = 'texts' and w.hash_key_id <> all (p_key_ids)) then
    return null;
  end if;

  -- 0730 includes unresolved provider holds and STOPs under older keys. A renewal cannot decide a sender exception.
  v_facts := public.sms_send_permission_facts(p_studio_id, p_phone, null, p_phone_hashes, p_key_ids);
  if v_facts->>'phone' is distinct from p_phone
     or v_facts->'keyring_gap' is distinct from 'false'::jsonb
     or v_facts->'withdrawn' is distinct from 'false'::jsonb
     or jsonb_typeof(v_facts->'keywords') is distinct from 'array'
     or exists (select 1 from jsonb_array_elements(v_facts->'keywords') k
                 where k->'stop_stands' is distinct from 'false'::jsonb
                    or k->>'sender' is null or k->>'last_start_at' is null) then
    return null;
  end if;

  -- 0211 makes row stamps immutable. 0730 above requires a later START by sequence for EVERY stopping sender.
  -- Additionally demand the exact same-phone ledger explanation for each stamp, including recovered holds.
  -- Neither a START on another number nor an unexplained, incomplete or practitioner withdrawal can qualify.
  if exists (
    select 1 from (
      select c.sms_opted_out_at as stamp, c.sms_opt_out_source as source
        from public.clients c where c.sms_phone = p_phone
         and (c.sms_opted_out_at is not null or c.sms_opt_out_source is not null)
      union
      select w.sms_opted_out_at, w.sms_opt_out_source
        from public.new_client_waitlist_entries w where public.sms_normalized_phone(w.phone) = p_phone
         and (w.sms_opted_out_at is not null or w.sms_opt_out_source is not null)
    ) stamped
    where stamped.stamp is null or stamped.source is distinct from 'twilio_stop'
       or (public.sms_send_permission_facts(p_studio_id, p_phone, stamped.stamp, p_phone_hashes, p_key_ids)
           ->'stamp_explained') is distinct from 'true'::jsonb
  ) then
    return null;
  end if;
  -- An immutable row stamp cannot record a second STOP, and a ledger STOP need not stamp a row at all.
  -- Bind the offer to all same-phone STOPs. A later START may allow a fresh offer, never restore an old one.
  -- Use the two indexed phone representations, counting a backfilled event only once. The sequence survives
  -- a key change, a clock tie and attribution of an older STOP. Include the count for a late-committing event.
  select count(*), max(stops.seq) into v_stop_count, v_last_stop
    from (
      select e.seq from public.sms_keyword_events e where e.phone_e164 = p_phone and e.kind = 'stop'
      union
      select e.seq from public.sms_phone_hash_set(p_phone_hashes) h
        join public.sms_keyword_events e on e.hash_key_id = h.h_key_id and e.phone_hash = h.h_hash
       where e.kind = 'stop'
    ) stops;
  if v_stop_count > 0 then
    -- Return only an opaque UUID to the service. No keyword, sender, other studio, sequence or count leaves this function.
    v_revision := pg_catalog.substr(pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
      'sms-renewal-v1:' || v_revision::text || ':' || v_stop_count::text || ':' || v_last_stop::text, 'UTF8'
    )), 'hex'), 1, 32)::uuid;
  end if;
  return jsonb_build_object('revision', v_revision);
exception when invalid_parameter_value then
  return null;
end;
$$;
revoke execute on function public.sms_renewal_context(uuid, uuid, text, text, jsonb, text[]) from public;
revoke execute on function public.sms_renewal_context(uuid, uuid, text, text, jsonb, text[]) from anon;
revoke execute on function public.sms_renewal_context(uuid, uuid, text, text, jsonb, text[]) from authenticated;
revoke execute on function public.sms_renewal_context(uuid, uuid, text, text, jsonb, text[]) from service_role;
grant execute on function public.sms_renewal_context(uuid, uuid, text, text, jsonb, text[]) to service_role;

create function public.renew_appointment_sms_consent(
  p_studio_id uuid, p_client_id uuid, p_phone text, p_email text, p_phone_hashes jsonb, p_key_ids text[],
  p_revision uuid, p_wording_text text, p_wording_version text, p_source text, p_session_id uuid
) returns integer language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_context jsonb;
  v_time timestamptz;
begin
  if p_revision is null or p_phone is null or p_phone is distinct from public.sms_normalized_phone(p_phone)
     or p_wording_version is null or p_wording_version not in ('appointment_sms_consent_v2', 'appointment_sms_consent_v4')
     or p_wording_text is null or length(p_wording_text) > 4000
     or btrim(p_wording_text, public.sms_trimmable_whitespace()) = ''
     or p_source is null or p_source not in ('practitioner_requested', 'client_portal')
     or (p_source = 'client_portal') <> (p_session_id is not null)
     or (p_source = 'practitioner_requested' and coalesce(p_email, '') = '') then
    return 0;
  end if;

  -- Same ordering key as record_sms_keyword and record_sms_provider_stop. Serialize contact edits and competing redemptions.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('sms_keyword:' || p_phone, 0));
  perform 1 from public.clients c where c.id = p_client_id and c.studio_id = p_studio_id for update;
  if not found then return 0; end if;
  if p_source = 'client_portal' then
    perform 1 from public.client_portal_sessions ps
      join public.studios s on s.id = ps.studio_id
     where ps.id = p_session_id and ps.studio_id = p_studio_id and ps.client_id = p_client_id
       and ps.scope = 'full' and ps.revoked_at is null and ps.expires_at > clock_timestamp()
       and coalesce(to_jsonb(s)->>'client_portal_enabled', 'true') = 'true'
       and coalesce(to_jsonb(s)->>'studio_managed_appointments', 'false') = 'false'
     for share of ps, s;
    if not found then return 0; end if;
  end if;
  v_context := public.sms_renewal_context(p_studio_id, p_client_id, p_phone, p_email, p_phone_hashes, p_key_ids);
  if v_context->>'revision' is distinct from p_revision::text then return 0; end if;

  v_time := clock_timestamp();
  insert into public.sms_consent_events (studio_id, client_id, phone_e164, purpose, source, wording_text, wording_version, created_at)
  values (p_studio_id, p_client_id, p_phone, 'appointment_confirmations', p_source, p_wording_text, p_wording_version, v_time),
         (p_studio_id, p_client_id, p_phone, 'appointment_reminders', p_source, p_wording_text, p_wording_version, v_time);
  if public.sms_renewal_agreement(p_studio_id, p_client_id, p_phone) <> 'renewed' then
    raise exception 'missing appointment consent bindings' using errcode = 'check_violation';
  end if;
  insert into public.sms_renewal_revisions (client_id, renewed_after_stop)
    select c.id, c.sms_opted_out_at is not null and c.sms_opt_out_source = 'twilio_stop'
      from public.clients c where c.id = p_client_id and c.studio_id = p_studio_id
    on conflict (client_id) do update
      set revision = excluded.revision, renewed_after_stop = excluded.renewed_after_stop;
  return 2;
end;
$$;
revoke execute on function public.renew_appointment_sms_consent(uuid, uuid, text, text, jsonb, text[], uuid, text, text, text, uuid) from public;
revoke execute on function public.renew_appointment_sms_consent(uuid, uuid, text, text, jsonb, text[], uuid, text, text, text, uuid) from anon;
revoke execute on function public.renew_appointment_sms_consent(uuid, uuid, text, text, jsonb, text[], uuid, text, text, text, uuid) from authenticated;
revoke execute on function public.renew_appointment_sms_consent(uuid, uuid, text, text, jsonb, text[], uuid, text, text, text, uuid) from service_role;
grant execute on function public.renew_appointment_sms_consent(uuid, uuid, text, text, jsonb, text[], uuid, text, text, text, uuid)
  to service_role;

-- This reports agreement, never permission to send. Cross-studio STOP evidence stays inside the delivery and renewal gates.
create function public.owner_sms_renewals(p_studio_id uuid, p_after uuid, p_limit integer)
returns table(client_id uuid, status text, has_email boolean)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  if auth.uid() is null or public.is_studio_owner(p_studio_id) is not true then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select c.id,
           case when c.sms_phone is null then 'unavailable'
                when c.sms_opted_out_at is null and c.sms_opt_out_source is null
                  then public.sms_renewal_agreement(c.studio_id, c.id, c.sms_phone)
                -- Owners cannot read phone-wide facts. Show only a personal decision made after THIS row was stamped.
                when c.sms_opted_out_at is not null and c.sms_opt_out_source = 'twilio_stop'
                  and r.renewed_after_stop and public.sms_renewal_agreement(c.studio_id, c.id, c.sms_phone) = 'renewed'
                  then 'renewed'
                else 'unavailable' end,
           btrim(coalesce(c.email, ''), public.sms_trimmable_whitespace()) <> ''
      from public.clients c left join public.sms_renewal_revisions r on r.client_id = c.id
     where c.studio_id = p_studio_id and c.archived_at is null and c.sms_consent_at is not null
       and (p_after is null or c.id > p_after)
     order by c.id limit greatest(0, least(coalesce(p_limit, 0), 51));
end;
$$;
revoke execute on function public.owner_sms_renewals(uuid, uuid, integer) from public;
revoke execute on function public.owner_sms_renewals(uuid, uuid, integer) from anon;
revoke execute on function public.owner_sms_renewals(uuid, uuid, integer) from authenticated;
revoke execute on function public.owner_sms_renewals(uuid, uuid, integer) from service_role;
grant execute on function public.owner_sms_renewals(uuid, uuid, integer) to authenticated;

commit;
