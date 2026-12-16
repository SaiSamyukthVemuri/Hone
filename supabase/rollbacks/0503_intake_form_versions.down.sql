-- Refused while an owner has published an intake form version or the intake_customization rollout is on or lists a studio,
-- so owner history is never dropped silently. Intakes already issued keep their v3 copies (0246 freezes them), so the app
-- must stay on the v3 reader. Restores 0468's pin function and its table's writes; 0468 configurations are left as they were.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.studio_intake_form_versions where action <> 'migrated_0468')
     or exists (select 1 from public.platform_rollouts r where r.key = 'intake_customization' and r.mode <> 'off')
     or exists (select 1 from public.platform_rollout_studios s where s.rollout_key = 'intake_customization') then
    raise exception 'intake form versions down refused: an owner published a version or the rollout is not Off and empty' using errcode = 'check_violation';
  end if;
end;
$$;

create or replace function public.pin_studio_intake_questions()
returns trigger language plpgsql security invoker set search_path = ''
as $$
declare
  config public.studio_intake_questions%rowtype;
begin
  if new.questionnaire_snapshot is null then
    select * into config from public.studio_intake_questions where studio_id = new.studio_id;
    if found and jsonb_array_length(config.questions) > 0 then
      new.questionnaire_snapshot := jsonb_build_object(
        'schema_version', 2,
        'base_version', 'hone-intake-619fd1f99cea323d884bafea6d4a49005f2c850a0a0e69c6558585664c5060df',
        'catalogue_version', 'studio_' || config.revision::text,
        'studio_questions', config.questions
      );
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.pin_studio_intake_questions() from public, anon, authenticated, service_role;
grant insert, update on public.studio_intake_questions to service_role;

drop function public.publish_studio_intake_form(uuid, uuid, integer, jsonb, text);
drop function public.intake_form_changes_allowed(jsonb);
drop table public.studio_intake_form_versions;
drop function public.guard_studio_intake_form_version();
drop table public.intake_standard_question_policy;

delete from public.platform_rollouts where key = 'intake_customization';
alter table public.platform_rollouts drop constraint platform_rollouts_intake_customization_mode_check;
alter table public.platform_rollouts drop constraint platform_rollouts_key_check;
alter table public.platform_rollouts
  add constraint platform_rollouts_key_check check (key in ('charting_new_view_xcell', 'front_desk', 'split_payments', 'studio_taxes', 'machine_switches'));
commit;
