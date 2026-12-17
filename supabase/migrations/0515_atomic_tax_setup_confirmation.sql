-- ORDER: apply this BEFORE the application change ships
-- HON-90. The guided tax setup confirms in one command. Under the studio's tax settings lock it checks that the
-- settings version is the one the owner reviewed and that collection is still off, writes every service choice, and
-- turns collection on through confirm_studio_tax_collection. Any refusal rolls back every choice it wrote, so a stale
-- or refused confirmation cannot change the service taxes that live sales read. No table or row changes here.
begin;
set local lock_timeout = '5s';

create function public.confirm_studio_tax_setup(
  p_studio_id uuid, p_expected_version integer, p_choices jsonb, p_registration_number text, p_accept_responsibility boolean
) returns table(result text, version integer, service_id uuid)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  current_settings public.studio_tax_settings%rowtype;
  item jsonb;
  v_service uuid;
  v_choice text;
  v_tax uuid;
  saved text;
  confirmed record;
  reason text;
  failed_service uuid;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if actor is null or auth.uid() is null or public.is_studio_owner(p_studio_id) is not true then
    return query select 'not_owner'::text, null::integer, null::uuid; return;
  end if;
  if p_accept_responsibility is not true then
    return query select 'not_confirmed'::text, null::integer, null::uuid; return;
  end if;
  if p_choices is null or jsonb_typeof(p_choices) <> 'array' or jsonb_array_length(p_choices) > 1000 then
    return query select 'invalid_input'::text, null::integer, null::uuid; return;
  end if;
  for item in select value from jsonb_array_elements(p_choices) loop
    if jsonb_typeof(item) <> 'object'
       or coalesce(item->>'service_id', '') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
       or not coalesce((item->>'choice' = 'exempt' and jsonb_typeof(item->'studio_tax_id') is distinct from 'string')
         or (item->>'choice' = 'named_tax'
           and coalesce(item->>'studio_tax_id', '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'), false) then
      return query select 'invalid_input'::text, null::integer, null::uuid; return;
    end if;
  end loop;
  if (select count(distinct e->>'service_id') from jsonb_array_elements(p_choices) e) <> jsonb_array_length(p_choices) then
    return query select 'invalid_input'::text, null::integer, null::uuid; return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('studio_tax_settings:' || p_studio_id::text, 0));
  select * into current_settings from public.studio_tax_current(p_studio_id);
  if coalesce(current_settings.version, 0) is distinct from p_expected_version or current_settings.collection = 'on' then
    return query select 'stale'::text, current_settings.version, null::uuid; return;
  end if;

  begin
    for item in select value from jsonb_array_elements(p_choices) loop
      v_service := (item->>'service_id')::uuid;
      v_choice := item->>'choice';
      v_tax := case when v_choice = 'named_tax' then (item->>'studio_tax_id')::uuid end;
      select c.result into saved from public.set_studio_tax_service_choice(
        p_studio_id, v_service, v_choice, v_tax, case when v_choice = 'named_tax' then 'exclusive' end) c;
      if saved is distinct from 'saved' then
        reason := coalesce(saved, 'invalid_input');
        failed_service := v_service;
        raise exception 'Tax setup refused' using errcode = 'PTAX2';
      end if;
    end loop;
    select * into strict confirmed
      from public.confirm_studio_tax_collection(p_studio_id, p_expected_version, p_registration_number, true);
    if confirmed.result is distinct from 'on' then
      reason := confirmed.result;
      raise exception 'Tax setup refused' using errcode = 'PTAX2';
    end if;
    return query select confirmed.result, confirmed.version, null::uuid;
  exception when sqlstate 'PTAX2' then
    return query select reason, current_settings.version, failed_service;
  end;
end;
$$;

revoke all on function public.confirm_studio_tax_setup(uuid, integer, jsonb, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.confirm_studio_tax_setup(uuid, integer, jsonb, text, boolean) to authenticated;

commit;
