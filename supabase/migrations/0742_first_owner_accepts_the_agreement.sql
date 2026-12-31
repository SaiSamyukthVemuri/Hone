-- ORDER: apply this BEFORE the application change ships
-- 0742: a first owner joins a studio with an open agreement only by accepting that agreement.
-- 0600 refuses an owner invitation while the agreement is still 'sent' (HN010 agreement_required). 0633 lets it pass when the
-- studio already has an active owner. link_invited_membership adds the new owner BEFORE it marks the invitation accepted, so
-- that trigger always found an active owner, the new one, and the first owner joined without the agreement.
-- The same question is now asked in link_invited_membership before it writes a practitioner. The trigger stays.
-- A studio without an open agreement, a studio that pays Hone, a second owner, a practitioner and Front Desk are as before.
-- One function body changes. Signature, owner, grants, search path and every other attribute stay, and no table or row changes.
-- It stops when the function is not the text of 0535.
-- Rollback: supabase/rollbacks/0742_first_owner_accepts_the_agreement.down.sql
-- Proved in tests/db/studio-agreement-rules-0600.db.test.ts.
begin;
set local lock_timeout = '5s';

do $migration$
declare
  v_function constant regprocedure := to_regprocedure(
    'public.link_invited_membership(uuid,text,public.pending_invitations,text,timestamptz,text,timestamptz,text)');
  v_before pg_catalog.pg_proc%rowtype;
  v_after pg_catalog.pg_proc%rowtype;
  v_old constant text := $old$
  -- The caller's own row in the target studio (any active state).
$old$;
  v_new constant text := $new$
  if p_invite.role = 'owner' and exists (select 1 from public.hone_studio_agreements a where a.studio_id = p_invite.studio_id and a.state = 'sent')
     and not public.hone_studio_pays(p_invite.studio_id)
     and not exists (select 1 from public.practitioners p where p.studio_id = p_invite.studio_id and p.role = 'owner' and p.active) then
    raise exception using errcode = 'HN010', message = 'agreement_required';
  end if;

  -- The caller's own row in the target studio (any active state).
$new$;
begin
  if to_regclass('public.hone_studio_agreements') is null or to_regprocedure('public.hone_studio_pays(uuid)') is null then
    raise exception '0742 needs 0599 and 0600' using errcode = '23514';
  end if;
  select * into v_before from pg_catalog.pg_proc where oid = v_function;
  if md5(v_before.prosrc) is distinct from '795a07bad700eb275f8e083abbc6074d' then
    raise exception '0742: link_invited_membership is not the text this file expects to find' using errcode = '23514';
  end if;
  execute replace(pg_get_functiondef(v_function), v_old, v_new);
  select * into v_after from pg_catalog.pg_proc where oid = v_function;
  if md5(v_after.prosrc) is distinct from 'dde8317ac9928974307eb99d08492b56'
     or to_jsonb(v_after) - 'prosrc' is distinct from to_jsonb(v_before) - 'prosrc' then
    raise exception '0742: link_invited_membership did not become the reviewed text' using errcode = '23514';
  end if;
end;
$migration$;

commit;
