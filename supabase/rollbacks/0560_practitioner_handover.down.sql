-- Rollback for 0560 (practitioner handover). Drops the command and the handover log. Appointments keep the practitioner
-- a handover gave them, and their appointment_audit 'reassigned' rows stay (appointment_audit is append-only history).
-- The owner notifications already written stay too; they are ordinary bell rows.
begin;
set local lock_timeout = '5s';

drop function if exists public.hand_over_appointment(uuid, uuid, uuid, uuid, uuid);
drop table if exists public.appointment_handovers;

commit;
