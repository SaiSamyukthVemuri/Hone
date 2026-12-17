-- 0511: aftercare per service and per visit.
-- ORDER: apply this BEFORE the application change ships
-- Additive. No backfill. Every new column is NULL, and with every one NULL each
-- send path keeps today's aftercare exactly: the studio text and the studio's
-- delivery mode. Warning signs, products and the review link stay studio-wide.
-- Services are owner-updatable under the existing RLS policy; the per-visit
-- fields are written only through a service-role command, because browser roles
-- have no UPDATE on appointments.
begin;
set local lock_timeout = '5s';

alter table public.services
  add column postcare_aftercare_text text,
  add column postcare_auto_send boolean;

alter table public.services
  add constraint services_postcare_aftercare_text_shape
  check (
    postcare_aftercare_text is null
    or (btrim(postcare_aftercare_text) <> '' and char_length(postcare_aftercare_text) <= 5000)
  );

comment on column public.services.postcare_aftercare_text is
  'Aftercare text for this service. NULL uses the studio aftercare text.';
comment on column public.services.postcare_auto_send is
  'Whether aftercare sends when a visit for this service is completed. NULL follows studios.postcare_delivery_mode.';

alter table public.appointments
  add column postcare_override_text text,
  add column postcare_skipped_at timestamptz;

alter table public.appointments
  add constraint appointments_postcare_override_text_shape
  check (
    postcare_override_text is null
    or (btrim(postcare_override_text) <> '' and char_length(postcare_override_text) <= 5000)
  );

alter table public.appointments
  add constraint appointments_postcare_override_or_skip
  check (postcare_override_text is null or postcare_skipped_at is null);

comment on column public.appointments.postcare_override_text is
  'Aftercare text written for this one visit. NULL uses the service, then the studio text.';
comment on column public.appointments.postcare_skipped_at is
  'When staff chose not to send aftercare automatically for this visit. A manual send is still possible.';

-- Constraint: refuses once aftercare was sent or while a send is in flight, so the
-- text a client receives is always the text that was saved before the send began.
create function public.set_postcare_visit_override(
  p_appointment_id        uuid,
  p_studio_id             uuid,
  p_actor_practitioner_id uuid,
  p_text                  text,
  p_skip                  boolean
) returns text
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_appt public.appointments%rowtype;
  v_text text := nullif(btrim(coalesce(p_text, '')), '');
begin
  if not exists (
    select 1 from public.practitioners p
     where p.id = p_actor_practitioner_id
       and p.studio_id = p_studio_id
       and p.active = true
  ) then
    return 'not_authorized';
  end if;

  if coalesce(p_skip, false) and v_text is not null then
    return 'invalid';
  end if;
  if v_text is not null and char_length(v_text) > 5000 then
    return 'too_long';
  end if;

  select * into v_appt
    from public.appointments a
   where a.id = p_appointment_id
     and a.studio_id = p_studio_id
   for update;
  if not found then
    return 'not_found';
  end if;

  if v_appt.postcare_email_sent_at is not null then
    return 'already_sent';
  end if;
  if v_appt.postcare_email_claimed_at is not null
     and v_appt.postcare_email_claimed_at > now() - interval '5 minutes' then
    return 'in_flight';
  end if;

  update public.appointments a
     set postcare_override_text = v_text,
         postcare_skipped_at = case
           when coalesce(p_skip, false) then coalesce(a.postcare_skipped_at, now())
           else null
         end
   where a.id = p_appointment_id
     and a.studio_id = p_studio_id;
  return 'saved';
end;
$$;

-- Constraint: a send that finds the visit skipped after claiming gives the claim back here, because settle_postcare_send would record a provider failure that never happened.
create function public.release_postcare_claim(
  p_appointment_id uuid,
  p_studio_id      uuid,
  p_claimed_at     timestamptz
) returns text
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_appt public.appointments%rowtype;
begin
  select * into v_appt
    from public.appointments a
   where a.id = p_appointment_id
     and a.studio_id = p_studio_id
   for update;
  if not found then
    return 'not_found';
  end if;
  if p_claimed_at is null or v_appt.postcare_email_claimed_at is distinct from p_claimed_at then
    return 'stale_claim';
  end if;

  update public.appointments a
     set postcare_email_claimed_at    = null,
         postcare_email_send_attempts = greatest(coalesce(a.postcare_email_send_attempts, 0) - 1, 0)
   where a.id = p_appointment_id
     and a.studio_id = p_studio_id;
  return 'released';
end;
$$;

revoke execute on function public.set_postcare_visit_override(uuid, uuid, uuid, text, boolean)
  from public, anon, authenticated;
grant execute on function public.set_postcare_visit_override(uuid, uuid, uuid, text, boolean)
  to service_role;
revoke execute on function public.release_postcare_claim(uuid, uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.release_postcare_claim(uuid, uuid, timestamptz)
  to service_role;

commit;
