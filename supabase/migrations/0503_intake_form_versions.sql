-- ORDER: apply this BEFORE the application change ships
-- Prerequisite: the v3 intake reader (14fd91495) must already serve every request, since every new intake gets a v3 copy from here on.
-- From here every new intake carries a copy of its questionnaire: the studio's current form version, else a v3 copy of the
-- standard form. Owners publish versions through publish_studio_intake_form only; each version is immutable and is the audit.
-- 0468 configurations become version 1 unchanged (their v2 copy), and the 0468 table stops taking writes.
begin;
set local lock_timeout = '5s';

alter table public.platform_rollouts drop constraint platform_rollouts_key_check;
alter table public.platform_rollouts
  add constraint platform_rollouts_key_check check (key in ('charting_new_view_xcell', 'front_desk', 'split_payments', 'studio_taxes', 'machine_switches', 'intake_customization'));
alter table public.platform_rollouts
  add constraint platform_rollouts_intake_customization_mode_check check (key <> 'intake_customization' or mode in ('off', 'pilot'));
insert into public.platform_rollouts (key) values ('intake_customization');

create table public.intake_standard_question_policy (
  key text primary key,
  changes text[] not null check (changes <@ array['label', 'hide', 'required', 'move'])
);
insert into public.intake_standard_question_policy (key, changes) values
  ('legal_name', '{}'),
  ('preferred_name', '{label,hide,required,move}'),
  ('pronouns', '{label,hide,required,move}'),
  ('date_of_birth', '{}'),
  ('phone', '{}'),
  ('email', '{}'),
  ('address', '{label,hide,required,move}'),
  ('emergency_contact_name', '{}'),
  ('emergency_contact_phone', '{}'),
  ('referral_source', '{label,hide,required,move}'),
  ('areas_of_concern', '{label,move}'),
  ('hair_growth_duration', '{label,hide,required,move}'),
  ('had_electrolysis', '{label,hide,required,move}'),
  ('other_methods', '{label,hide,required,move}'),
  ('outcome_hoped', '{label,hide,required,move}'),
  ('taking_prescriptions', '{}'),
  ('medications_list', '{}'),
  ('medical_conditions', '{}'),
  ('has_allergies', '{}'),
  ('metal_allergy', '{}'),
  ('latex_allergy', '{}'),
  ('anesthetic_allergy', '{}'),
  ('skin_sensitivity', '{label,hide,required,move}'),
  ('scarring_tendency', '{}'),
  ('recent_sun', '{}'),
  ('recent_self_tanner', '{}'),
  ('regular_spf_use', '{label,hide,required,move}'),
  ('cold_sore_tendency', '{}'),
  ('skin_sensitizing_products', '{}'),
  ('current_skin_issues', '{}'),
  ('fitz_eye_color', '{}'),
  ('fitz_natural_hair_color', '{}'),
  ('fitz_skin_color_unexposed', '{}'),
  ('fitz_freckles_unexposed', '{}'),
  ('fitz_sun_too_long', '{}'),
  ('fitz_tan_degree', '{}'),
  ('fitz_tan_speed', '{}'),
  ('fitz_face_sun_reaction', '{}'),
  ('fitz_last_sun_exposure', '{}'),
  ('fitz_area_sun_exposure', '{}'),
  ('hair_color_in_treatment_area', '{label,hide,required,move}'),
  ('hair_texture_in_treatment_area', '{label,hide,required,move}'),
  ('ack_not_a_substitute', '{}'),
  ('ack_accurate', '{}'),
  ('ack_understands_risk', '{}'),
  ('ack_will_update', '{}');
alter table public.intake_standard_question_policy enable row level security;
revoke all on public.intake_standard_question_policy from public, anon, authenticated, service_role;
grant select on public.intake_standard_question_policy to service_role;

create table public.studio_intake_form_versions (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null references public.studios(id) on delete cascade,
  version_number integer not null check (version_number >= 1),
  definition jsonb not null check (jsonb_typeof(definition) = 'object' and octet_length(definition::text) <= 65536),
  action text not null check (action in ('publish', 'restore_defaults', 'migrated_0468')),
  created_by uuid references public.practitioners(id) on delete set null,
  created_at timestamptz not null default now(),
  superseded_at timestamptz,
  unique (studio_id, version_number)
);
create unique index studio_intake_form_versions_current on public.studio_intake_form_versions (studio_id) where superseded_at is null;
alter table public.studio_intake_form_versions enable row level security;
revoke all on public.studio_intake_form_versions from public, anon, authenticated, service_role;
grant select on public.studio_intake_form_versions to service_role;

create function public.guard_studio_intake_form_version()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if new.id is distinct from old.id or new.studio_id is distinct from old.studio_id
    or new.version_number is distinct from old.version_number or new.definition is distinct from old.definition
    or new.action is distinct from old.action or new.created_by is distinct from old.created_by
    or new.created_at is distinct from old.created_at
    or old.superseded_at is not null or new.superseded_at is null then
    raise exception using errcode = '23514', message = 'Intake form versions are immutable';
  end if;
  return new;
