-- 0738. HON-257. A signed STOP and its row stamps commit together, including on a failed ledger write.
-- ORDER: apply this BEFORE the application change ships
-- Private proposal after 0737. No backfill. Receipts and unlinked stamps retain their existing meaning.
begin;
set local lock_timeout = '5s';

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = pg_catalog.to_regprocedure('public.sms_carry_shared_stops(uuid)')
       and pg_catalog.md5(p.prosrc) = 'e5c30325aeecd36ee67dce6caaf1875a'
  ) then
    raise exception '0738: expected the 0737 shared STOP carry' using errcode = '23514';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = pg_catalog.to_regprocedure('public.record_sms_keyword(text,text,text,text,jsonb,text,text[])')
       and pg_catalog.md5(p.prosrc) = 'd943bacbcc6b230d01fd00b4964b3a27'
       and p.prosecdef and p.proconfig = array['search_path=pg_catalog, pg_temp']
       and pg_catalog.has_function_privilege('service_role', p.oid, 'execute')
       and not exists (
         select 1 from pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
          where a.grantee not in (p.proowner, 'service_role'::pg_catalog.regrole) and a.privilege_type = 'EXECUTE'
       )
  ) then
    raise exception '0738: unexpected 0423 keyword command or privileges' using errcode = '23514';
  end if;
end;
$$;

alter table public.sms_stop_holds
  add column proof_key_id text,
  add column proof_digest bytea,
  add column proof_phone_digest bytea,
  add constraint sms_stop_hold_proof_shape check (
    (proof_digest is null and proof_key_id is null and proof_phone_digest is null) or
    (proof_digest is not null and proof_key_id is not null and message_sid is not null
     and proof_phone_digest is not null and octet_length(proof_phone_digest) = 32
     and octet_length(proof_digest) = 32 and proof_key_id ~ '^[a-z0-9_-]{1,32}$')
  );
comment on column public.sms_stop_holds.proof_key_id is
  '0423 key identifier used for a failed signed STOP. Retain the corresponding read key until the message is resolved.';
comment on column public.sms_stop_holds.proof_digest is
  'Retry evidence for the original message, assignment and held rows. Goes with the held subject on erasure. Never an opt-in.';
comment on column public.sms_stop_holds.proof_phone_digest is
  'SID-bound digest of the 0423 phone HMAC. An unresolved hold still blocks the original phone if the last held contact changes number. Erased with its subject.';

-- A contact edit must not move an unresolved STOP away from the original phone.
-- Retain the current-row protection too. The extra match only suppresses, never
-- explains a stamp or authorizes a retry. Require the original key until repair.
do $reader$
declare
  v_reader constant regprocedure := 'public.sms_send_permission_facts(uuid,text,timestamptz,jsonb,text[])'::regprocedure;
  v_definition text;
