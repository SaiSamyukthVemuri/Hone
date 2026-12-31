-- The way back of 0742: the text of 0535 for link_invited_membership. A first owner can join a studio with an open agreement without accepting it again.
-- No table or row changes.
begin;
set local lock_timeout = '5s';

do $migration$
declare
  v_function constant regprocedure := to_regprocedure(
    'public.link_invited_membership(uuid,text,public.pending_invitations,text,timestamptz,text,timestamptz,text)');
  v_before pg_catalog.pg_proc%rowtype;
  v_after pg_catalog.pg_proc%rowtype;
  v_new constant text := $new$
  -- The caller's own row in the target studio (any active state).
$new$;
  v_old constant text := $old$
  if p_invite.role = 'owner' and exists (select 1 from public.hone_studio_agreements a where a.studio_id = p_invite.studio_id and a.state = 'sent')
     and not public.hone_studio_pays(p_invite.studio_id)
     and not exists (select 1 from public.practitioners p where p.studio_id = p_invite.studio_id and p.role = 'owner' and p.active) then
    raise exception using errcode = 'HN010', message = 'agreement_required';
  end if;

  -- The caller's own row in the target studio (any active state).
$old$;
begin
  select * into v_before from pg_catalog.pg_proc where oid = v_function;
  if md5(v_before.prosrc) is distinct from 'dde8317ac9928974307eb99d08492b56' then
    raise exception '0742 rollback: link_invited_membership is not the text this file expects to find' using errcode = '23514';
  end if;
  execute replace(pg_get_functiondef(v_function), v_old, v_new);
  select * into v_after from pg_catalog.pg_proc where oid = v_function;
  if md5(v_after.prosrc) is distinct from '795a07bad700eb275f8e083abbc6074d'
     or to_jsonb(v_after) - 'prosrc' is distinct from to_jsonb(v_before) - 'prosrc' then
    raise exception '0742 rollback: link_invited_membership did not return to the text of 0535' using errcode = '23514';
  end if;
end;
$migration$;

commit;
