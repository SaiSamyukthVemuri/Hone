-- 0464: a studio's own Twilio secondary customer profile (HON-219).
--
-- A registered business verifies its business details once, in Hone, as a
-- secondary customer profile under Hone's primary profile (Twilio's Compliance
-- Embed). Hone keeps the profile's id and the carrier's answer here, so the
-- toll-free verification can name the approved profile. Hone's own account
-- holds the profile; the studio never has a Twilio account.
--
-- Service role only: no browser role reads or writes this table, and the one
-- writer below never replaces a studio's profile with a different one.

-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';

create table public.studio_sms_customer_profiles (
  studio_id            uuid        primary key references public.studios (id) on delete cascade,
  customer_profile_sid text        not null,
  -- Twilio's customer id, which resumes or resubmits the profile's form.
  customer_id          text        not null,
  status               text        not null,
  recorded_at          timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  constraint studio_sms_customer_profiles_sid_ck
    check (customer_profile_sid ~ '^BU[0-9a-fA-F]{32}$'),
  constraint studio_sms_customer_profiles_sid_unique unique (customer_profile_sid),
  constraint studio_sms_customer_profiles_customer_id_ck
    check (customer_id ~ '^[A-Za-z0-9._-]{1,160}\.customer\.BU[0-9a-fA-F]{32}$'
           and right(customer_id, 34) = customer_profile_sid),
  constraint studio_sms_customer_profiles_status_ck
    check (status in ('draft', 'pending_review', 'in_review', 'approved', 'rejected'))
);

alter table public.studio_sms_customer_profiles enable row level security;

create or replace function public.record_studio_sms_customer_profile(
  p_studio_id   uuid,
  p_customer_id text,
  p_status      text,
  p_expected_updated_at timestamptz
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_sid    text;
  v_held   text;
  v_status text;
  v_updated_at timestamptz;
begin
  if p_studio_id is null
     or p_customer_id is null
     or p_customer_id !~ '^[A-Za-z0-9._-]{1,160}\.customer\.BU[0-9a-fA-F]{32}$'
     or p_status is null
     or p_status not in ('draft', 'pending_review', 'in_review', 'approved', 'rejected') then
    return 'invalid_input';
  end if;
  v_sid := right(p_customer_id, 34);

  perform 1 from public.studios s where s.id = p_studio_id for share;
  if not found then
    return 'studio_not_found';
  end if;

  select p.customer_profile_sid, p.status, p.updated_at into v_held, v_status, v_updated_at
    from public.studio_sms_customer_profiles p
   where p.studio_id = p_studio_id
     for update;
  if found then
    if v_held <> v_sid then
      return 'profile_changed';
    end if;
    if p_expected_updated_at is distinct from v_updated_at then
      return 'conflict';
    end if;
    if v_status = p_status then
      return 'unchanged';
    end if;
    update public.studio_sms_customer_profiles p
       set status = p_status, updated_at = greatest(clock_timestamp(), v_updated_at + interval '1 microsecond')
     where p.studio_id = p_studio_id;
    return 'recorded';
  end if;

  if p_expected_updated_at is not null then
    return 'conflict';
  end if;
  if exists (select 1 from public.studio_sms_customer_profiles p where p.customer_profile_sid = v_sid) then
    return 'profile_taken';
  end if;

  insert into public.studio_sms_customer_profiles (studio_id, customer_profile_sid, customer_id, status)
  values (p_studio_id, v_sid, p_customer_id, p_status)
  on conflict do nothing;
  if not found then
    return 'conflict';
  end if;
  return 'recorded';
end;
$$;

revoke all on table public.studio_sms_customer_profiles from public;
revoke all on table public.studio_sms_customer_profiles from anon;
revoke all on table public.studio_sms_customer_profiles from authenticated;
revoke all on table public.studio_sms_customer_profiles from service_role;
grant select on table public.studio_sms_customer_profiles to service_role;

revoke execute on function public.record_studio_sms_customer_profile(uuid, text, text, timestamptz) from public;
revoke execute on function public.record_studio_sms_customer_profile(uuid, text, text, timestamptz) from anon;
revoke execute on function public.record_studio_sms_customer_profile(uuid, text, text, timestamptz) from authenticated;
revoke execute on function public.record_studio_sms_customer_profile(uuid, text, text, timestamptz) from service_role;
grant execute on function public.record_studio_sms_customer_profile(uuid, text, text, timestamptz) to service_role;

do $$
begin
  if has_table_privilege('authenticated', 'public.studio_sms_customer_profiles', 'select')
     or has_table_privilege('anon', 'public.studio_sms_customer_profiles', 'select')
     or has_table_privilege('service_role', 'public.studio_sms_customer_profiles', 'insert')
     or has_table_privilege('service_role', 'public.studio_sms_customer_profiles', 'update')
     or has_table_privilege('service_role', 'public.studio_sms_customer_profiles', 'delete') then
    raise exception '0464 self-check: studio_sms_customer_profiles is readable or writable beyond service_role select';
  end if;
  if has_function_privilege('authenticated', 'public.record_studio_sms_customer_profile(uuid, text, text, timestamptz)', 'execute')
     or has_function_privilege('anon', 'public.record_studio_sms_customer_profile(uuid, text, text, timestamptz)', 'execute')
     or not has_function_privilege('service_role', 'public.record_studio_sms_customer_profile(uuid, text, text, timestamptz)', 'execute') then
    raise exception '0464 self-check: record_studio_sms_customer_profile is callable beyond service_role';
  end if;
end;
$$;

commit;
