-- ORDER: apply this BEFORE the application change ships
-- 0673: INSURANCE, step 4: a claim stands only on a finished visit
--
-- HON-64. Needs 0671 and 0400. Changes no table and no stored row.
--
-- An owner can set a finished visit back to booked for 72 hours. A chart, a bill, a payment, a fee or aftercare stops that. A claim
-- did not, so a visit finished without a chart could go back with its claim, and moving it left the claim on a cancelled visit.
--
--   appointment_has_blocking_dependents  also answers insurance_claim, after every reason it already gave. A closed claim counts,
--                                        because it can be opened again
--   insurance_claim_visit_finished       a new claim waits for a change of the visit under way, then is refused unless the visit is
--                                        still finished. insurance_prepare_claim answers invalid
begin;
set local lock_timeout = '5s';

do $$
declare v_def text; v_old constant text := E'\n  return null;\nend;';
  v_new constant text := E'\n  -- 0673: any claim for the visit, also a closed one, because it can be opened again.\n  if exists (select 1 from public.insurance_claims c where c.appointment_id = p_appointment_id and c.studio_id = p_studio_id) then\n    return ''insurance_claim'';\n  end if;\n\n  return null;\nend;';
begin
  v_def := pg_get_functiondef('public.appointment_has_blocking_dependents(uuid,uuid)'::regprocedure);
  if length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) or position('insurance_claim' in v_def) > 0 then
    raise exception '0673: appointment_has_blocking_dependents is not the version this file was written for' using errcode = 'check_violation';
  end if;
  execute replace(v_def, v_old, v_new);
end;
$$;
comment on function public.appointment_has_blocking_dependents(uuid, uuid) is
  'Returns the first blocking-dependent class preventing safe outcome reversal (rescheduled, linked_session, payment_state, manual_fee, postcare_sent, postcare_in_flight, insurance_claim), or NULL. 0400 counts split-payment records (a live bill, a visit-ledger payment, a card attempt made for a bill) under payment_state. Order is fixed so the code is deterministic when several apply. Service-role only.';

create function public.insurance_claim_visit_finished() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$
begin
  perform 1 from public.appointments a where a.id = new.appointment_id and a.studio_id = new.studio_id and a.status = 'completed' for share;
  if not found then
    raise exception 'a claim needs a finished visit' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke execute on function public.insurance_claim_visit_finished() from public, anon, authenticated, service_role;
create trigger insurance_claims_finished before insert on public.insurance_claims for each row execute function public.insurance_claim_visit_finished();

commit;
