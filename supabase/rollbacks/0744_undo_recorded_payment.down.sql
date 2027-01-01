-- DOWN for 0744. Removes the undo command, its guard and the two columns, and restores the 0187 check. It refuses once a
-- record was undone: that record could not be told apart from a broken one, and history is never deleted.
begin;
set local lock_timeout = '5s';

lock table public.appointment_settlements in access exclusive mode;
do $$
begin
  if exists (select 1 from public.appointment_settlements where retired_by_practitioner_id is not null) then
    raise exception '0744 down: a recorded payment was already undone; its history would be lost' using errcode = 'check_violation';
  end if;
end;
$$;

drop function public.undo_recorded_payment(uuid, uuid, text, boolean);
drop trigger appointment_settlements_retirement_guard on public.appointment_settlements;
drop function public.appointment_settlements_retirement_guard();
alter table public.appointment_settlements
  drop constraint appointment_settlements_retired_by_same_studio_fk,
  drop constraint appointment_settlements_superseded_evidence_check,
  drop column retire_reason,
  drop column retired_by_practitioner_id,
  add constraint appointment_settlements_superseded_evidence_check check (
    (superseded_at is null and superseded_by_settlement_id is null)
    or (superseded_at is not null and superseded_by_settlement_id is not null)
  );

commit;
