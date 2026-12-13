-- ORDER: apply this BEFORE the application change ships
-- Apply before exposing the owner editor. Deploy all v2 readers before the
-- first owner save. Existing intakes keep their exact original questionnaire.
begin;
set local lock_timeout = '5s';

create table public.studio_intake_questions (
  studio_id uuid primary key references public.studios(id) on delete cascade,
  revision uuid not null default gen_random_uuid(),
  questions jsonb not null check (
    jsonb_typeof(questions) = 'array' and jsonb_array_length(questions) <= 12
    and octet_length(questions::text) <= 16384
  )
);
alter table public.studio_intake_questions enable row level security;
revoke all on public.studio_intake_questions from public, anon, authenticated, service_role;
grant select, insert, update on public.studio_intake_questions to service_role;

-- The 0246 guard runs first and rejects caller-supplied custom snapshots.
-- Attach the server-validated configuration from the issuing studio atomically.
-- Only the trusted intake creators have INSERT permission (0163). On UPDATE,
-- 0246 continues to refuse all changes to the resulting snapshot.
create function public.pin_studio_intake_questions()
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

create trigger client_intake_forms_studio_questions
before insert on public.client_intake_forms
for each row execute function public.pin_studio_intake_questions();
commit;
