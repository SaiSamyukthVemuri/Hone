-- 0747 / PD-P16-01: clinical correction history beyond readings.
-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)
--
-- A correction to a charted visit keeps the old and new value, who made it and when, for the fields decided on
-- 17 Dec 2026:
--   electrolysis_entries: area, areas, comments, observation_chips
--   session_blocks:       side, primary_area, custom_area_detail, block_notes, reaction_notes, caution_note,
--                         numbing_notes
--   laser_entries:        zone, observation_notes
--   session_block_areas:  the whole ordered area set, as one event on the treatment area
-- Stored in the 0244 history with its lineage, actor, privileges and append-only rules. It was 0542 in an earlier
-- draft, never applied.
--
-- Columns use the 0244 trigger, so every update path records them. The area set is replaced by delete + insert inside
-- update_session_block_with_areas, which no row trigger can compare, so that command (0156 body) reads the set first
-- and records the difference last.
--
-- NOT A CORRECTION: a value written in the transaction that created its row; blank against blank (null, '' and [],
-- and for side also 'n/a'); and the first stored area set of an older area that only had primary_area and side, when
-- it names that same area and side.
--
-- No backfill. Rollback: supabase/rollbacks/0747_clinical_correction_history.down.sql restores the 0244 recorder and
-- the 0156 command and keeps every event.
begin;
set local lock_timeout = '5s';

create or replace function public.block_area_set(p_block_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select jsonb_agg(jsonb_build_object('area', a.area, 'laterality', a.laterality) order by a.display_order, a.area)
       from public.session_block_areas a
      where a.session_block_id = p_block_id),
    -- An area charted before 0128 has no set; the app shows primary_area and side instead (resolveBlockAreas).
    (select jsonb_build_array(jsonb_build_object('area', btrim(b.primary_area), 'laterality',
              case b.side when 'left' then 'left' when 'right' then 'right' when 'bilateral' then 'bilateral'
                          when 'center' then 'midline' else 'not_applicable' end))
       from public.session_blocks b
      where b.id = p_block_id and btrim(coalesce(b.primary_area, '')) <> ''),
    '[]'::jsonb);
$$;
revoke execute on function public.block_area_set(uuid) from public;
revoke execute on function public.block_area_set(uuid) from anon;
revoke execute on function public.block_area_set(uuid) from authenticated;
revoke execute on function public.block_area_set(uuid) from service_role;

