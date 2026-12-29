-- ORDER: apply this BEFORE the application change ships
-- The admin console reads operator_received_at and calls review_platform_lead_alert.
begin;
set local lock_timeout = '5s';

alter table public.platform_lead_alerts
  add column operator_received_at timestamptz,
  add constraint platform_lead_alerts_operator_receipt_ck
    check (operator_received_at is null or (status = 'accepted' and accepted_at = operator_received_at));

-- Security: only the service client after isAdmin. The signed-in operator supplies
-- the decision. The actor comes from the session, never from a submitted field.
create function public.review_platform_lead_alert(
  p_alert_id uuid, p_generation integer, p_decision text, p_actor_user_id uuid
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_alert record;
  v_uncertain boolean;
  v_result text;
  v_now timestamptz;
begin
  if p_alert_id is null or p_actor_user_id is null or p_generation is null
     or p_generation < 1 or p_decision is null
     or p_decision not in ('retry', 'received', 'verified_unsent') then
    return 'invalid_input';
  end if;

  select status, send_generation, attempt_count, last_error_code, last_provider_error
    into v_alert from public.platform_lead_alerts where id = p_alert_id for update;
  if not found then return 'not_found'; end if;
  if v_alert.send_generation <> p_generation then return 'stale_generation'; end if;
  if v_alert.status <> 'failed' then return 'not_failed'; end if;

  -- Older senders classified a late refusal or key conflict as definitely unsent.
  v_uncertain := not coalesce(
    v_alert.last_provider_error is distinct from 'invalid_idempotent_request'
    and ((v_alert.last_error_code = 'expired' and v_alert.attempt_count = 0)
         or (v_alert.last_error_code in ('provider_rejected', 'render_failed', 'recipient_changed')
             and v_alert.attempt_count <= 1)),
    false
  );
  if v_uncertain and p_decision = 'retry' then return 'possible_duplicate'; end if;
  if not v_uncertain and p_decision <> 'retry' then return 'invalid_input'; end if;

  if p_decision = 'received' then
    v_now := clock_timestamp();
    update public.platform_lead_alerts
       set status = 'accepted', accepted_at = v_now, operator_received_at = v_now,
           failed_at = null, last_error_code = null, last_error_at = null, last_provider_error = null
     where id = p_alert_id;
    v_result := 'received';
  else
    v_result := public.requeue_platform_lead_alert(p_alert_id, p_decision = 'verified_unsent');
    if v_result is distinct from 'requeued' then return v_result; end if;
  end if;

  insert into public.admin_action_events
    (actor_user_id, actor_role, target_type, target_id, action, outcome, source, metadata)
  values (
    p_actor_user_id, 'admin', 'platform_lead_alert', p_alert_id::text,
    case when v_result = 'received' then 'platform_lead_alert_received' else 'platform_lead_alert_retried' end,
    'succeeded', 'admin',
    jsonb_build_object('generation', p_generation, 'decision', p_decision, 'result', v_result,
                       'last_error_code', v_alert.last_error_code, 'attempts', v_alert.attempt_count)
  );
  return v_result;
end;
$$;

revoke execute on function public.review_platform_lead_alert(uuid, integer, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.review_platform_lead_alert(uuid, integer, text, uuid) to service_role;
commit;
