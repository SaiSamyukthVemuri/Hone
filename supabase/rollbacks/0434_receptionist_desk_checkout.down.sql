begin;
set local lock_timeout = '5s';

-- A receptionist-recorded settlement is financial history: it is never deleted, and the practitioner column cannot be made NOT NULL again
-- while one exists. Refuse rather than lose it.
do $$
begin
  if exists (select 1 from public.appointment_settlements where recorded_by_receptionist_id is not null) then
    raise exception '0434 rollback: a receptionist has recorded a payment; refusing' using errcode = '55000';
  end if;
end;
$$;

drop function public.receptionist_record_appointment_settlement(uuid, uuid, text, integer, text, boolean);
drop function public.receptionist_visit_checkout(uuid, uuid);

create or replace function public.appointment_settlements_append_only()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.id is distinct from old.id
     or new.studio_id is distinct from old.studio_id
     or new.appointment_id is distinct from old.appointment_id
     or new.method is distinct from old.method
     or new.amount_cents is distinct from old.amount_cents
     or new.currency is distinct from old.currency
     or new.quoted_amount_cents is distinct from old.quoted_amount_cents
     or new.recorded_by_practitioner_id is distinct from old.recorded_by_practitioner_id
     or new.recorded_at is distinct from old.recorded_at
     or new.created_at is distinct from old.created_at
     or new.note is distinct from old.note
     or new.supersedes_id is distinct from old.supersedes_id
     or new.supersede_reason is distinct from old.supersede_reason then
    raise exception
      'appointment_settlements: financial records are append-only; correct by superseding, never by updating'
      using errcode = 'check_violation';
  end if;

  if old.superseded_at is not null
     and (new.superseded_at is distinct from old.superseded_at
          or new.superseded_by_settlement_id is distinct from old.superseded_by_settlement_id) then
    raise exception
      'appointment_settlements: a superseded record is retired once and cannot be re-pointed or revived'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

alter table public.appointment_settlements
  drop constraint appointment_settlements_one_recorder_check,
  drop constraint appointment_settlements_receptionist_same_studio_fk,
  drop column recorded_by_receptionist_id,
  alter column recorded_by_practitioner_id set not null;

commit;
