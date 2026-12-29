-- ORDER: apply this BEFORE the application change ships
-- Existing RPC signatures and grants
-- remain unchanged. Only the server-generated _submission_id in the JSON
-- argument opts in. Strip it before calling the original clinical writers.
-- Older direct RPC callers still work. The new server rejects unkeyed forms.
begin;
set local lock_timeout = '5s';

create table if not exists public.clinical_pass_receipts (
  studio_id uuid not null references public.studios(id) on delete cascade,
  actor_user_id uuid not null,
  operation text not null check (operation in ('laser', 'electrolysis')),
  submission_id uuid not null,
  payload_digest bytea not null check (octet_length(payload_digest) = 32),
  block_id uuid,
  entry_id uuid not null,
  primary key (studio_id, actor_user_id, operation, submission_id)
);

alter table public.clinical_pass_receipts enable row level security;
revoke all on public.clinical_pass_receipts from public, anon, authenticated, service_role;
comment on table public.clinical_pass_receipts is
  'Clinical pass retry results. No notes or raw request bodies. Retained after soft deletion so retries never resurrect a removed pass.';

create or replace function public.create_laser_entry(
  p_session_id        uuid,
  p_client_id         uuid,
  p_zone              text,
  p_session_number    integer,
  p_equipment_params  jsonb,
  p_observation_notes text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key uuid;
  v_digest bytea;
  v_saved public.clinical_pass_receipts%rowtype;
  v_studio_id uuid;
  v_client_id uuid;
  v_entry_id  uuid;
begin
  if auth.uid() is null then
    raise exception 'An authenticated practitioner is required.'
      using errcode = 'check_violation';
  end if;

  select s.studio_id, s.client_id
    into v_studio_id, v_client_id
    from public.sessions s
   where s.id = p_session_id
     and exists (
       select 1
         from public.practitioners p
        where p.studio_id = s.studio_id
          and p.user_id = auth.uid()
          and p.active = true
     );

  if v_studio_id is null then
    raise exception 'Session not found or not writable by this practitioner.'
      using errcode = 'check_violation';
  end if;

  if p_client_id is null or p_client_id is distinct from v_client_id then
    raise exception 'Session does not belong to that client.'
      using errcode = 'check_violation';
  end if;

  -- Check access before consulting a receipt. Identical concurrent requests
  -- serialize only for this actor, operation and key, across workers.
  if p_equipment_params ? '_submission_id' then
    v_key := (p_equipment_params ->> '_submission_id')::uuid;
    if v_key is null then raise exception 'Missing submission id' using errcode = '23514'; end if;
    p_equipment_params := p_equipment_params - '_submission_id';
    p_equipment_params := nullif(p_equipment_params, '{}'::jsonb);
    v_digest := sha256(convert_to(jsonb_build_array(
      p_session_id, p_client_id, p_zone,
      p_session_number, p_equipment_params, p_observation_notes
    )::text, 'UTF8'));
    perform pg_advisory_xact_lock(hashtextextended(
      v_studio_id::text || ':' || auth.uid()::text || ':laser:' || v_key::text, 0
    ));
    select r.* into v_saved from public.clinical_pass_receipts r
      where r.studio_id = v_studio_id and r.actor_user_id = auth.uid()
        and r.operation = 'laser' and r.submission_id = v_key;
    if found then
      if v_saved.payload_digest is distinct from v_digest then
        raise exception 'Submission already used with different details' using errcode = 'HN409';
      end if;
      return v_saved.entry_id;
    end if;
  end if;

  insert into public.laser_entries (
    session_id, zone, session_number, equipment_params, observation_notes
  )
  values (
    p_session_id, p_zone, p_session_number, p_equipment_params,
    p_observation_notes
  )
  returning id into v_entry_id;

  if v_key is not null then
    insert into public.clinical_pass_receipts (
      studio_id, actor_user_id, operation, submission_id, payload_digest, block_id, entry_id
    ) values (
      v_studio_id, auth.uid(), 'laser', v_key, v_digest, null, v_entry_id
    );
  end if;

  return v_entry_id;
end;
$$;

create or replace function public.add_electrolysis_pass(
  p_session_id                     uuid,
  p_client_id                      uuid,
  p_block_id                       uuid,
  p_block_defaults                 jsonb,
  p_area                           text,
  p_areas_list                     text[],
  p_probe_size                     text,
  p_probe_lot_id                   uuid,
  p_mode                           text,
  p_intensity                      numeric,
  p_duration_seconds               numeric,
  p_pulse_count                    integer,
  p_pulse_delay_seconds            numeric,
  p_comments                       text,
  p_observation_chips              jsonb,
  p_apilus_modality                text,
  p_energy_level                   integer,
  p_minutes_performed              integer,
  p_probe_type                     text,
  p_machine_frequency              text,
  p_hairs_treated                  integer,
  p_galvanic_ma                    numeric,
  p_galvanic_duration_seconds      integer,
  p_thermolysis_intensity_percent  integer,
  p_thermolysis_duration_seconds   numeric,
  p_units_of_lye                   numeric
)
returns table (block_id uuid, entry_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key uuid;
  v_digest bytea;
  v_saved public.clinical_pass_receipts%rowtype;
  v_studio_id uuid;
  v_block_id  uuid;
  v_entry_id  uuid;
begin
  v_studio_id := public.assert_session_writable(p_session_id, p_client_id);

  -- Check access before consulting a receipt. Identical concurrent requests
  -- serialize only for this actor, operation and key, across workers.
  if p_block_defaults ? '_submission_id' then
    v_key := (p_block_defaults ->> '_submission_id')::uuid;
    if v_key is null then raise exception 'Missing submission id' using errcode = '23514'; end if;
    p_block_defaults := p_block_defaults - '_submission_id';
    v_digest := sha256(convert_to(jsonb_build_array(
      p_session_id, p_client_id, p_block_id,
      p_block_defaults, p_area, p_areas_list,
      p_probe_size, p_probe_lot_id, p_mode,
      p_intensity, p_duration_seconds, p_pulse_count,
      p_pulse_delay_seconds, p_comments, p_observation_chips,
      p_apilus_modality, p_energy_level, p_minutes_performed,
      p_probe_type, p_machine_frequency, p_hairs_treated,
      p_galvanic_ma, p_galvanic_duration_seconds, p_thermolysis_intensity_percent,
      p_thermolysis_duration_seconds, p_units_of_lye
    )::text, 'UTF8'));
    perform pg_advisory_xact_lock(hashtextextended(
      v_studio_id::text || ':' || auth.uid()::text || ':electrolysis:' || v_key::text, 0
    ));
    select r.* into v_saved from public.clinical_pass_receipts r
      where r.studio_id = v_studio_id and r.actor_user_id = auth.uid()
        and r.operation = 'electrolysis' and r.submission_id = v_key;
    if found then
      if v_saved.payload_digest is distinct from v_digest then
        raise exception 'Submission already used with different details' using errcode = 'HN409';
      end if;
      return query select v_saved.block_id, v_saved.entry_id;
      return;
    end if;
  end if;

  if p_block_id is not null then
    perform public.assert_block_in_session(p_block_id, p_session_id, v_studio_id);
    v_block_id := p_block_id;
  else
    select b.id into v_block_id
      from public.session_blocks b
     where b.session_id = p_session_id
       and b.studio_id = v_studio_id
       and b.deleted_at is null
     order by b.sort_order asc
     limit 1
       for update;

    if v_block_id is null then
      v_block_id := public.create_session_block_with_areas(
        v_studio_id, p_session_id,
        coalesce(p_block_defaults, '{}'::jsonb), '[]'::jsonb
      );

      -- 0129's INSERT column list does not include block_notes, probe_type,
      -- probe_size, started_at or ended_at, so a default block created here
      -- would silently drop them — the same field-drop class this migration
      -- exists to close. Route exactly those five (enumerated literally, never
      -- built dynamically) to the strict allow-list writer. block_name is
      -- deliberately absent: 0129 already owns it.
      perform public.apply_block_extra_fields(
        v_block_id,
        (
          select coalesce(jsonb_object_agg(k.key, coalesce(p_block_defaults -> k.key, 'null'::jsonb)), '{}'::jsonb)
            from unnest(array['block_notes','probe_type','probe_size','started_at','ended_at']) as k(key)
           where p_block_defaults ? k.key
        )
      );
    end if;
  end if;

  v_entry_id := public.write_electrolysis_entry(
    null, p_session_id, v_block_id, p_area, p_areas_list, p_probe_size,
    p_probe_lot_id, p_mode, p_intensity,
    p_duration_seconds, p_pulse_count, p_pulse_delay_seconds, p_comments,
    p_observation_chips, p_apilus_modality, p_energy_level, p_minutes_performed,
    p_probe_type, p_machine_frequency, p_hairs_treated, p_galvanic_ma,
    p_galvanic_duration_seconds, p_thermolysis_intensity_percent,
    p_thermolysis_duration_seconds, p_units_of_lye
  );

  if v_key is not null then
    insert into public.clinical_pass_receipts (
      studio_id, actor_user_id, operation, submission_id, payload_digest, block_id, entry_id
    ) values (
      v_studio_id, auth.uid(), 'electrolysis', v_key, v_digest, v_block_id, v_entry_id
    );
  end if;

  return query select v_block_id, v_entry_id;
end;
$$;

-- Keep 0399's seven-argument command available to already-deployed callers.
-- New callers supply ALL eight arguments, even when generation is NULL.
-- An autosave generation is a draft lifecycle, not the identity of a save.
-- This invoker overload never consults the private pass-receipt table. The
-- append-only note itself is the durable result. All access remains under RLS.
create or replace function public.add_client_clinical_note(
  p_client_id uuid,
  p_kind text,
  p_body text,
  p_areas text[],
  p_occurred_at timestamptz,
  p_supersedes_note_id uuid,
  p_generation uuid,
  p_submission_id uuid
)
returns uuid
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  v_studio uuid;
  v_practitioner uuid;
  v_id uuid;
  v_bytes bytea;
  v_saved public.client_clinical_notes%rowtype;
begin
  select c.studio_id into v_studio from public.clients c where c.id = p_client_id;
  if v_studio is null then
    raise exception 'not available' using errcode = '42501';
  end if;
  select p.id into v_practitioner from public.practitioners p
  where p.studio_id = v_studio and p.user_id = (select auth.uid()) and p.active;
  if v_practitioner is null then
    raise exception 'not available' using errcode = '42501';
  end if;
  if p_submission_id is null then
    raise exception 'Missing submission id' using errcode = '23514';
  end if;

  -- Give direct callers the same isolation as the app. A UUIDv8 from the
  -- authenticated scope and save key avoids a second index on clinical notes.
  v_bytes := substr(sha256(convert_to(jsonb_build_array(
    v_studio, v_practitioner, case when p_supersedes_note_id is null then 'add' else 'revise' end,
    p_submission_id
  )::text, 'UTF8')), 1, 16);
  v_bytes := set_byte(v_bytes, 6, (get_byte(v_bytes, 6) & 15) | 128);
  v_bytes := set_byte(v_bytes, 8, (get_byte(v_bytes, 8) & 63) | 128);
  v_id := encode(v_bytes, 'hex')::uuid;

  perform pg_advisory_xact_lock(hashtextextended('clinical-note:' || v_id::text, 0));
  select n.* into v_saved from public.client_clinical_notes n
   where n.id = v_id and n.studio_id = v_studio and n.practitioner_id = v_practitioner;
  if found then
    if v_saved.client_id is distinct from p_client_id
       or v_saved.kind is distinct from p_kind
       or v_saved.body is distinct from p_body
       or v_saved.areas is distinct from coalesce(p_areas, '{}'::text[])
       or v_saved.occurred_at is distinct from coalesce(p_occurred_at, v_saved.created_at)
       or v_saved.supersedes_note_id is distinct from p_supersedes_note_id then
      raise exception 'Submission already used with different details' using errcode = 'HN409';
    end if;
    -- A replay cannot clear a newer draft. Only the original insert runs
    -- the draft trigger with its generation (including the no-draft NULL).
    return v_id;
  end if;

  perform set_config('hone.draft_generation', coalesce(p_generation::text, ''), true);
  insert into public.client_clinical_notes (
    id, client_id, studio_id, practitioner_id, kind, body, areas, occurred_at, supersedes_note_id
  ) values (
    v_id, p_client_id, v_studio, v_practitioner, p_kind, p_body, coalesce(p_areas, '{}'::text[]),
    coalesce(p_occurred_at, now()), p_supersedes_note_id
  ) returning id into v_id;
  perform set_config('hone.draft_generation', '', true);
  return v_id;
end;
$$;

revoke all privileges on function public.add_client_clinical_note(uuid, text, text, text[], timestamptz, uuid, uuid, uuid)
  from public, anon, service_role, authenticated;
grant execute on function public.add_client_clinical_note(uuid, text, text, text[], timestamptz, uuid, uuid, uuid)
  to authenticated;

commit;
