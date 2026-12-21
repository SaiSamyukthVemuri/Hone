-- ORDER: apply this BEFORE the application change ships
-- PREPARE ONLY. Independent of photo storage and activation. JSON arguments
-- keep contact details out of request URLs. Existing identity triggers apply.
-- Outcomes: saved, invalid (input fails a shape rule, nothing written),
-- stale (record changed since read) and refused (no live session for this
-- studio and client). Invalid input is answered, never raised, including the
-- clients_preferred_name_shape rule from 0258.
-- Each saved change appends one client_profile_changes row naming the fields,
-- never their values, so staff notices cannot leak contact details.
begin;
set local lock_timeout = '5s';

create table public.client_profile_changes (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null,
  client_id uuid not null,
  fields text[] not null check (
    cardinality(fields) between 1 and 5
    and fields <@ array['preferred_name','pronouns','address','emergency_contact_name','emergency_contact_phone']::text[]
  ),
  changed_by text not null check (changed_by = 'client_portal'),
  portal_session_id uuid not null,
  changed_at timestamptz not null default now(),
  constraint client_profile_changes_client_fk
    foreign key (client_id, studio_id) references public.clients (id, studio_id) on delete cascade
);
create index client_profile_changes_client_idx on public.client_profile_changes (client_id, changed_at desc);
alter table public.client_profile_changes enable row level security;
revoke all on public.client_profile_changes from public, anon, authenticated, service_role;
grant select on public.client_profile_changes to authenticated, service_role;
create policy "client_profile_changes: members select"
  on public.client_profile_changes for select to authenticated
  using (public.is_studio_member(studio_id));

create function public.portal_edit_profile(
  p_session uuid, p_studio uuid, p_client uuid, p_expected jsonb, p_values jsonb
) returns text language plpgsql security definer set search_path = '' as $$
declare
  v_key text;
  v_preferred text;
  v_changed text[];
begin
  if jsonb_typeof(p_values) is distinct from 'object' then return 'invalid'; end if;
  foreach v_key in array array['preferred_name','pronouns','address','emergency_contact_name','emergency_contact_phone'] loop
    if not (p_values ? v_key) or jsonb_typeof(p_values -> v_key) not in ('string','null')
       or length(p_values ->> v_key) > (case v_key when 'address' then 1000 when 'pronouns' then 100
           when 'emergency_contact_phone' then 50 else 200 end) then
      return 'invalid';
    end if;
  end loop;
  v_preferred := p_values ->> 'preferred_name';
  if v_preferred is not null and (length(v_preferred) < 1 or v_preferred <> btrim(v_preferred)) then
    return 'invalid';
  end if;
  perform 1 from public.clients c where c.id = p_client and c.studio_id = p_studio
    and c.archived_at is null for update;
  if not found then return 'refused'; end if;
  perform 1 from public.client_portal_sessions s where s.id = p_session
    and s.client_id = p_client and s.studio_id = p_studio and s.revoked_at is null
    and s.expires_at > clock_timestamp() for share;
  if not found then return 'refused'; end if;
  update public.clients c set
    preferred_name = v_preferred,
    pronouns = p_values ->> 'pronouns',
    address = p_values ->> 'address',
    emergency_contact_name = p_values ->> 'emergency_contact_name',
    emergency_contact_phone = p_values ->> 'emergency_contact_phone'
  where c.id = p_client and c.studio_id = p_studio and c.archived_at is null
    and jsonb_build_object('preferred_name',c.preferred_name,'pronouns',c.pronouns,
      'address',c.address,'emergency_contact_name',c.emergency_contact_name,
      'emergency_contact_phone',c.emergency_contact_phone) = p_expected;
  if not found then return 'stale'; end if;
  select coalesce(array_agg(k order by k), '{}') into v_changed
    from unnest(array['preferred_name','pronouns','address','emergency_contact_name','emergency_contact_phone']) k
   where (p_expected ->> k) is distinct from (p_values ->> k);
  if cardinality(v_changed) > 0 then
    insert into public.client_profile_changes (studio_id, client_id, fields, changed_by, portal_session_id)
    values (p_studio, p_client, v_changed, 'client_portal', p_session);
  end if;
  return 'saved';
end;
$$;
revoke all on function public.portal_edit_profile(uuid,uuid,uuid,jsonb,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.portal_edit_profile(uuid,uuid,uuid,jsonb,jsonb) to service_role;
commit;
