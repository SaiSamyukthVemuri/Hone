-- ROLLBACK of 0403: restore the 0399 definition of public.client_note_drafts_cap() (an insert for an existing key counts against the 200 live-draft cap
-- again, so a lost-acknowledgement retry at exactly the cap is refused again). Nothing else changed in 0403, so nothing else is undone.
-- Autosave must be OFF (client_note_draft_enabled_studios empty) while this is in force.
begin;
set local lock_timeout = '5s';

create or replace function public.client_note_drafts_cap()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  -- A TOMBSTONE insert (cleared_at set, written by the clear triggers inside a record's own save) is never capped: the clear must not fail.
  if new.cleared_at is null
     and (select count(*) from public.client_note_drafts d where d.practitioner_id = new.practitioner_id and d.cleared_at is null) >= 200 then
    raise exception 'too many drafts for this practitioner' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke all privileges on function public.client_note_drafts_cap() from public, anon, authenticated, service_role;

commit;
