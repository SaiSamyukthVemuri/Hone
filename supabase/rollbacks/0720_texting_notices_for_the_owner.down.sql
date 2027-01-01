-- Way back for 0720: writes the two policies of 0568 again. Stops when they are not exactly those of 0720. No data changes.
begin;

set local lock_timeout = '5s';
set local search_path = '';

lock table public.practitioner_notifications in access exclusive mode;

do $before$
declare
  v_rule constant text := '(public.is_studio_member(studio_id) AND ((event_type <> ALL (ARRAY[''appointment_handed_over''::text, ''card_added''::text, ''card_replaced''::text, ''texting_needs_changes''::text, ''texting_ready''::text, ''texting_update''::text, ''waitlist_offer_declined''::text, ''waitlist_withdrawal_requested''::text])) OR public.is_studio_owner(studio_id)))';
begin
  if (select pg_catalog.array_agg(pg_catalog.concat_ws('|', p.polname, p.polcmd, p.polpermissive, p.polroles::pg_catalog.regrole[]::text,
             pg_catalog.pg_get_expr(p.polqual, p.polrelid), pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid)) order by p.polname)
        from pg_catalog.pg_policy p where p.polrelid = 'public.practitioner_notifications'::pg_catalog.regclass)
     is distinct from array[
       'practitioner_notifications_member_read|r|t|{authenticated}|' || v_rule,
       'practitioner_notifications_member_update|w|t|{authenticated}|' || v_rule || '|' || v_rule] then
    raise exception '0720 down stops: the policies of practitioner_notifications are not exactly those of 0720';
  end if;
end
$before$;

drop policy practitioner_notifications_member_read on public.practitioner_notifications;
create policy practitioner_notifications_member_read
  on public.practitioner_notifications
  for select
  to authenticated
  using (
    public.is_studio_member(studio_id)
    and (event_type not in ('appointment_handed_over', 'card_added', 'card_replaced', 'waitlist_offer_declined', 'waitlist_withdrawal_requested')
         or public.is_studio_owner(studio_id))
  );

drop policy practitioner_notifications_member_update on public.practitioner_notifications;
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

do $after$
declare
  v_rule constant text := '(public.is_studio_member(studio_id) AND ((event_type <> ALL (ARRAY[''appointment_handed_over''::text, ''card_added''::text, ''card_replaced''::text, ''waitlist_offer_declined''::text, ''waitlist_withdrawal_requested''::text])) OR public.is_studio_owner(studio_id)))';
begin
  if (select pg_catalog.array_agg(pg_catalog.concat_ws('|', p.polname, p.polcmd, p.polpermissive, p.polroles::pg_catalog.regrole[]::text,
             pg_catalog.pg_get_expr(p.polqual, p.polrelid), pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid)) order by p.polname)
        from pg_catalog.pg_policy p where p.polrelid = 'public.practitioner_notifications'::pg_catalog.regclass)
     is distinct from array[
       'practitioner_notifications_member_read|r|t|{authenticated}|' || v_rule,
       'practitioner_notifications_member_update|w|t|{authenticated}|' || v_rule || '|' || v_rule] then
    raise exception '0720 down refuses to commit: the two policies are not the ones written here';
  end if;
end
$after$;

commit;
