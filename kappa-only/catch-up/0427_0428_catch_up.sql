-- KAPPA ONLY. Never add this file to a branch that goes to main, and never run it in production.
-- Not for the hosted test database: it already holds these four functions, so this file refuses there.
-- For a copy built from this branch's migration files, whose 0427 and 0428 are older than what the hosted test database runs.
begin;
set local lock_timeout = '5s';

do $check$
declare v_bad text;
begin
  select string_agg(w.fn, ', ') into v_bad
    from (values
      ('public.sms_carry_shared_stops_to_approved_senders()', null),
      ('public.attribute_legacy_sms_stops(text,text)', 'e633390dcd29ad9565592c4bb5bc5597'),
      ('public.register_sms_platform_number(text,text,text)', 'e22466094d7a0c431333f29031e0e155'),
      ('public.waitlist_start_reply_entries(text,text)', 'd87016c9ff5c7885270af413aff2a1a2')) w(fn, body_md5)
    left join pg_catalog.pg_proc p on p.oid = pg_catalog.to_regprocedure(w.fn)
   where pg_catalog.md5(p.prosrc) is distinct from w.body_md5;
  if v_bad is not null then
    raise exception '0427 catch-up: expected the 0427 and 0428 of this branch, not found for: %', v_bad using errcode = '23514';
  end if;
end;
$check$;

create or replace function public.sms_carry_shared_stops_to_approved_senders()
returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_id    uuid;
  v_total integer := 0;
begin
  if exists (select 1 from public.sms_keyword_events k
              where k.sender_e164 is null and k.kind = 'stop' and k.source = 'legacy_row_opt_out') then
    return 0;
  end if;
  for v_id in select s.id from public.studio_sms_senders s where s.status = 'active' order by s.id loop
    v_total := v_total + public.sms_carry_shared_stops(v_id);
  end loop;
  return v_total;
end;
$$;

