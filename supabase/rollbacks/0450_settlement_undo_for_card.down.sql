-- DOWN for 0450 settlement undo for a card charge. Removes the command, the retirement guard and the two columns, and
-- restores the 0187 two-state supersession check. If any record was already undone, restoring that check fails and the
-- whole rollback aborts: an undone record cannot be expressed without these columns, and nothing here deletes history.
begin;
set local lock_timeout = '5s';

drop function if exists public.undo_appointment_settlement_for_card(uuid, uuid, text, boolean);
drop trigger if exists appointment_settlements_retirement_guard on public.appointment_settlements;
drop function if exists public.appointment_settlements_retirement_guard();

alter table public.appointment_settlements
  drop constraint appointment_settlements_superseded_evidence_check;
alter table public.appointment_settlements
  add constraint appointment_settlements_superseded_evidence_check
  check (
    (superseded_at is null and superseded_by_settlement_id is null)
    or (superseded_at is not null and superseded_by_settlement_id is not null)
  );

alter table public.appointment_settlements
  drop constraint if exists appointment_settlements_retire_reason_check,
  drop constraint if exists appointment_settlements_retired_by_same_studio_fk,
  drop column if exists retire_reason,
  drop column if exists retired_by_practitioner_id;

commit;
