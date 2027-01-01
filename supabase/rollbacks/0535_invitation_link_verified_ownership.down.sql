-- Rollback of 0535: restore the invitation link authority without the verified-ownership check.
begin;
set local lock_timeout = '5s';

do $migration$
declare
  v_function regprocedure := to_regprocedure('public.link_invited_membership(uuid,text,public.pending_invitations,text,timestamptz,text,timestamptz,text)');
  v_definition text;
  v_start int;
  v_end int;
  v_open constant text := E'\nbegin\n  perform 1\n  from auth.users u\n  where u.id = p_uid';
  v_close constant text := E'  if p_invite.role = ''receptionist'' then';
begin
  select pg_get_functiondef(p.oid) into v_definition from pg_proc p where p.oid = v_function and p.prosecdef;
  v_start := strpos(v_definition, v_open);
  v_end := strpos(v_definition, v_close);
  if v_definition is null or v_start = 0 or v_end <= v_start
     or strpos(v_definition, 'email_verified') = 0 then
    raise exception '0535 rollback: expected 0535''s invitation authority' using errcode = '23514';
  end if;
  execute substr(v_definition, 1, v_start - 1) || E'\nbegin\n' || substr(v_definition, v_end);
end;
$migration$;

commit;