end;
$$;
revoke execute on function public.guard_studio_intake_form_version() from public, anon, authenticated, service_role;
create trigger studio_intake_form_versions_immutable
before update on public.studio_intake_form_versions
for each row execute function public.guard_studio_intake_form_version();

create function public.intake_form_changes_allowed(p_definition jsonb)
returns boolean language sql stable security invoker set search_path = ''
as $$
  select coalesce(bool_and(coalesce(
    (item->>'key') like 'studio\_%'
    or exists (
      select 1 from public.intake_standard_question_policy p
      where p.key = item->>'key'
        and (not item ? 'label' or 'label' = any(p.changes))
        and (not item ? 'hidden' or 'hide' = any(p.changes))
        and (not item ? 'required' or 'required' = any(p.changes))
    ), false)), true)
  from jsonb_each(coalesce(p_definition->'questions', '{}'::jsonb)) as section(name, items),
       jsonb_array_elements(case when jsonb_typeof(section.items) = 'array' then section.items else '[{"key":null}]'::jsonb end) as item;
$$;
revoke execute on function public.intake_form_changes_allowed(jsonb) from public, anon, authenticated, service_role;

create function public.publish_studio_intake_form(p_studio uuid, p_actor uuid, p_expected_version integer, p_definition jsonb, p_action text)
returns integer language plpgsql security definer set search_path = ''
as $$
declare
  latest integer;
begin
  if p_action not in ('publish', 'restore_defaults') then
    raise exception using errcode = '22023', message = 'Unsupported intake form action';
  end if;
  if not exists (
    select 1 from public.practitioners
    where id = p_actor and studio_id = p_studio and role = 'owner' and active
  ) then
    raise exception using errcode = '42501', message = 'Only an active studio owner can publish the intake form';
  end if;
  if jsonb_typeof(p_definition) is distinct from 'object'
    or p_definition->'schema_version' is distinct from '3'::jsonb
    or p_definition->>'base_version' is distinct from 'hone-intake-619fd1f99cea323d884bafea6d4a49005f2c850a0a0e69c6558585664c5060df'
    or coalesce(p_definition->>'catalogue_version', '') !~ '^form_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or jsonb_typeof(p_definition->'questions') is distinct from 'object'
    or not public.intake_form_changes_allowed(p_definition) then
    raise exception using errcode = '23514', message = 'Unsupported intake form';
  end if;

  perform 1 from public.studios where id = p_studio for update;
  select coalesce(max(version_number), 0) into latest from public.studio_intake_form_versions where studio_id = p_studio;
  if latest <> p_expected_version then
    raise exception using errcode = '40001', message = 'The intake form changed since it was opened';
  end if;
  update public.studio_intake_form_versions set superseded_at = now()
  where studio_id = p_studio and superseded_at is null;
  insert into public.studio_intake_form_versions (studio_id, version_number, definition, action, created_by)
  values (p_studio, latest + 1, p_definition, p_action, p_actor);
  return latest + 1;
end;
$$;
revoke execute on function public.publish_studio_intake_form(uuid, uuid, integer, jsonb, text) from public, anon, authenticated;
grant execute on function public.publish_studio_intake_form(uuid, uuid, integer, jsonb, text) to service_role;

insert into public.studio_intake_form_versions (studio_id, version_number, definition, action, created_at)
select studio_id, 1,
  jsonb_build_object(
    'schema_version', 2,
    'base_version', 'hone-intake-619fd1f99cea323d884bafea6d4a49005f2c850a0a0e69c6558585664c5060df',
    'catalogue_version', 'studio_' || revision::text,
    'studio_questions', questions
  ),
  'migrated_0468', now()
from public.studio_intake_questions
where jsonb_array_length(questions) > 0;
revoke insert, update on public.studio_intake_questions from service_role;

-- Runs after 0246's guard (trigger names sort), which refuses any caller-supplied copy.
create or replace function public.pin_studio_intake_questions()
returns trigger language plpgsql security invoker set search_path = ''
as $$
declare
  current_form jsonb;
begin
  if new.questionnaire_snapshot is null then
    select definition into current_form from public.studio_intake_form_versions
    where studio_id = new.studio_id and superseded_at is null;
    new.questionnaire_snapshot := coalesce(current_form, jsonb_build_object(
      'schema_version', 3,
      'base_version', 'hone-intake-619fd1f99cea323d884bafea6d4a49005f2c850a0a0e69c6558585664c5060df',
      'catalogue_version', 'standard',
      'section_order', jsonb_build_array('personal', 'treatment', 'medical', 'skin', 'acknowledgements'),
      'questions', '{}'::jsonb
    ));
  end if;
  return new;
end;
$$;
revoke execute on function public.pin_studio_intake_questions() from public, anon, authenticated, service_role;
commit;
