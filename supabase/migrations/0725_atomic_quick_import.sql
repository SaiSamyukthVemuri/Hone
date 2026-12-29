-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';

alter table public.import_batches add column quick_import_receipt jsonb;

-- Security: authenticated callers retain their normal RLS restrictions.
-- Only the server action receives the paste. The receipt contains a digest,
-- counts and group positions. No clinical or contact text is copied into it.
create function public.commit_quick_import_once(
  p_studio uuid, p_practitioner uuid, p_batch uuid, p_digest text,
  p_source text, p_rows integer, p_warnings integer, p_clients jsonb, p_memories jsonb
) returns jsonb language plpgsql volatile security invoker
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  actor uuid := auth.uid();
  saved public.import_batches%rowtype;
  receipt jsonb;
  written integer;
begin
  if actor is null or not public.is_studio_owner(p_studio) or not exists (
    select 1 from public.practitioners where id = p_practitioner and user_id = actor
      and studio_id = p_studio and active and role = 'owner'
  ) then raise exception 'Import unavailable' using errcode = '42501'; end if;
  if p_batch is null or p_digest is null or p_digest !~ '^[0-9a-f]{64}$'
     or jsonb_typeof(p_clients) is distinct from 'array'
     or jsonb_typeof(p_memories) is distinct from 'array' then
    raise exception 'Invalid import' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('quick_import:' || p_batch::text,0));
  select * into saved from public.import_batches
    where id = p_batch and studio_id = p_studio and created_by = actor;
  if found then
    if saved.voided_at is not null or saved.completed_at is null
       or saved.source_type is distinct from p_source
       or saved.quick_import_receipt->>'digest' is distinct from p_digest then
      raise exception 'Import request already used' using errcode = 'HN409';
    end if;
    return saved.quick_import_receipt - 'digest';
  end if;
  if jsonb_array_length(p_clients) = 0 then return jsonb_build_object('empty',true); end if;
  if exists (
    select 1 from jsonb_to_recordset(p_memories) m(client_id uuid)
    left join jsonb_to_recordset(p_clients) c(id uuid) on c.id = m.client_id
    where c.id is null
  ) then raise exception 'Unmatched import history' using errcode = '22023'; end if;

  select jsonb_build_object('digest', p_digest, 'warnings', p_warnings,
    'memories', jsonb_array_length(p_memories), 'positions', jsonb_agg((c->>'position')::int order by n))
    into receipt from jsonb_array_elements(p_clients) with ordinality as x(c,n);
  insert into public.import_batches (id, studio_id, source_type, source_label, row_count, created_by, quick_import_receipt)
    values (p_batch,p_studio,p_source,'CSV/TSV import',p_rows,actor,receipt);

  insert into public.clients (id, studio_id, created_by, name, email, phone, date_of_birth,
    address, emergency_contact_name, emergency_contact_phone, allergies, pronouns, notes)
  select c.id,p_studio,p_practitioner,c.name,c.email,c.phone,c.date_of_birth,
    c.address,c.emergency_contact_name,c.emergency_contact_phone,c.allergies,c.pronouns,c.notes
    from jsonb_populate_recordset(null::public.clients,p_clients) c;
  get diagnostics written = row_count;
  if written <> jsonb_array_length(p_clients) then raise exception 'Incomplete client import'; end if;

  insert into public.imported_treatment_memories (studio_id, client_id, import_batch_id, imported_by,
    source_type, source_system, source_row_number, occurred_on, occurred_on_text, treatment_area_text,
    modality, method_or_machine, probe_type, probe_size, probe_lot, tolerance_text, reaction_text,
    caution_note, next_visit_note, aftercare_marked, imported_note)
  select p_studio,m.client_id,p_batch,actor,m.source_type,m.source_system,m.source_row_number,
    m.occurred_on,m.occurred_on_text,m.treatment_area_text,m.modality,m.method_or_machine,m.probe_type,
    m.probe_size,m.probe_lot,m.tolerance_text,m.reaction_text,m.caution_note,m.next_visit_note,
    m.aftercare_marked,m.imported_note
    from jsonb_populate_recordset(null::public.imported_treatment_memories,p_memories) m;
  get diagnostics written = row_count;
  if written <> jsonb_array_length(p_memories) then raise exception 'Incomplete history import'; end if;

  update public.import_batches set completed_at = clock_timestamp()
    where id = p_batch and studio_id = p_studio and created_by = actor and voided_at is null;
  if not found then raise exception 'Incomplete batch'; end if;
  return receipt - 'digest';
end;
$$;
revoke all on function public.commit_quick_import_once(uuid,uuid,uuid,text,text,integer,integer,jsonb,jsonb)
  from public, anon, service_role;
grant execute on function public.commit_quick_import_once(uuid,uuid,uuid,text,text,integer,integer,jsonb,jsonb)
  to authenticated;
commit;
