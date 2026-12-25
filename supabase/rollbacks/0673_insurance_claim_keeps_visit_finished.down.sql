-- Undo 0673. No record changes. A finished visit with a claim can be set back again. Undo this before 0672 and 0671.
begin;
set local lock_timeout = '5s';
drop trigger insurance_claims_finished on public.insurance_claims;
drop function public.insurance_claim_visit_finished();
do $$
declare v_def text; v_new constant text := E'\n  return null;\nend;';
  v_old constant text := E'\n  -- 0673: any claim for the visit, also a closed one, because it can be opened again.\n  if exists (select 1 from public.insurance_claims c where c.appointment_id = p_appointment_id and c.studio_id = p_studio_id) then\n    return ''insurance_claim'';\n  end if;\n\n  return null;\nend;';
begin
  v_def := pg_get_functiondef('public.appointment_has_blocking_dependents(uuid,uuid)'::regprocedure);
  if length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) then
    raise exception '0673 down: appointment_has_blocking_dependents is not the version 0673 left' using errcode = 'check_violation';
  end if;
  execute replace(v_def, v_old, v_new);
end;
$$;
comment on function public.appointment_has_blocking_dependents(uuid, uuid) is
  'Returns the first blocking-dependent class preventing safe outcome reversal (rescheduled, linked_session, payment_state, manual_fee, postcare_sent, postcare_in_flight), or NULL. 0400 counts split-payment records (a live bill, a visit-ledger payment, a card attempt made for a bill) under payment_state. Order is fixed so the code is deterministic when several apply. Service-role only.';
commit;
