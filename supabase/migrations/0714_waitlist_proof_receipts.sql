-- ORDER: apply this BEFORE the application change ships
-- Request IDs identify one click on one invitation. A new click may replace
-- a lost code, including after a worker exits between issue and delivery.
begin;
set local lock_timeout = '5s';

create schema waitlist_proof_internal;
revoke all on schema waitlist_proof_internal from public, anon, authenticated, service_role;
create table waitlist_proof_internal.receipts (
  invitation_id uuid not null references public.new_client_waitlist_invitations(id) on delete cascade,
  request_id uuid not null,
  challenge_id uuid not null,
  ttl_minutes integer not null,
  issued_at timestamptz not null,
  primary key (invitation_id, request_id)
);
alter table waitlist_proof_internal.receipts enable row level security;
revoke all on table waitlist_proof_internal.receipts from public, anon, authenticated, service_role;

-- Security: only the service role can invoke this wrapper after the request
-- gates. The 0192 authority still owns issuance and consumes each proof once.
-- A receipt never contains the token, code, capability or recipient address.
create function public.begin_waitlist_invitation_proof_once(
  p_raw_token text, p_ttl_minutes integer, p_request_id uuid
) returns table (
  result text, raw_challenge text, delivery_contact text, expires_at timestamptz,
  challenge_id uuid, issued_at timestamptz
)
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_inv public.new_client_waitlist_invitations%rowtype;
  v_receipt waitlist_proof_internal.receipts%rowtype;
  v_key uuid := coalesce(p_request_id, '00000000-0000-0000-0000-000000000000'::uuid);
  v_now timestamptz;
  v_new record;
begin
  if p_raw_token is null or p_raw_token !~ '^[a-f0-9]{64}$'
     or p_ttl_minutes is null or p_ttl_minutes not between 1 and 60
     or p_request_id = '00000000-0000-0000-0000-000000000000'::uuid then
    result := 'invalid_input'; return next; return;
  end if;
  select i.* into v_inv from public.new_client_waitlist_invitations i
    where i.token_hash = encode(extensions.digest(p_raw_token, 'sha256'), 'hex')
    for update;
  if not found then result := 'invalid_token'; return next; return; end if;
  v_now := clock_timestamp();
  if v_inv.redeemed_at is not null or v_inv.expired_at is not null
     or v_inv.released_at is not null or v_inv.declined_at is not null or v_inv.expires_at <= v_now then
    result := 'not_live'; return next; return;
  end if;

  select r.* into v_receipt from waitlist_proof_internal.receipts r
    where r.invitation_id = v_inv.id and r.request_id = v_key;
  -- Older forms have no nonce. Coalesce only rapid retries of an outstanding
  -- challenge so an explicit resend and a new verification can still work.
  if found and (p_request_id is not null or
      (v_receipt.challenge_id = v_inv.proof_challenge_id and v_receipt.issued_at > v_now - interval '10 seconds')) then
    if v_receipt.ttl_minutes <> p_ttl_minutes then
      result := 'invalid_input';
    elsif v_receipt.challenge_id = v_inv.proof_challenge_id and v_inv.proof_challenge_expires_at > v_now then
      result := 'challenge_pending';
      expires_at := v_inv.proof_challenge_expires_at;
    else
      -- A stale replay must never invalidate a newer challenge or capability.
      result := 'superseded';
    end if;
    return next; return;
  end if;

  select b.* into v_new from public.begin_waitlist_invitation_proof(p_raw_token, p_ttl_minutes) b;
  if v_new.result = 'challenge_issued' then
    insert into waitlist_proof_internal.receipts as r
      (invitation_id, request_id, challenge_id, ttl_minutes, issued_at)
      values (v_inv.id, v_key, v_new.challenge_id, p_ttl_minutes, v_new.issued_at)
      on conflict (invitation_id, request_id) do update set
        challenge_id = excluded.challenge_id, ttl_minutes = excluded.ttl_minutes, issued_at = excluded.issued_at;
  end if;
  return query select v_new.result, v_new.raw_challenge, v_new.delivery_contact,
                      v_new.expires_at, v_new.challenge_id, v_new.issued_at;
end;
$$;
revoke all on function public.begin_waitlist_invitation_proof_once(text, integer, uuid) from public, anon, authenticated, service_role;
grant execute on function public.begin_waitlist_invitation_proof_once(text, integer, uuid) to service_role;
commit;
