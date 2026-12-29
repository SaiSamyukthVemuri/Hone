-- 0568 — HON-33: card and waitlist notifications are owner-only in the database.
-- ORDER: apply this BEFORE the application change ships
--
-- The bell already hides card_added, card_replaced, waitlist_offer_declined and waitlist_withdrawal_requested from a
-- member who is not an owner (lib/notifications/owner-only-events.ts), but row-level security (0070) still let any
-- studio member read them and mark them read through the API. This narrows 0070's read and mark-read policies for those
-- types, and for appointment_handed_over, which nothing writes yet (the practitioner handover change will).
-- Every other event type keeps member access unchanged. No table, function, grant or row changes.
begin;

set local lock_timeout = '5s';

drop policy if exists practitioner_notifications_member_read on public.practitioner_notifications;
create policy practitioner_notifications_member_read
  on public.practitioner_notifications
  for select
  to authenticated
  using (
    public.is_studio_member(studio_id)
    and (event_type not in ('appointment_handed_over', 'card_added', 'card_replaced', 'waitlist_offer_declined', 'waitlist_withdrawal_requested')
         or public.is_studio_owner(studio_id))
  );

drop policy if exists practitioner_notifications_member_update on public.practitioner_notifications;
create policy practitioner_notifications_member_update
  on public.practitioner_notifications
  for update
  to authenticated
  using (
    public.is_studio_member(studio_id)
    and (event_type not in ('appointment_handed_over', 'card_added', 'card_replaced', 'waitlist_offer_declined', 'waitlist_withdrawal_requested')
         or public.is_studio_owner(studio_id))
  )
  with check (
    public.is_studio_member(studio_id)
    and (event_type not in ('appointment_handed_over', 'card_added', 'card_replaced', 'waitlist_offer_declined', 'waitlist_withdrawal_requested')
         or public.is_studio_owner(studio_id))
  );

commit;
