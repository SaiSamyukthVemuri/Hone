-- 0439 (HON-170): an invitation's decline is WRITE-ONCE at the database.
--
-- Operator decision (Linear HON-170): once `declined_at` is set it can never be
-- changed or cleared, by any role, service_role included. 0200 deliberately left
-- `declined_at` out of the write-once terminal arm and named it a separate
-- decision; this is that decision.
--
-- LEGITIMATE WRITES ARE NULL -> TIMESTAMP, ONCE. The three writers are
-- decline_new_client_waitlist_invitation (0192),
-- decline_waitlist_invitation_times_unsuitable (0319) and
-- decline_waitlist_invitation_with_answers (0325). Each locks the row and
-- returns 'not_live' when declined_at is already set, before its UPDATE, so none
-- of them ever rewrites a set value. Replace (0364), release, redeem and expiry
-- only read declined_at.
--
-- MECHANISM: the same forward redefinition 0192 and 0200 used on 0188's guard.
-- 0200's body is carried through UNCHANGED and ONE arm is added. A BEFORE UPDATE
-- row trigger fires for every role, so service_role, the table owner and every
-- SECURITY DEFINER command are held to it. No new function or trigger is
-- created: `create or replace` keeps the function's existing ACL (granted to
-- nobody since 0188), and the revoke is restated below by name.
--
-- `is distinct from` lets an UPDATE that leaves declined_at untouched through,
-- so other columns on a declined row are unaffected.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.new_client_waitlist_invitations') is null
     or to_regprocedure('public.new_client_waitlist_invitations_append_only()') is null
     or not exists (select 1 from pg_trigger
                     where tgrelid = 'public.new_client_waitlist_invitations'::regclass
                       and tgname = 'new_client_waitlist_invitations_append_only'
                       and not tgisinternal) then
    raise exception '0439: the invitation table or its append-only guard is missing' using errcode = 'check_violation';
  end if;
end;
$$;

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

  -- 0439 (HON-170). A decline is recorded once: it may be set from NULL and is
  -- never changed or cleared after, by any role.
  if old.declined_at is not null
     and new.declined_at is distinct from old.declined_at then
    raise exception
      'new_client_waitlist_invitations: a decline is recorded once and cannot be changed or cleared'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

revoke all privileges on function public.new_client_waitlist_invitations_append_only()
  from public, anon, authenticated, service_role;

commit;
