-- Disable new custom issuance without deleting configuration or client data.
-- Keep v2 readers and export support for all previously issued questionnaires.
begin;
set local lock_timeout = '5s';
drop trigger client_intake_forms_studio_questions on public.client_intake_forms;
drop function public.pin_studio_intake_questions();
revoke all on public.studio_intake_questions from service_role;
commit;
