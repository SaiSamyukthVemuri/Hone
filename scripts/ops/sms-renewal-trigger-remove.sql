-- EMERGENCY ONLY, run by the owner with its own approval. Needs 0731. Not a migration and not a rollback: 0731 stays applied.
-- Use it when a client's contact details cannot be saved, or a STOP cannot be stamped, because of the trigger 0731 put on the client row.
-- It first withdraws every open renewal offer by closing the two commands that offer and record one, so the portal shows no card and no
-- old page can save. Only then it removes the one trigger invalidate_sms_renewal_on_contact_change.
-- No row of any table is written, so every agreement and every STOP stays. The other client triggers stay: 0409's still ends an
-- agreement when the number changes.
-- Safe to run again. Turning renewal on again needs a new reviewed migration that gives EVERY client with an old agreement a new revision
-- (rotate_sms_renewal_revision) before it puts the trigger and the two grants back. Without that an offer from before could be used.
begin;
set local lock_timeout = '5s';

revoke execute on function public.sms_renewal_context(uuid, uuid, text, text, jsonb, text[]) from public, anon, authenticated, service_role;
revoke execute on function public.renew_appointment_sms_consent(uuid, uuid, text, text, jsonb, text[], uuid, text, text, text, uuid)
  from public, anon, authenticated, service_role;

drop trigger if exists invalidate_sms_renewal_on_contact_change on public.clients;

do $$
declare
  v_role text;
begin
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    if has_function_privilege(v_role, 'public.sms_renewal_context(uuid, uuid, text, text, jsonb, text[])', 'execute')
       or has_function_privilege(v_role, 'public.renew_appointment_sms_consent(uuid, uuid, text, text, jsonb, text[], uuid, text, text, text, uuid)', 'execute') then
      raise exception 'renewal is still open to %: nothing was changed', v_role using errcode = 'check_violation';
    end if;
  end loop;
  if not exists (select 1 from pg_catalog.pg_trigger t
                  where t.tgrelid = 'public.clients'::regclass and t.tgname = 'sms_end_client_consent' and t.tgenabled = 'O') then
    raise exception 'the 0409 trigger that ends an agreement on a number change is missing: nothing was changed' using errcode = 'check_violation';
  end if;
end $$;

commit;