begin
  select pg_catalog.pg_get_functiondef(p.oid) into v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_reader and pg_catalog.md5(p.prosrc) = '13dca735ed786fbdee4931806470f878'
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
    $before$if p_phone_hashes is null and exists (select 1 from public.sms_keyword_events g where g.phone_hash is not null) then$before$,
    $after$if p_phone_hashes is null and (
      exists (select 1 from public.sms_keyword_events g where g.phone_hash is not null)
      or exists (select 1 from public.sms_stop_holds hd
                  where hd.proof_phone_digest is not null
                    and not exists (select 1 from public.sms_keyword_events k where k.kind = 'stop' and k.message_sid = hd.message_sid))
    ) then$after$);
  v_definition := pg_catalog.replace(v_definition,
    $before$'keyring_gap', coalesce(p_phone_hashes is not null and (
      p_key_ids is null$before$,
    $after$'keyring_gap', coalesce(p_phone_hashes is not null and (
      p_key_ids is null
      or exists (select 1 from public.sms_stop_holds hd
                  where hd.proof_phone_digest is not null
                    and not exists (select 1 from public.sms_keyword_events k where k.kind = 'stop' and k.message_sid = hd.message_sid)
                    and (pg_catalog.array_position(p_key_ids, hd.proof_key_id) is null
                      or (select count(*) from h where h.h_key_id = hd.proof_key_id) <> 1))$after$);
  v_definition := pg_catalog.replace(v_definition,
    $before$and public.sms_normalized_phone(coalesce(c.phone, w.phone)) = v.phone$before$,
    $after$and (public.sms_normalized_phone(coalesce(c.phone, w.phone)) = v.phone
                  or exists (select 1 from h
                              where h.h_key_id = hd.proof_key_id
                                and hd.proof_phone_digest = pg_catalog.sha256(
                                  pg_catalog.convert_to('hone:sms-held-phone:v1:' || hd.message_sid, 'UTF8') || h.h_hash)))$after$);
  execute v_definition;
  if not exists (select 1 from pg_catalog.pg_proc p where p.oid = v_reader
                 and pg_catalog.md5(p.prosrc) = 'fddd33fcf8d2a6184c1606361258cd1f') then
    raise exception '0738: permission reader replacement differs from the reviewed definition' using errcode = '23514';
  end if;
end;
$reader$;

-- Keep the existing 0423 writer intact. In a mixed deployment an older process may not retire a
-- 0738 hold simply by replaying its MessageSid. Both entry points serialize on that id first.
alter function public.record_sms_keyword(text, text, text, text, jsonb, text, text[]) rename to record_sms_keyword_0423;
revoke all on function public.record_sms_keyword_0423(text, text, text, text, jsonb, text, text[]) from public, anon, authenticated, service_role;
create function public.record_sms_keyword(
  p_sender text, p_phone text, p_kind text, p_message_sid text,
  p_phone_hashes jsonb default null, p_active_key_id text default null, p_key_ids text[] default null
) returns text language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if nullif(p_message_sid, '') is not null then
    if current_setting('transaction_isolation') <> 'read committed' then
      raise exception 'current receipt snapshot required' using errcode = '55000';
    end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('sms_signed_receipt:' || p_message_sid, 0));
    if exists (select 1 from public.sms_stop_holds h where h.message_sid = p_message_sid and h.proof_digest is not null)
       and not exists (select 1 from public.sms_keyword_events k where k.message_sid = p_message_sid and k.kind = 'stop') then
      raise exception 'signed STOP retry required' using errcode = '55000';
    end if;
  end if;
  return public.record_sms_keyword_0423(p_sender, p_phone, p_kind, p_message_sid, p_phone_hashes, p_active_key_id, p_key_ids);
end;
$$;
revoke all on function public.record_sms_keyword(text, text, text, text, jsonb, text, text[]) from public, anon, authenticated, service_role;
grant execute on function public.record_sms_keyword(text, text, text, text, jsonb, text, text[]) to service_role;

-- 0737 copies only STOPs already in the ledger. A hold names no phone, so a STOP held during a studio's move is copied here, once the
-- ledger learns its phone. The margin covers a hold written while the approval waited to read the ledger.
-- held_at is when the STOP was taken. Recovery writes the hold of an older application's STOP later, so created_at alone can be too late.
-- The ledger insert and 0737's copy exclude each other, so one of the two always sees the STOP and the move.
create function public.carry_held_sms_stop() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  insert into public.sms_keyword_events (sender_e164, phone_e164, phone_hash, hash_key_id, kind, source, message_sid, occurred_at)
  select distinct c.sender_e164, new.phone_e164, new.phone_hash, new.hash_key_id, 'stop', 'carried_from_shared', null::text, new.occurred_at
    from public.sms_shared_stop_carries c
   where c.sender_e164 <> new.sender_e164
     and c.created_at > (select min(least(h.held_at, h.created_at)) from public.sms_stop_holds h where h.message_sid = new.message_sid) - interval '5 minutes'
     and exists (select 1 from public.sms_platform_numbers n where n.phone_e164 = new.sender_e164);
  return null;
end;
$$;
revoke all on function public.carry_held_sms_stop() from public, anon, authenticated, service_role;
create trigger sms_keyword_events_carry_held_stop after insert on public.sms_keyword_events
  for each row when (new.kind = 'stop' and new.message_sid is not null and new.sender_e164 is not null)
  execute function public.carry_held_sms_stop();

-- The phone component is the application's 0423 HMAC, never a digest of a raw phone.
-- Each digest includes only its own locked row, the assignment and both original counts.
-- Even a return to the same contact after an edit cannot re-create the original tuple.
-- A rewrite or unrelated edit also fails conservatively. No sibling stores this row's identity.
create function public.sms_stop_hold_proof(
  p_sid text, p_hash bytea, p_assignment jsonb, p_at timestamptz, p_client uuid, p_entry uuid
) returns bytea language sql stable set search_path = pg_catalog, pg_temp as $$
  select pg_catalog.sha256(pg_catalog.convert_to(jsonb_build_array(
    'hone:sms-stop-hold:v1', p_sid, encode(p_hash, 'hex'), p_assignment, extract(epoch from p_at), held.subject
  )::text, 'UTF8'))
    from (
      select jsonb_build_array('client', c.id, c.studio_id, c.xmin::text, c.ctid::text,
                               extract(epoch from c.sms_opted_out_at), c.sms_opt_out_source) as subject
        from public.clients c where c.id = p_client and p_entry is null
      union all
      select jsonb_build_array('entry', e.id, e.studio_id, e.xmin::text, e.ctid::text,
                               extract(epoch from e.sms_opted_out_at), e.sms_opt_out_source)
        from public.new_client_waitlist_entries e where e.id = p_entry and p_client is null
    ) held
   where p_hash is not null and p_sid is not null and p_assignment is not null and p_at is not null;
$$;
revoke all on function public.sms_stop_hold_proof(text, bytea, jsonb, timestamptz, uuid, uuid) from public, anon, authenticated, service_role;

create function public.record_signed_sms_keyword(
  p_sender text, p_phone text, p_kind text, p_message_sid text, p_owner text, p_account_sid text,
  p_shared boolean, p_phone_hashes jsonb, p_active_key_id text, p_key_ids text[]
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_phone text := public.sms_normalized_phone(p_phone);
  v_sender text := public.sms_normalized_phone(p_sender);
  v_sid text := nullif(p_message_sid, '');
  v_assignment jsonb;
  v_assigned boolean := false;
  v_stored public.studio_sms_senders%rowtype;
  v_platform bigint;
  v_clients uuid[];
  v_entries uuid[];
  v_changed_clients uuid[] := '{}';
  v_changed_entries uuid[] := '{}';
  v_held integer := 0;
  v_phone_held boolean := false;
  v_at timestamptz;
  v_hash bytea;
  v_previous public.sms_stop_holds%rowtype;
  v_result text;
  v_audit_failed boolean := false;
begin
  if current_setting('transaction_isolation') <> 'read committed'
     or p_kind is null or p_kind not in ('start','stop','hold')
     or p_owner is null or p_owner not in ('legacy','hone') or p_shared is null
     or (p_owner = 'legacy' and p_account_sid is not null)
     or (p_owner = 'hone' and (p_account_sid is null or p_account_sid !~ '^AC[0-9A-Fa-f]{32}$'))
     or v_phone is null or (v_sid is not null and v_sid !~ '^[A-Za-z0-9]{2,64}$') then
    raise exception 'unusable signed keyword' using errcode = '22023';
  end if;
  if v_sid is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('sms_signed_receipt:' || v_sid, 0));
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('sms_keyword:' || v_phone, 0));

  if p_phone_hashes is not null and (
    p_active_key_id is null or p_key_ids is null or cardinality(p_key_ids) < 1
    or array_position(p_key_ids,null) is not null or not (p_active_key_id = any(p_key_ids))
    or (select count(*) from public.sms_phone_hash_set(p_phone_hashes)) <> cardinality(p_key_ids)
    or (select count(distinct x.h_key_id) from public.sms_phone_hash_set(p_phone_hashes) x
         where x.h_key_id = any(p_key_ids)) <> cardinality(p_key_ids)
  ) then
    raise exception 'incomplete signed keyword key set' using errcode = '22023';
  end if;

  -- A receipt consumes even an ignored START. Never re-stamp on a lost response after delivery.
  if exists (select 1 from public.sms_inbound_receipts r where r.message_sid = v_sid) then
    if p_kind = 'start' or exists (
      select 1 from public.sms_keyword_events k
       where k.message_sid = v_sid and k.source = 'twilio_inbound' and k.kind = 'stop'
         and k.sender_e164 is not distinct from v_sender
         and (k.phone_e164 = v_phone or exists (
           select 1 from public.sms_phone_hash_set(p_phone_hashes) x
            where x.h_key_id = k.hash_key_id and x.h_hash = k.phone_hash))
    ) then
      return jsonb_build_object('result', 'duplicate');
    end if;
    return jsonb_build_object('result', 'refused');
  end if;

  -- The signer, never a posted account choice, selected p_owner. A studio number must
  -- still have the same owning account and a current assignment when the lock is taken.
  select s.* into v_stored from public.studio_sms_senders s
   where s.phone_number = v_sender order by s.created_at desc, s.id desc limit 1 for share;
  -- A platform registration after release cannot prove which assignment a delayed
  -- START targets. 0423 keys events by number, so keep that restart receipt-only.
  if p_shared and p_owner = 'legacy' and v_sender is not null and v_stored.id is null then
    select n.id into v_platform from public.sms_platform_numbers n where n.phone_e164 = v_sender for share;
    v_assigned := true;
    if v_platform is not null then
      v_assignment := jsonb_build_array('shared', v_sender, v_platform);
    end if;
  elsif not p_shared and v_stored.status <> 'released' and v_stored.account_owner = p_owner
     and lower(v_stored.account_sid) is not distinct from lower(p_account_sid)
     and v_stored.phone_number_sid is not null then
    v_assigned := true;
    v_assignment := jsonb_build_array('assigned', v_sender, v_stored.studio_id, v_stored.id,
                                       v_stored.phone_number_sid, p_owner, lower(p_account_sid));
  end if;

  select h.* into v_previous from public.sms_stop_holds h
   where h.message_sid = v_sid order by h.proof_digest nulls last, h.id limit 1;
  if p_kind = 'start' then
    if v_sid is null or v_previous.id is not null then
      return jsonb_build_object('result', 'refused');
    end if;
    if not v_assigned then
      -- A receipt-only retry must work even when the ledger keyring is unavailable.
      insert into public.sms_inbound_receipts(message_sid,kind) values (v_sid,'start') on conflict (message_sid) do nothing;
      return jsonb_build_object('result', 'ignored');
    end if;
    if p_phone_hashes is null then
      return jsonb_build_object('result', 'refused');
    end if;
    v_result := public.record_sms_keyword_0423(v_sender, v_phone, 'start', v_sid, p_phone_hashes, p_active_key_id, p_key_ids);
    return jsonb_build_object('result', v_result);
  end if;

  -- Same digit fallback as normalizePhoneForMatch for an unparseable stored contact.
  -- Lock before deriving any stamp, including on a retry. A prospect can have no client row.
  v_clients := array(
    select c.id from public.clients c
     where c.sms_phone = v_phone or (c.sms_phone is null and
       regexp_replace(c.phone, '[^0123456789]', '', 'g') = substr(v_phone, 2))
     order by c.id for update);
  v_entries := array(
    select e.id from public.new_client_waitlist_entries e
     where coalesce(substr(public.sms_normalized_phone(e.phone), 2),
                    regexp_replace(e.phone, '[^0123456789]', '', 'g')) = substr(v_phone, 2)
     order by e.id for update);

  if v_assignment is not null then
    v_assignment := v_assignment || jsonb_build_array(cardinality(v_clients),cardinality(v_entries));
  end if;
  -- Match every originally held row, including a row which already had another terminal stamp.
  -- Do not infer proof for a historical, mixed or incomplete group.
  if v_previous.id is not null and v_previous.proof_digest is null then
    return jsonb_build_object('result', 'refused');
  end if;
  if v_previous.proof_digest is not null then
    select x.h_hash into strict v_hash from public.sms_phone_hash_set(p_phone_hashes) x
     where x.h_key_id = v_previous.proof_key_id and x.h_key_id = any(p_key_ids);
    if v_assignment is null or exists (
         select 1 from public.sms_stop_holds h where h.message_sid = v_sid
           and (h.proof_digest is null or h.proof_digest is distinct from public.sms_stop_hold_proof(
                  v_sid, v_hash, v_assignment, h.held_at, h.client_id, h.entry_id)
             or h.proof_key_id is distinct from v_previous.proof_key_id or h.held_at <> v_previous.held_at
             or (h.client_id is not null and not (h.client_id = any(v_clients)))
             or (h.entry_id is not null and not (h.entry_id = any(v_entries))))
       ) or (select count(*) from public.sms_stop_holds h where h.message_sid = v_sid)
                   <> cardinality(v_clients) + cardinality(v_entries) then
      return jsonb_build_object('result', 'refused');
    end if;
  end if;

  if v_sid is not null and p_phone_hashes is not null then
    select x.h_hash into strict v_hash from public.sms_phone_hash_set(p_phone_hashes) x
     where x.h_key_id = p_active_key_id and x.h_key_id = any(p_key_ids);
  else
    v_hash := null;
  end if;
  if p_kind = 'stop' and v_hash is not null then
    begin
      v_result := public.record_sms_keyword_0423(v_sender, v_phone, 'stop', v_sid,
        p_phone_hashes, p_active_key_id, p_key_ids);
      if v_result <> 'recorded' then
        raise exception 'missing STOP event';
      end if;
      select k.occurred_at into strict v_at from public.sms_keyword_events k
       where k.message_sid = v_sid and k.source = 'twilio_inbound' and k.kind = 'stop'
         and k.sender_e164 is not distinct from v_sender and k.hash_key_id = p_active_key_id and k.phone_hash = v_hash;
      -- 0730 matches stamps to the millisecond. Do not accidentally explain an unrelated old stamp.
      if exists (
        select 1 from public.clients c where c.id = any(v_clients) and c.sms_opted_out_at is distinct from v_previous.held_at
          and date_trunc('milliseconds', c.sms_opted_out_at) = date_trunc('milliseconds', v_at)
        union all
        select 1 from public.new_client_waitlist_entries e where e.id = any(v_entries) and e.sms_opted_out_at is distinct from v_previous.held_at
          and date_trunc('milliseconds', e.sms_opted_out_at) = date_trunc('milliseconds', v_at)
      ) then
        raise exception 'ambiguous STOP stamp';
      end if;
    exception when others then
      -- Roll back the *receipt* as well as the attempted ledger write. A durable hold
      -- is still a failure to the webhook, so a signed retry can complete this exact STOP.
      v_result := 'held';
    end;
  else
    v_result := 'held';
  end if;
  if v_previous.proof_digest is not null then
    if v_result = 'held' then
      v_held := cardinality(v_clients) + cardinality(v_entries);
    end if;
  else
    if v_result = 'held' then
      v_at := clock_timestamp();
      -- Existing opt-outs are immutable. Never turn one into evidence for this message.
      while exists (
        select 1 from public.clients c where c.id = any(v_clients)
          and date_trunc('milliseconds', c.sms_opted_out_at) = date_trunc('milliseconds', v_at)
        union all
        select 1 from public.new_client_waitlist_entries e where e.id = any(v_entries)
          and date_trunc('milliseconds', e.sms_opted_out_at) = date_trunc('milliseconds', v_at)
      ) loop
        v_at := v_at + interval '1 millisecond';
      end loop;
    end if;

    with stamped as (
      update public.clients c set sms_opted_out_at = v_at, sms_opt_out_source = 'twilio_stop'
       where c.id = any(v_clients) and c.sms_opted_out_at is null returning c.id
    ) select array(select id from stamped) into v_changed_clients;
    v_changed_entries := array(select stamped_id from public.suppress_waitlist_prospects(v_entries, v_at));
    if exists (select 1 from public.clients c where c.id = any(v_clients) and c.sms_opted_out_at is null)
       or exists (select 1 from public.new_client_waitlist_entries e where e.id = any(v_entries) and e.sms_opted_out_at is null) then
      raise exception 'incomplete STOP stamp' using errcode = '23514';
    end if;

    if v_result = 'held' then
      -- Without a usable key or SID the hold stays unlinked. An unknown assignment
      -- can be suppressed but can never supply the missing positive proof on retry.
      insert into public.sms_stop_holds(message_sid, held_at, client_id, entry_id, proof_key_id, proof_digest, proof_phone_digest)
        select case when v_hash is not null then v_sid end, v_at, locked.client_id, locked.entry_id,
               case when v_hash is not null then p_active_key_id end,
               public.sms_stop_hold_proof(v_sid, v_hash, coalesce(v_assignment, '["unassigned"]'::jsonb), v_at,
                                          locked.client_id, locked.entry_id),
               pg_catalog.sha256(pg_catalog.convert_to('hone:sms-held-phone:v1:' || v_sid, 'UTF8') || v_hash)
          from (
            select unnest(v_clients) as client_id, null::uuid as entry_id
            union all
            select null::uuid, unnest(v_entries)
          ) locked;
      get diagnostics v_held = row_count;
      if v_held <> cardinality(v_clients) + cardinality(v_entries) then
        raise exception 'incomplete STOP hold' using errcode = '23514';
      end if;
    end if;

    -- Same masked audit as the earlier route. An audit failure cannot roll back a STOP.
    begin
      insert into public.audit_logs(studio_id, actor_id, action, entity_type, entity_id, metadata)
        select s.studio_id, null, 'sms_opt_out', s.entity_type, s.id,
          jsonb_build_object('source','twilio_stop','suppression_scope','phone_wide','twilio_message_sid',v_sid,
            'to',coalesce(left(v_sender,2) || '***' || right(v_sender,2),'(no phone)'))
        from (
          select c.studio_id, 'client' as entity_type, c.id from public.clients c where c.id = any(v_changed_clients)
          union all
          select e.studio_id, 'new_client_waitlist_entry', e.id from public.new_client_waitlist_entries e where e.id = any(v_changed_entries)
        ) s;
    exception when others then
      v_audit_failed := true;
    end;
  end if;

  -- A row count alone cannot show whether a hold follows the original phone.
  -- Check the persisted proof under its own key, including on a rotated-key retry.
  if v_held > 0 and v_sid is not null and p_phone_hashes is not null then
    begin
      select count(*) = v_held into v_phone_held
        from public.sms_stop_holds h
        join public.sms_phone_hash_set(p_phone_hashes) x on x.h_key_id = h.proof_key_id
       where h.message_sid = v_sid and h.proof_phone_digest = pg_catalog.sha256(
               pg_catalog.convert_to('hone:sms-held-phone:v1:' || v_sid, 'UTF8') || x.h_hash)
         and not exists (select 1 from public.sms_keyword_events k where k.message_sid = v_sid and k.kind = 'stop');
    exception when others then
      -- Escalate an unreadable proof without undoing any row holds.
      v_phone_held := false;
    end;
  end if;
  return jsonb_build_object('result', v_result, 'held', v_held, 'clients', cardinality(v_changed_clients),
                            'prospects', cardinality(v_changed_entries), 'assigned', v_assigned, 'audit_failed', v_audit_failed)
         || case when v_result = 'held' then jsonb_build_object('phone_held', v_phone_held) else '{}'::jsonb end;
end;
$$;
revoke all on function public.record_signed_sms_keyword(text, text, text, text, text, text, boolean, jsonb, text, text[]) from public, anon, authenticated, service_role;
grant execute on function public.record_signed_sms_keyword(text, text, text, text, text, text, boolean, jsonb, text, text[]) to service_role;
comment on function public.record_signed_sms_keyword(text, text, text, text, text, text, boolean, jsonb, text, text[]) is
  'Service only, after signature validation. A held or refused STOP requires a failure response. A receipt-only START grants nothing.';

do $$
declare
  f regprocedure;
  r text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(r, 'public.sms_stop_holds', 'select, insert, update, delete, truncate, references, trigger')
       or has_any_column_privilege(r,'public.sms_stop_holds','select, insert, update, references') then
      raise exception '0738: holds must remain private' using errcode = '23514';
    end if;
    foreach f in array array[
      'public.record_signed_sms_keyword(text,text,text,text,text,text,boolean,jsonb,text,text[])'::regprocedure,
      'public.record_sms_keyword(text,text,text,text,jsonb,text,text[])'::regprocedure,
      'public.record_sms_keyword_0423(text,text,text,text,jsonb,text,text[])'::regprocedure,
      'public.sms_stop_hold_proof(text,bytea,jsonb,timestamptz,uuid,uuid)'::regprocedure,
      'public.carry_held_sms_stop()'::regprocedure
    ] loop
      if has_function_privilege(r, f, 'execute') is distinct from (
        r = 'service_role' and f in ('public.record_signed_sms_keyword(text,text,text,text,text,text,boolean,jsonb,text,text[])'::regprocedure,
                                    'public.record_sms_keyword(text,text,text,text,jsonb,text,text[])'::regprocedure)
      ) then
        raise exception '0738: unexpected execution privileges' using errcode = '23514';
      end if;
    end loop;
  end loop;
end;
$$;
commit;
