-- Removes the command only. Links it made stay, because they are ordinary sessions.appointment_id values.
begin;
set local lock_timeout = '5s';

drop function if exists public.link_chart_to_appointment(uuid, uuid, uuid);

commit;