create or replace function public.attribute_legacy_sms_stops(p_phone_e164 text, p_actor text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_named text;
  v_rows  integer;
begin
  if p_phone_e164 is null or p_phone_e164 !~ '^\+[1-9][0-9]{7,14}$'
     or p_actor is null or char_length(btrim(p_actor)) not between 1 and 80 then
    return jsonb_build_object('result', 'invalid_input', 'rows', 0);
  end if;
  lock table public.sms_platform_numbers in share mode;
  if not exists (select 1 from public.sms_platform_numbers x where x.phone_e164 = p_phone_e164) then
    return jsonb_build_object('result', 'not_a_platform_number', 'rows', 0);
  end if;
  if exists (
    select 1 from public.studio_sms_senders ss
     where ss.status <> 'released' and p_phone_e164 in (ss.phone_number, ss.claimed_phone_number)) then
    return jsonb_build_object('result', 'held_by_studio', 'rows', 0);
  end if;
  lock table public.sms_legacy_stop_attribution in share row exclusive mode;
  select a.sender_e164 into v_named from public.sms_legacy_stop_attribution a;
  if v_named is not null and v_named <> p_phone_e164 then
    return jsonb_build_object('result', 'attributed_to_another_number', 'rows', 0);
  end if;
  -- Writers wait while the rows change. A START read before this commits saw no STOP on the shared number and lifted nothing, so the
  -- client stays stopped until they send START again: fail closed.
  lock table public.sms_keyword_events in share row exclusive mode;
  perform pg_catalog.set_config('hone.sms_legacy_attribution', 'on', true);
  update public.sms_keyword_events k
     set sender_e164 = p_phone_e164
   where k.sender_e164 is null and k.kind = 'stop' and k.source = 'legacy_row_opt_out';
  get diagnostics v_rows = row_count;
  perform pg_catalog.set_config('hone.sms_legacy_attribution', 'off', true);
  -- The attributed STOPs now stand on the shared number only, so every number approved before 0427 takes them over here.
  perform public.sms_carry_shared_stops_to_approved_senders();
  if v_named is null then
    insert into public.sms_legacy_stop_attribution (sender_e164, rows_updated, actor) values (p_phone_e164, v_rows, btrim(p_actor));
    return jsonb_build_object('result', 'attributed', 'rows', v_rows);
  end if;
  return jsonb_build_object('result', 'already_attributed', 'rows', v_rows);
end;
$$;

create or replace function public.register_sms_platform_number(
  p_phone_e164            text,
  p_messaging_service_sid text,
  p_actor                 text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_phone_new   boolean;
  v_service_new boolean;
  v_added       text[] := array[]::text[];
  v_mg          text;
  v_held        boolean;
begin
  if (p_phone_e164 is null and p_messaging_service_sid is null)
     or (p_phone_e164 is not null and p_phone_e164 !~ '^\+[1-9][0-9]{7,14}$')
     or (p_messaging_service_sid is not null and p_messaging_service_sid !~ '^MG[0-9a-fA-F]{32}$')
     or p_actor is null or char_length(btrim(p_actor)) not between 1 and 80 then
    return jsonb_build_object('result', 'invalid_input', 'added', '[]'::jsonb);
  end if;
  -- The canonical spelling of the Messaging Service id: MG + lowercase hex, whatever case the operator typed.
  v_mg := case when p_messaging_service_sid is null then null else 'MG' || lower(substr(p_messaging_service_sid, 3)) end;
  -- Studio sender writes take a row-exclusive table lock before their trigger checks the platform list.
  lock table public.studio_sms_senders in share mode;
  lock table public.sms_platform_numbers in share row exclusive mode;
  -- EACH supplied identity is checked on its own: a known service never hides a new number, or the reverse.
  v_phone_new := p_phone_e164 is not null and not exists (
    select 1 from public.sms_platform_numbers x where x.phone_e164 = p_phone_e164);
  v_service_new := p_messaging_service_sid is not null and not exists (
    select 1 from public.sms_platform_numbers x where x.messaging_service_sid = v_mg);
  -- Whether a studio sender that is not released holds ANY supplied identity, on EVERY call: a repeat registration must not report
  -- success while a studio still holds the identity, or the launch gate clears wrongly (Codex P2 4819484468).
  v_held := exists (
    select 1 from public.studio_sms_senders ss
     where ss.status <> 'released'
       and ((p_phone_e164 is not null and (ss.phone_number = p_phone_e164 or ss.claimed_phone_number = p_phone_e164))
            or (v_mg is not null and lower(ss.messaging_service_sid) = lower(v_mg))));
  if not v_phone_new and not v_service_new then
    return jsonb_build_object(
      'result', case when v_held then 'registered_held_by_studio' else 'already_registered' end,
      'added', '[]'::jsonb);
  end if;
  -- Append-only: one row carrying exactly the identities not yet listed.
  insert into public.sms_platform_numbers (phone_e164, messaging_service_sid, actor)
  values (case when v_phone_new then p_phone_e164 end, case when v_service_new then v_mg end, btrim(p_actor));
  if v_phone_new then v_added := array_append(v_added, 'phone'::text); end if;
  if v_service_new then v_added := array_append(v_added, 'messaging_service'::text); end if;
  -- A number approved before 0427 (deploy-first) had no approval trigger; a newly listed shared number carries its STOPs to it now.
  if v_phone_new then
    perform public.sms_carry_shared_stops_to_approved_senders();
  end if;
  -- Registered even when a studio sender already holds it, and reported, so the launch gate fails until that studio's sender is released.
  return jsonb_build_object(
    'result', case when v_held then 'registered_held_by_studio' else 'registered' end,
    'added', to_jsonb(v_added));
end;
$$;

-- Its answer has other columns, so it is dropped and made again with the same grants.
drop function public.waitlist_start_reply_entries(text,text);
create or replace function public.waitlist_start_reply_entries(
  p_sender text,
  p_phone  text
) returns table (studio_id uuid, phone text, sms_consent_at timestamptz, sms_opted_out_at timestamptz, email_only boolean,
                  entry_id uuid, sms_consent_text_version text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select e.studio_id,
         e.phone,
         e.sms_consent_at,
         e.sms_opted_out_at,
         coalesce((
           select r.choice = 'email_only'
             from public.waitlist_sms_reconsent_events r
            where r.studio_id = e.studio_id and r.entry_id = e.id
            order by r.verified_at desc, r.id desc
            limit 1), false),
         e.id,
         e.sms_consent_text_version
    from public.new_client_waitlist_entries e
   where e.phone is not null
     and e.status not in ('removed', 'converted')
     and public.sms_normalized_phone(e.phone) = public.sms_normalized_phone(p_phone)
     and e.studio_id = (
           select (pg_catalog.array_agg(s.studio_id))[1]
             from public.studio_sms_senders s
            where s.phone_number = p_sender
              and s.status = 'active'
           having pg_catalog.count(*) = 1);
$$;
revoke execute on function public.waitlist_start_reply_entries(text,text) from public, anon, authenticated, service_role;
grant execute on function public.waitlist_start_reply_entries(text,text) to service_role;

revoke all privileges on function public.sms_carry_shared_stops_to_approved_senders() from public, anon, authenticated, service_role;

do $grants$
declare v_bad text;
begin
  select string_agg(w.fn || ' ' || r.role, ', ') into v_bad
    from (values
      ('public.sms_carry_shared_stops_to_approved_senders()', false),
      ('public.attribute_legacy_sms_stops(text,text)', true),
      ('public.register_sms_platform_number(text,text,text)', true),
      ('public.waitlist_start_reply_entries(text,text)', true)) w(fn, by_server)
    cross join (values ('anon'), ('authenticated'), ('service_role')) r(role)
   where pg_catalog.has_function_privilege(r.role, w.fn, 'execute') is distinct from (r.role = 'service_role' and w.by_server);
  if v_bad is not null then
    raise exception 'catch-up: wrong grants on: %', v_bad using errcode = '42501';
  end if;
end;
$grants$;

commit;
