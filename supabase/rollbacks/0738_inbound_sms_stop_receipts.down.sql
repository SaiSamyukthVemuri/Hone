-- 0738. Private rollback after the signed writer has drained and the prior app is restored.
-- A pending or completed proof is immutable. Keep this additive version until normal erasure.
begin;
set local lock_timeout = '5s';
lock table public.sms_stop_holds in access exclusive mode;
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = pg_catalog.to_regprocedure('public.record_sms_keyword_0423(text,text,text,text,jsonb,text,text[])')
       and pg_catalog.md5(p.prosrc) = 'd943bacbcc6b230d01fd00b4964b3a27'
       and p.prosecdef and p.proconfig = array['search_path=pg_catalog, pg_temp']
       and not exists (
         select 1 from pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
          where a.grantee <> p.proowner and a.privilege_type = 'EXECUTE'
       )
  ) then
    raise exception '0738: cannot restore an unexpected 0423 writer' using errcode = '23514';
  end if;
  if exists (select 1 from public.sms_stop_holds where proof_digest is not null or proof_key_id is not null) then
    raise exception '0738: proof still in use, leave the signed retry command installed' using errcode = '55000';
  end if;
end;
$$;
drop function public.record_signed_sms_keyword(text, text, text, text, text, text, boolean, jsonb, text, text[]);
drop function public.sms_stop_hold_proof(text, bytea, jsonb, timestamptz, uuid, uuid);
drop function public.record_sms_keyword(text, text, text, text, jsonb, text, text[]);
alter function public.record_sms_keyword_0423(text, text, text, text, jsonb, text, text[]) rename to record_sms_keyword;
revoke all on function public.record_sms_keyword(text, text, text, text, jsonb, text, text[]) from public, anon, authenticated, service_role;
grant execute on function public.record_sms_keyword(text, text, text, text, jsonb, text, text[]) to service_role;
alter table public.sms_stop_holds drop constraint sms_stop_hold_proof_shape,
  drop column proof_digest, drop column proof_key_id;
commit;
