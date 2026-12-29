-- ORDER: apply this BEFORE the application change ships
-- The app supplies one request id per reservation. A different selection
-- may replace the hold, but a delayed replay must never replace it back.
begin;
set local lock_timeout = '5s';

alter table public.public_booking_holds add column request_id uuid;
create unique index public_booking_holds_request_once on public.public_booking_holds
  (studio_id, client_id, request_id) where request_id is not null;

create function public.hold_portal_slot_once(
  p_studio_id uuid, p_client_id uuid, p_service_id uuid, p_starts_at timestamptz, p_request_id uuid
) returns table(result text, hold_id uuid, starts_at timestamptz, ends_at timestamptz, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  prior public.public_booking_holds%rowtype;
  issued record;
begin
  if p_request_id is null then raise exception 'Missing request' using errcode = '23514'; end if;
  -- Same first lock as 0470. The original command still owns every slot check.
  perform 1 from public.studios s where s.id = p_studio_id for update;
  select h.* into prior from public.public_booking_holds h
    where h.studio_id = p_studio_id and h.client_id = p_client_id and h.request_id = p_request_id
    for update;
  if found then
    if prior.service_id is distinct from p_service_id or prior.starts_at is distinct from p_starts_at then
      raise exception 'Request already used' using errcode = 'HN409';
    end if;
    if prior.released_at is not null or prior.consumed_at is not null or prior.expires_at <= clock_timestamp() then
      return query select 'slot_held'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz;
      return;
    end if;
    return query select 'created'::text, prior.id, prior.starts_at, prior.ends_at, prior.expires_at;
    return;
  end if;
  select * into strict issued from public.create_public_booking_hold(
    p_studio_id, p_client_id, p_service_id, p_starts_at, null
  );
  if issued.result = 'created' then
    update public.public_booking_holds h set request_id = p_request_id
      where h.id = issued.hold_id and h.client_id = p_client_id and h.studio_id = p_studio_id;
    if not found then raise exception 'Hold not saved'; end if;
  end if;
  return query select issued.result, issued.hold_id, issued.starts_at, issued.ends_at, issued.expires_at;
end;
$$;
revoke all on function public.hold_portal_slot_once(uuid,uuid,uuid,timestamptz,uuid) from public, anon, authenticated, service_role;
grant execute on function public.hold_portal_slot_once(uuid,uuid,uuid,timestamptz,uuid) to service_role;
commit;
