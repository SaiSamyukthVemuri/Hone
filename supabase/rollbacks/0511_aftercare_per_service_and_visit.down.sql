-- Reverses 0511. Refuses while any service or visit holds its own aftercare setting,
-- so a rollback never drops an owner's text silently.
begin;
set local lock_timeout = '5s';
do $$ begin
  if exists (select 1 from public.services
              where postcare_aftercare_text is not null or postcare_auto_send is not null) then
    raise exception 'Services hold their own aftercare settings; export them before reversing 0511';
  end if;
  if exists (select 1 from public.appointments
              where postcare_override_text is not null or postcare_skipped_at is not null) then
    raise exception 'Visits hold their own aftercare settings; export them before reversing 0511';
  end if;
end $$;

drop function public.release_postcare_claim(uuid, uuid, timestamptz);
drop function public.set_postcare_visit_override(uuid, uuid, uuid, text, boolean);
alter table public.appointments drop constraint appointments_postcare_override_or_skip;
alter table public.appointments drop constraint appointments_postcare_override_text_shape;
alter table public.appointments drop column postcare_skipped_at, drop column postcare_override_text;
alter table public.services drop constraint services_postcare_aftercare_text_shape;
alter table public.services drop column postcare_auto_send, drop column postcare_aftercare_text;

commit;
