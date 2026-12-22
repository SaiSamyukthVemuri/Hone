-- Rollback for 0576. Refuses, changing nothing, once any studio has asked for the shared number: the request and the owner's agreement
-- are evidence, and an approved studio would silently stop texting. Restores 0429's owner-consent writer and its action check.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.studio_sms_shared_number_requests)
     or exists (select 1 from public.studio_sms_sender_owner_consents where action = 'shared') then
    raise exception '0576 rollback refused: a studio has asked for the shared number; keep 0576 and fix forward'
      using errcode = 'object_in_use';
  end if;
end;
$$;

drop function public.studio_sms_shared_number_state(uuid);
drop function public.decide_studio_sms_shared_number(uuid, text, text, text);
drop function public.request_studio_sms_shared_number(uuid, uuid, text, text, text, boolean, boolean, text, text);
drop table public.studio_sms_shared_number_requests;
drop function public.studio_sms_shared_number_requests_guard();

alter table public.studio_sms_sender_owner_consents
  drop constraint studio_sms_sender_owner_consents_action_check,
  add constraint studio_sms_sender_owner_consents_action_check check (action in ('select', 'connect'));

create or replace function public.record_studio_sms_sender_owner_consent(
  p_studio_id                uuid,
  p_owner_user_id            uuid,
  p_consent_version          text,
  p_text_test_text           text,
  p_text_clients_opt_in      text,
  p_accepted_test_text       boolean,
  p_accepted_clients_opt_in  boolean,
  p_action                   text,
  p_sms_display_name         text,
  p_help_contact             text
) returns table (result text, consent_id uuid)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_id uuid;
  v_at timestamptz;
begin
  if p_studio_id is null or p_owner_user_id is null
     or p_consent_version is null or p_consent_version !~ '^sms_sender_owner_consent_v[0-9]{1,4}$'
     or p_text_test_text is null or char_length(p_text_test_text) not between 1 and 2000
     or p_text_clients_opt_in is null or char_length(p_text_clients_opt_in) not between 1 and 2000
     or p_action is null or p_action not in ('select', 'connect')
     or p_sms_display_name is null or char_length(p_sms_display_name) not between 1 and 30
     or p_sms_display_name <> btrim(p_sms_display_name) or p_sms_display_name ~ '[[:cntrl:]]'
     or p_help_contact is null or char_length(p_help_contact) > 254
     or not (p_help_contact ~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$' or p_help_contact ~ '^\+[1-9][0-9]{7,14}$') then
    return query select 'invalid_input'::text, null::uuid;
    return;
  end if;
  -- Both statements must be accepted; anything else is not a consent and is not recorded.
  if p_accepted_test_text is distinct from true or p_accepted_clients_opt_in is distinct from true then
    return query select 'not_accepted'::text, null::uuid;
    return;
  end if;
  -- The consenting user must be an ACTIVE OWNER of this studio (as 0191's claim re-derives it).
  if not exists (
    select 1
      from public.practitioners p
     where p.studio_id = p_studio_id
       and p.user_id   = p_owner_user_id
       and p.active    = true
       and p.role      = 'owner'
  ) then
    return query select 'not_owner'::text, null::uuid;
    return;
  end if;

  insert into public.studio_sms_sender_owner_consents
    (studio_id, owner_user_id, consent_version, text_test_text, text_clients_opt_in,
     accepted_test_text, accepted_clients_opt_in, action, sms_display_name, help_contact)
  values
    (p_studio_id, p_owner_user_id, p_consent_version, p_text_test_text, p_text_clients_opt_in,
     p_accepted_test_text, p_accepted_clients_opt_in, p_action, p_sms_display_name, p_help_contact)
  returning id, consented_at into v_id, v_at;

  -- The studio's current confirmed name and HELP contact: exactly what this owner just confirmed, at this consent's time.
  insert into public.studio_sms_identities
    (studio_id, sms_display_name, sms_help_contact, sms_help_contact_confirmed_at, sms_help_contact_confirmed_by, consent_id)
  values
    (p_studio_id, p_sms_display_name, p_help_contact, v_at, p_owner_user_id, v_id)
  on conflict (studio_id) do update
    set sms_display_name              = excluded.sms_display_name,
        sms_help_contact              = excluded.sms_help_contact,
        sms_help_contact_confirmed_at = excluded.sms_help_contact_confirmed_at,
        sms_help_contact_confirmed_by = excluded.sms_help_contact_confirmed_by,
        consent_id                    = excluded.consent_id;

  return query select 'recorded'::text, v_id;
end;
$$;

revoke execute on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) from public;
revoke execute on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) from anon;
revoke execute on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) from authenticated;
revoke execute on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) from service_role;
grant execute on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) to service_role;

commit;
