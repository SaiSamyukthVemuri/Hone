-- 0536 (QA-P10-01 self-serve, Sam 17 Dec 2026): a paid signup or another-studio claim starts only for an account that
-- proves it owns its email: confirmed AND an auth identity for that email marked email_verified, or a sign-in session
-- that proved the inbox (GoTrue's admin createUser never marks the identity verified). A password is not
-- refused, so a verified owner still starts another studio. Only the account read in claim_hone_signup and
-- claim_hone_another_studio changes; each body is otherwise exactly its current one (0481 and 0444). Ported from the
-- reviewed private candidate (0483), with its password refusal replaced by the verified-identity check.
-- ORDER: apply this BEFORE the application change ships
-- Proved in tests/db/signup-guards-0535-0536.db.test.ts. HELD for Sam, never applied hosted.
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
    if v_definition is null or length(v_definition) - length(replace(v_definition, v_anchor, '')) <> length(v_anchor) then
      raise exception '0536: % differs from the reviewed implementation', coalesce(v_function::text, 'a claim function')
        using errcode = '23514';
    end if;
    execute replace(v_definition, v_anchor, v_guard);
  end loop;
end;
$migration$;

commit;
