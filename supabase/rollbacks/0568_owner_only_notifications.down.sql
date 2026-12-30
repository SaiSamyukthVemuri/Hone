-- Rollback for 0568: restores 0070's practitioner_notifications policies, where every studio member reads and marks
-- read every type. No data changes.
begin;
set local lock_timeout = '5s';

drop policy if exists practitioner_notifications_member_read on public.practitioner_notifications;
create policy practitioner_notifications_member_read
  on public.practitioner_notifications
  for select
  to authenticated
  using (public.is_studio_member(studio_id));

drop policy if exists practitioner_notifications_member_update on public.practitioner_notifications;
create policy practitioner_notifications_member_update
  on public.practitioner_notifications
  for update
  to authenticated
  using (public.is_studio_member(studio_id))
  with check (public.is_studio_member(studio_id));

commit;
