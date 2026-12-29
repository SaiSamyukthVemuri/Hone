-- Restore the pre-0712 commands only after rolling back the application.
-- Preserve receipts for safe reapplication. Do not retry pending saves during rollback.
begin;
set local lock_timeout = '5s';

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

  insert into public.laser_entries (
    session_id, zone, session_number, equipment_params, observation_notes
  )
  values (
    p_session_id, p_zone, p_session_number, p_equipment_params,
    p_observation_notes
  )
  returning id into v_entry_id;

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
  v_studio_id uuid;
  v_block_id  uuid;
  v_entry_id  uuid;
begin
  v_studio_id := public.assert_session_writable(p_session_id, p_client_id);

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

  return query select v_block_id, v_entry_id;
end;
$$;

drop function if exists public.add_client_clinical_note(uuid, text, text, text[], timestamptz, uuid, uuid, uuid);

commit;
