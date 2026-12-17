-- Reverses 0506. Refuses while any studio is activated or holds saved branding or template versions,
-- so a rollback never drops an owner's work silently.
begin;
set local lock_timeout = '5s';
do $$ begin
  if exists (select 1 from public.studios where email_templates_activated_at is not null) then
    raise exception 'Deactivate every studio''s new email templates before reversing 0506';
  end if;
  if exists (select 1 from public.studio_email_branding) or exists (select 1 from public.studio_email_branding_versions)
     or exists (select 1 from public.studio_email_template_versions) then
    raise exception 'Saved email branding or templates exist; export them before reversing 0506';
  end if;
end $$;

drop function public.set_studio_email_templates_activation(uuid, boolean);
drop function public.revert_email_template(uuid, text, uuid, integer);
drop function public.restore_email_template_default(uuid, text, integer);
drop function public.publish_email_template_draft(uuid, text, integer, integer, bigint);
drop function public.email_template_supersede_published(uuid, text, integer);
drop function public.discard_email_template_draft(uuid, text, integer, bigint);
drop function public.save_email_template_draft(uuid, text, integer, integer, jsonb, jsonb);
drop function public.email_branding_apply_draft(uuid, bigint, boolean);
drop function public.save_studio_email_branding(uuid, bigint, jsonb, text);
drop function public.email_template_next_version(uuid, text);
drop function public.email_template_guard(uuid, text);
drop table public.studio_email_template_counters;
drop table public.studio_email_template_versions;
drop table public.studio_email_branding_versions;
drop table public.studio_email_branding;
drop trigger studios_guard_email_templates_activation on public.studios;
drop function public.guard_email_templates_activation();
alter table public.studios drop column email_templates_activated_at;

-- The studio-email-assets bucket is kept: storage refuses direct deletion from its tables.
-- It is harmless left in place (0506 re-applies with ON CONFLICT). Remove it with the Storage API once empty.

commit;
