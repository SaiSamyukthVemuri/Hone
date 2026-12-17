-- Reverses 0506. Refuses while any studio is activated or holds saved branding or template versions,
-- so a rollback never drops an owner's work silently. The bucket is kept if it holds any object.
begin;
set local lock_timeout = '5s';
do $$ begin
  if exists (select 1 from public.studios where email_templates_activated_at is not null) then
    raise exception 'Deactivate every studio''s new email templates before reversing 0506';
  end if;
  if exists (select 1 from public.studio_email_branding) or exists (select 1 from public.studio_email_template_versions) then
    raise exception 'Saved email branding or templates exist; export them before reversing 0506';
  end if;
end $$;

drop function public.set_studio_email_templates_activation(uuid, boolean);
drop function public.revert_email_template(uuid, text, uuid, integer);
drop function public.restore_email_template_default(uuid, text, integer);
drop function public.publish_email_template_draft(uuid, text, integer, integer);
drop function public.email_template_supersede_published(uuid, text, integer);
drop function public.discard_email_template_draft(uuid, text, integer);
drop function public.save_email_template_draft(uuid, text, integer, jsonb, jsonb);
drop function public.save_studio_email_branding(uuid, bigint, jsonb, text);
drop function public.email_template_guard(uuid, text);
drop table public.studio_email_template_versions;
drop table public.studio_email_branding;
drop trigger studios_guard_email_templates_activation on public.studios;
drop function public.guard_email_templates_activation();
alter table public.studios drop column email_templates_activated_at;

do $$
begin
  if not exists (select 1 from storage.objects where bucket_id = 'studio-email-assets') then
    delete from storage.buckets where id = 'studio-email-assets';
  else
    raise notice 'studio-email-assets holds objects; bucket kept';
  end if;
exception when insufficient_privilege or undefined_table then
  raise notice 'skipping storage.buckets delete; remove the studio-email-assets bucket manually once it is empty';
end $$;

commit;
