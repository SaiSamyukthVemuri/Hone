-- Reverts 0439: restores the 0200 append-only guard byte-for-byte, so a set
-- declined_at is again rewritable by a direct UPDATE. No data changes.
begin;
set local lock_timeout = '5s';

create or replace function public.new_client_waitlist_invitations_append_only()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.id is distinct from old.id
     or new.studio_id is distinct from old.studio_id
     or new.entry_id is distinct from old.entry_id
     or new.token_hash is distinct from old.token_hash
     or new.issued_at is distinct from old.issued_at
     or new.expires_at is distinct from old.expires_at
     or new.issued_by_practitioner_id is distinct from old.issued_by_practitioner_id then
    raise exception
      'new_client_waitlist_invitations: identity, tenancy, token and validity window are immutable; there is no renewal or extension'
      using errcode = 'check_violation';
  end if;

  -- The round may be set ONCE, at issuance, and never changed or cleared after.
  if old.admission_round_id is not null
     and new.admission_round_id is distinct from old.admission_round_id then
    raise exception
      'new_client_waitlist_invitations: the admission round that authorised an invitation is immutable'
      using errcode = 'check_violation';
  end if;

  if (old.redeemed_at is not null and new.redeemed_at is distinct from old.redeemed_at)
     or (old.expired_at is not null and new.expired_at is distinct from old.expired_at)
     or (old.released_at is not null and new.released_at is distinct from old.released_at) then
    raise exception
      'new_client_waitlist_invitations: a terminal outcome is recorded once and cannot be rewritten'
      using errcode = 'check_violation';
  end if;

  -- 0200. The operator close is evidence of a single act by a single
  -- practitioner, and is recorded once.
  if (old.closed_at is not null and new.closed_at is distinct from old.closed_at)
     or (old.closed_by_practitioner_id is not null
         and new.closed_by_practitioner_id is distinct from old.closed_by_practitioner_id) then
    raise exception
      'new_client_waitlist_invitations: an operator close is recorded once and cannot be rewritten'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

revoke all privileges on function public.new_client_waitlist_invitations_append_only()
  from public, anon, authenticated, service_role;

commit;
