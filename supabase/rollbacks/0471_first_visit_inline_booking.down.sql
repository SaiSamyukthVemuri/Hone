begin;
set local lock_timeout = '5s';
drop function if exists public.start_first_visit_booking(uuid, uuid, uuid, timestamptz, text, text, text, text, timestamptz, text);
create or replace function public.client_booking_steps_pending(p_studio_id uuid, p_client_id uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  v_intake jsonb;
  v_found boolean;
begin
  select f.responses into v_intake from public.client_intake_forms f
   where f.studio_id = p_studio_id and f.client_id = p_client_id
     and f.status in ('submitted', 'reviewed') and f.deleted_at is null
   order by f.created_at desc limit 1;
  get diagnostics v_found = row_count;
  if not v_found then return 'intake'; end if;

  if exists (
    select 1 from public.consent_form_templates t
     where t.studio_id = p_studio_id and t.is_live and t.status = 'active'
       and t.form_type not in ('card_authorization', 'photo_consent')
       and not exists (
         select 1 from public.client_consent_signatures s
          where s.studio_id = p_studio_id and s.client_id = p_client_id and s.template_id = t.id
            and s.response = 'accepted'
            and s.template_hash = encode(pg_catalog.sha256(convert_to(t.title || E'\n---\n' || t.body || E'\n---\n' || t.version::text, 'UTF8')), 'hex')
       )
       and not exists (
         select 1 from jsonb_array_elements(coalesce(v_intake -> 'intake_consent_responses' -> 'forms', '[]'::jsonb)) f
          where f ->> 'template_id' = t.id::text and f ->> 'response' = 'accepted'
            and f ->> 'template_hash' = encode(pg_catalog.sha256(convert_to(t.title || E'\n---\n' || t.body || E'\n---\n' || t.version::text, 'UTF8')), 'hex')
       )
  ) then
    return 'consents';
  end if;
  return null;
end;
$$;
revoke all on function public.client_booking_steps_pending(uuid, uuid) from public, anon, authenticated, service_role;
drop function if exists public.booking_card_requirement_met(uuid, uuid, uuid);
delete from public.client_portal_sessions where scope = 'booking';
alter table public.client_portal_sessions drop constraint if exists client_portal_sessions_booking_hold;
alter table public.client_portal_sessions drop column if exists booking_hold_id;
alter table public.client_portal_sessions drop column if exists scope;
alter table public.clients drop constraint if exists clients_pending_email_isolated;
alter table public.clients drop column if exists pending_email;
alter table public.clients drop column if exists first_visit_isolated_at;
alter table public.consent_form_templates drop column if exists booking_requirement;
alter table public.studios drop column if exists booking_intake_policy;
alter table public.studios drop column if exists booking_card_policy;
commit;
