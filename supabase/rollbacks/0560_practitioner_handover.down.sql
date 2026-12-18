-- Rollback for 0560 (practitioner handover). Drops the command and the handover log. Appointments keep the practitioner
-- a handover gave them, and their appointment_audit 'reassigned' rows stay (appointment_audit is append-only history).
-- The owner notifications already written stay too; they are ordinary bell rows.
begin;
set local lock_timeout = '5s';

drop function if exists public.hand_over_appointment(uuid, uuid, uuid, uuid, uuid);
drop table if exists public.appointment_handovers;

-- Restore 0070's member policies on practitioner_notifications.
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
