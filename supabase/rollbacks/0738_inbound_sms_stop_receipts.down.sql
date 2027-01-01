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
  if exists (select 1 from public.sms_stop_holds where proof_digest is not null or proof_key_id is not null or proof_phone_digest is not null) then
    raise exception '0738: proof still in use, leave the signed retry command installed' using errcode = '55000';
  end if;
end;
$$;
-- Restore the exact 0730 reader before removing the additive columns.
do $reader$
declare
  v_reader constant regprocedure := 'public.sms_send_permission_facts(uuid,text,timestamptz,jsonb,text[])'::regprocedure;
  v_definition text;
begin
  select pg_catalog.pg_get_functiondef(p.oid) into v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_reader and pg_catalog.md5(p.prosrc) = 'fddd33fcf8d2a6184c1606361258cd1f'
     and p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=pg_catalog, pg_temp']
     and pg_catalog.has_function_privilege('service_role', p.oid, 'execute')
     and not exists (
       select 1 from pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
        where a.grantee not in (p.proowner, 'service_role'::pg_catalog.regrole) and a.privilege_type = 'EXECUTE'
     );
  if v_definition is null then
    raise exception '0738: unexpected permission reader or privileges' using errcode = '23514';
  end if;
  v_definition := pg_catalog.replace(v_definition,
    $before$if p_phone_hashes is null and (
      exists (select 1 from public.sms_keyword_events g where g.phone_hash is not null)
      or exists (select 1 from public.sms_stop_holds hd
                  where hd.proof_phone_digest is not null
                    and not exists (select 1 from public.sms_keyword_events k where k.kind = 'stop' and k.message_sid = hd.message_sid))
    ) then$before$,
    $after$if p_phone_hashes is null and exists (select 1 from public.sms_keyword_events g where g.phone_hash is not null) then$after$);
  v_definition := pg_catalog.replace(v_definition,
    $before$'keyring_gap', coalesce(p_phone_hashes is not null and (
      p_key_ids is null
      or exists (select 1 from public.sms_stop_holds hd
                  where hd.proof_phone_digest is not null
                    and not exists (select 1 from public.sms_keyword_events k where k.kind = 'stop' and k.message_sid = hd.message_sid)
                    and (pg_catalog.array_position(p_key_ids, hd.proof_key_id) is null
                      or (select count(*) from h where h.h_key_id = hd.proof_key_id) <> 1))$before$,
    $after$'keyring_gap', coalesce(p_phone_hashes is not null and (
      p_key_ids is null$after$);
  v_definition := pg_catalog.replace(v_definition,
    $before$and (public.sms_normalized_phone(coalesce(c.phone, w.phone)) = v.phone
                  or exists (select 1 from h
                              where h.h_key_id = hd.proof_key_id
                                and hd.proof_phone_digest = pg_catalog.sha256(
                                  pg_catalog.convert_to('hone:sms-held-phone:v1:' || hd.message_sid, 'UTF8') || h.h_hash)))$before$,
    $after$and public.sms_normalized_phone(coalesce(c.phone, w.phone)) = v.phone$after$);
  execute v_definition;
  if not exists (select 1 from pg_catalog.pg_proc p where p.oid = v_reader
                 and pg_catalog.md5(p.prosrc) = '13dca735ed786fbdee4931806470f878') then
    raise exception '0738: permission reader replacement differs from the reviewed definition' using errcode = '23514';
  end if;
end;
$reader$;
drop trigger sms_keyword_events_carry_held_stop on public.sms_keyword_events;
drop function public.carry_held_sms_stop();
drop function public.record_signed_sms_keyword(text, text, text, text, text, text, boolean, jsonb, text, text[]);
drop function public.sms_stop_hold_proof(text, bytea, jsonb, timestamptz, uuid, uuid);
drop function public.record_sms_keyword(text, text, text, text, jsonb, text, text[]);
alter function public.record_sms_keyword_0423(text, text, text, text, jsonb, text, text[]) rename to record_sms_keyword;
revoke all on function public.record_sms_keyword(text, text, text, text, jsonb, text, text[]) from public, anon, authenticated, service_role;
grant execute on function public.record_sms_keyword(text, text, text, text, jsonb, text, text[]) to service_role;
alter table public.sms_stop_holds drop constraint sms_stop_hold_proof_shape,
  drop column proof_digest, drop column proof_key_id, drop column proof_phone_digest;
commit;
