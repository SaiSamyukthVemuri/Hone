-- Rollback for 0568: restores 0560's practitioner_notifications policies, where only appointment_handed_over is
-- owner-only. No data changes.
begin;
set local lock_timeout = '5s';

drop policy if exists practitioner_notifications_member_read on public.practitioner_notifications;
create policy practitioner_notifications_member_read
  on public.practitioner_notifications
  for select
  to authenticated
  using (
    public.is_studio_member(studio_id)
    and (event_type <> 'appointment_handed_over' or public.is_studio_owner(studio_id))
  );

drop policy if exists practitioner_notifications_member_update on public.practitioner_notifications;
create policy practitioner_notifications_member_update
  on public.practitioner_notifications
  for update
  to authenticated
  using (
    public.is_studio_member(studio_id)
    and (event_type <> 'appointment_handed_over' or public.is_studio_owner(studio_id))
  )
  with check (
    public.is_studio_member(studio_id)
    and (event_type <> 'appointment_handed_over' or public.is_studio_owner(studio_id))
  );

commit;
