-- Rollback of 0536: restore the paid signup claims' account read without the verified-identity check.
begin;
set local lock_timeout = '5s';

do $migration$
declare
  v_function regprocedure;
  v_definition text;
  v_anchor constant text := $a$select email into verified_email from auth.users where id=p_user and email_confirmed_at is not null for update;$a$;
  v_guard constant text := $g$select u.email into verified_email from auth.users u where u.id=p_user and u.email_confirmed_at is not null
    and (exists (select 1 from auth.identities i where i.user_id = u.id
        and lower(i.identity_data->>'email') = lower(u.email) and i.identity_data->>'email_verified' = 'true')
      or exists (select 1 from auth.sessions s join auth.mfa_amr_claims c on c.session_id = s.id where s.user_id = u.id
        and c.authentication_method in ('otp', 'magiclink', 'oauth', 'invite', 'email/signup', 'recovery', 'email_change')))
    for update of u;$g$;
begin
  foreach v_function in array array[
    to_regprocedure('public.claim_hone_signup(uuid,text,text,text,text)'),
    to_regprocedure('public.claim_hone_another_studio(uuid,text,uuid,text,text,text)')
  ] loop
    select pg_get_functiondef(p.oid) into v_definition from pg_proc p where p.oid = v_function and p.prosecdef;
    if v_definition is null or length(v_definition) - length(replace(v_definition, v_guard, '')) <> length(v_guard) then
      raise exception '0536 rollback: % is not 0536''s', coalesce(v_function::text, 'a claim function') using errcode = '23514';
    end if;
    execute replace(v_definition, v_guard, v_anchor);
  end loop;
end;
$migration$;

commit;