-- One event per corrected area set, on the treatment area, with the whole
-- ordered set before and after. Same lineage and actor rules as 0244.
create or replace function public.record_block_area_set_change(p_block_id uuid, p_old jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_new jsonb := public.block_area_set(p_block_id);
  v_session uuid;
  v_studio uuid;
  v_client uuid;
  v_actor uuid;
  v_name text;
begin
  if v_new is not distinct from p_old then return; end if;
  -- A treatment area created in this same transaction has no earlier set to correct.
  if exists (select 1 from public.session_blocks b where b.id = p_block_id and b.created_at = pg_catalog.now()) then return; end if;
  select b.session_id, s.studio_id, s.client_id into v_session, v_studio, v_client
    from public.session_blocks b
    join public.sessions s on s.id = b.session_id and s.studio_id = b.studio_id
   where b.id = p_block_id;
  if v_studio is null then
    raise exception 'Reading history parent cannot be established.' using errcode='23514';
  end if;
  v_actor := public.session_actor_practitioner(v_studio);
  select coalesce(nullif(btrim(p.display_name),''),'Practitioner') into v_name
    from public.practitioners p where p.id=v_actor and p.studio_id=v_studio and p.user_id=auth.uid() and p.active;
  if v_name is null then raise exception 'An active practitioner is required.' using errcode='23514'; end if;
  insert into public.treatment_reading_change_events
    (studio_id,session_id,client_id,source_table,source_id,block_id,
     actor_practitioner_id,actor_user_id,actor_display_name,changed_fields,changes)
  values (v_studio,v_session,v_client,'session_blocks',p_block_id,p_block_id,
    v_actor,auth.uid(),v_name,array['block_areas'],
    jsonb_build_object('block_areas',jsonb_build_object(
      'old',jsonb_build_object('present',p_old is not null,'value',p_old),
      'new',jsonb_build_object('present',true,'value',v_new))));
end;
$$;
revoke execute on function public.record_block_area_set_change(uuid, jsonb) from public;
revoke execute on function public.record_block_area_set_change(uuid, jsonb) from anon;
revoke execute on function public.record_block_area_set_change(uuid, jsonb) from authenticated;
revoke execute on function public.record_block_area_set_change(uuid, jsonb) from service_role;

create or replace function public.capture_treatment_reading_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb := to_jsonb(old);
  v_new jsonb := to_jsonb(new);
  v_fields text[];
  v_numeric constant text[] := array['intensity','duration_seconds','pulse_count','pulse_delay_seconds','energy_level','minutes_performed','hairs_treated','galvanic_ma','galvanic_duration_seconds','galvanic_intensity_percent','thermolysis_intensity_percent','thermolysis_duration_seconds','units_of_lye','session_number'];
  v_lists constant text[] := array['areas','observation_chips'];
  -- The 0747 fields. Create commands fill a new row in a second statement, so a row of this transaction is not corrected.
  v_added constant text[] := array['side','primary_area','custom_area_detail','block_notes','reaction_notes','caution_note','numbing_notes','area','areas','comments','observation_chips','zone','observation_notes'];
  v_blank constant jsonb[] := array['null','""','[]']::jsonb[];
  v_fresh boolean := (to_jsonb(old) ? 'created_at') and (to_jsonb(old)->>'created_at')::timestamptz = pg_catalog.now();
  v_key text;
  v_path text[];
  v_before jsonb;
  v_after jsonb;
  v_value jsonb;
  v_changed text[] := '{}';
  v_changes jsonb := '{}';
  v_session uuid;
  v_studio uuid;
  v_client uuid;
  v_actor uuid;
  v_name text;
begin
  if tg_op <> 'UPDATE' or tg_table_schema <> 'public' then
    raise exception 'Unsupported reading history source.' using errcode='23514';
  end if;
  case tg_table_name
    when 'session_blocks' then v_fields := array['side','primary_area','custom_area_detail','block_notes','reaction_notes','caution_note','numbing_notes','mode','apilus_modality','energy_level','minutes_performed','machine_frequency','probe_type','probe_size','probe_key','probe_brand','probe_material','probe_piece_type','probe_shank','probe_size_value','probe_length','probe_label','probe_lot_number','probe_lot_confirmed','probe_inventory_item_id'];
    when 'electrolysis_entries' then v_fields := array['area','areas','comments','observation_chips','mode','intensity','duration_seconds','pulse_count','pulse_delay_seconds','apilus_modality','energy_level','minutes_performed','probe_type','probe_size','probe_lot_id','machine_frequency','hairs_treated','galvanic_ma','galvanic_duration_seconds','galvanic_intensity_percent','thermolysis_intensity_percent','thermolysis_duration_seconds','units_of_lye'];
    when 'laser_entries' then v_fields := array['zone','observation_notes','session_number','equipment_params.fluence','equipment_params.pulse_width','equipment_params.spot_size'];
    else raise exception 'Unsupported reading history source.' using errcode='23514';
  end case;
  -- Compare supported leaves only, including JSON absent versus explicit null.
  for v_key in select unnest(v_fields) order by 1 loop
    if v_fresh and v_key = any(v_added) then continue; end if;
    v_path := string_to_array(v_key,'.');
    v_before := v_old #> v_path;
    v_after := v_new #> v_path;
    if v_before is not distinct from v_after then continue; end if;
    if v_key = any(v_added)
       and (coalesce(v_before,'null'::jsonb) = any(v_blank) or (v_key = 'side' and v_before = '"n/a"'::jsonb))
       and (coalesce(v_after,'null'::jsonb) = any(v_blank) or (v_key = 'side' and v_after = '"n/a"'::jsonb)) then continue; end if;
    foreach v_value in array array[v_before,v_after] loop
      if v_value is null or v_value = 'null'::jsonb then continue; end if;
      -- PostgreSQL serializes numeric NaN/Infinity as JSON strings. These
      -- exact sentinels from actual typed numeric columns must remain
      -- auditable when correcting legacy data; this is no new reading bound
      -- or admission path. Arbitrary strings/objects still cannot pass.
      if (v_key = any(v_numeric) and jsonb_typeof(v_value) <> 'number'
          and not (jsonb_typeof(v_value) = 'string'
                   and v_value #>> '{}' in ('NaN','Infinity','-Infinity')))
         or (v_key = 'probe_lot_confirmed' and jsonb_typeof(v_value) <> 'boolean')
         or (v_key = any(v_lists) and jsonb_typeof(v_value) <> 'array')
         or (v_key <> all(v_numeric) and v_key <> 'probe_lot_confirmed' and v_key <> all(v_lists) and jsonb_typeof(v_value) <> 'string') then
        raise exception 'Unsupported routine reading value.' using errcode='23514';
      end if;
    end loop;
    v_changed := array_append(v_changed,v_key);
    v_changes := v_changes || jsonb_build_object(v_key,jsonb_build_object(
      'old',jsonb_build_object('present',v_before is not null,'value',v_before),
      'new',jsonb_build_object('present',v_after is not null,'value',v_after)));
  end loop;
  if cardinality(v_changed) = 0 then return new; end if;
  -- Actual immutable lineage, never caller metadata. Fail the whole update if
  -- the parent or active attributed actor cannot be established.
  if (v_old->>'id') is distinct from (v_new->>'id')
     or (v_old->>'session_id') is distinct from (v_new->>'session_id') then
    raise exception 'Reading history lineage cannot change.' using errcode='23514';
  end if;
  v_session := (v_new->>'session_id')::uuid;
  select s.studio_id,s.client_id into v_studio,v_client
    from public.sessions s where s.id=v_session;
  if v_studio is null or (tg_table_name='session_blocks' and
      ((v_new->>'studio_id')::uuid is distinct from v_studio or v_old->>'studio_id' is distinct from v_new->>'studio_id')) then
    raise exception 'Reading history parent cannot be established.' using errcode='23514';
  end if;
  v_actor := public.session_actor_practitioner(v_studio);
  select coalesce(nullif(btrim(p.display_name),''),'Practitioner') into v_name
    from public.practitioners p where p.id=v_actor and p.studio_id=v_studio and p.user_id=auth.uid() and p.active;
  if v_name is null then raise exception 'An active practitioner is required.' using errcode='23514'; end if;
  insert into public.treatment_reading_change_events
    (studio_id,session_id,client_id,source_table,source_id,block_id,
     actor_practitioner_id,actor_user_id,actor_display_name,changed_fields,changes)
  values (v_studio,v_session,v_client,tg_table_name,(v_new->>'id')::uuid,
    case when tg_table_name='session_blocks' then (v_new->>'id')::uuid else coalesce((v_new->>'block_id')::uuid,(v_old->>'block_id')::uuid) end,
    v_actor,auth.uid(),v_name,v_changed,v_changes);
  return new;
end;
$$;

create or replace function public.update_session_block_with_areas(
  p_studio_id           uuid,
  p_session_id          uuid,
  p_block_id            uuid,
  p_block               jsonb,
  p_areas               jsonb,
  p_expected_updated_at timestamptz default null
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  r        public.session_blocks%rowtype;
  v_current timestamptz;
  v_old_areas jsonb;
begin
  if not public.is_studio_member(p_studio_id) then
    raise exception 'not authorized for studio %', p_studio_id;
  end if;

  select updated_at into v_current
    from public.session_blocks
   where id = p_block_id
     and studio_id = p_studio_id
     and session_id = p_session_id
     and deleted_at is null
   for update;
  if not found then
    raise exception 'session block % not found in studio %/session %', p_block_id, p_studio_id, p_session_id;
  end if;
  if p_expected_updated_at is not null and v_current <> p_expected_updated_at then
    raise exception 'stale_block_version: this settings block was changed elsewhere';
  end if;

  v_old_areas := public.block_area_set(p_block_id);

  -- ONLY the allow-listed columns below are ever written. studio_id, session_id,
  -- sort_order, id, deleted_at, created_at, block_name/block_notes, and every
  -- other column are NOT read from p_block, so a caller cannot re-tenant or
  -- mutate unrelated fields.
  r := jsonb_populate_record(null::public.session_blocks, p_block);

  update public.session_blocks b set
    mode = r.mode, apilus_modality = r.apilus_modality, energy_level = r.energy_level,
    minutes_performed = r.minutes_performed, machine_frequency = r.machine_frequency,
    probe_lot_number = r.probe_lot_number,
    probe_lot_confirmed = coalesce(r.probe_lot_confirmed, false),
    probe_inventory_item_id = r.probe_inventory_item_id,
    primary_area = r.primary_area, side = r.side, custom_area_detail = r.custom_area_detail,
    probe_key = r.probe_key, probe_brand = r.probe_brand, probe_material = r.probe_material,
    probe_piece_type = r.probe_piece_type, probe_shank = r.probe_shank,
    probe_size_value = r.probe_size_value, probe_length = r.probe_length, probe_label = r.probe_label,
    tolerance_rating = r.tolerance_rating, reaction_type = r.reaction_type,
    reaction_notes = r.reaction_notes,
    caution_for_next_session = coalesce(r.caution_for_next_session, false),
    caution_note = r.caution_note, numbing_status = r.numbing_status,
    numbing_notes = r.numbing_notes
  where b.id = p_block_id;

  delete from public.session_block_areas where session_block_id = p_block_id;

  insert into public.session_block_areas (session_block_id, studio_id, area, laterality, display_order)
  select p_block_id, p_studio_id, (e->>'area'), (e->>'laterality'),
         coalesce((e->>'display_order')::int, (ord - 1)::int)
    from jsonb_array_elements(coalesce(p_areas, '[]'::jsonb)) with ordinality as t(e, ord);

  perform public.record_block_area_set_change(p_block_id, v_old_areas);
end;
$$;

comment on table public.treatment_reading_change_events is
  '0244 + 0747: attributable clinical correction diffs. Includes free clinical text (pass comments; treatment area, reaction, caution and numbing notes; laser observation notes) and area sets as old and new values. No backfill. Readable only by active practitioners and owners of the studio (no receptionist, anon or cross-studio read). PENDING export field review, NOT EXPORTED. No retention duration or erasure exception established; parent erasure requires separately authorized explicit history disposition.';
commit;
