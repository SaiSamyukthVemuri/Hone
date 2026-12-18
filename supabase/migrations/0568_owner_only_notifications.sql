-- 0568 — HON-33: card and waitlist notifications are owner-only in the database, as the handover one is (0560).
-- ORDER: apply this BEFORE the application change ships
--
-- The bell already hides card_added, card_replaced, waitlist_offer_declined, waitlist_withdrawal_requested and
-- appointment_handed_over from a member who is not an owner (lib/notifications/owner-only-events.ts), but until now
-- only appointment_handed_over was refused by row-level security. This extends 0560's read and mark-read policies to
-- the same five types, so a same-studio member who is not an owner can neither read nor mark read any of them through
-- the API. Every other event type keeps member access unchanged. No table, function, grant or row changes.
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
