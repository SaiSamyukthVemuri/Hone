-- Way back of 0666. Acceptances, settings, their audit and the operators' stops stay: they are the record of what was agreed and stopped.
-- set_studio_platform_fee is again the one of 0597, word for word, and writes no stop any more. Applying 0666 again finds the stops of running fees in the audit.
begin;
set local lock_timeout = '5s';
drop function public.open_studio_platform_fee(uuid, uuid, integer, text);

create or replace function public.set_studio_platform_fee(
  p_studio_id uuid,
  p_enabled boolean,
  p_fee_bps integer,
  p_actor text,
  p_reason text,
  p_verification_reference text default null,
  p_wording_version text default null,
  p_owner_told_on date default null
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_actor text := btrim(coalesce(p_actor, ''));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_ref text := btrim(coalesce(p_verification_reference, ''));
  v_old public.studio_platform_fee_settings%rowtype;
  v_have boolean;
  v_bps smallint;
  v_wording text := nullif(btrim(coalesce(p_wording_version, '')), '');
  v_told date;
  v_same boolean;
begin
  if p_studio_id is null or p_enabled is null
     or v_actor = '' or length(v_actor) > 200 or v_reason = '' or length(v_reason) > 1000 or length(v_ref) > 1000
     or length(v_wording) > 100 or p_owner_told_on > (now() at time zone 'utc')::date then
    return 'invalid_input';
  end if;
  if p_enabled and (p_fee_bps is null or p_fee_bps < 1 or p_fee_bps > 50 or v_ref = '') then
    return 'invalid_input';
  end if;
  -- One change of a studio's fee or exemption at a time.
  perform 1 from public.studios where id = p_studio_id for no key update;
  if not found then
    return 'not_found';
  end if;
  if (p_enabled or p_fee_bps is not null) and public.platform_fee_exemption(p_studio_id) is not null then
    return 'refused_exempt';
  end if;

  -- Serialise with a concurrent jurisdiction change for this studio.
  perform 1 from public.studio_payment_jurisdictions where studio_id = p_studio_id for share;
  select * into v_old from public.studio_platform_fee_settings where studio_id = p_studio_id for update;
  v_have := found;

  if not p_enabled and v_have and v_old.enabled then
    update public.studio_platform_fee_settings set enabled = false where studio_id = p_studio_id;
    insert into public.studio_platform_fee_audit
      (studio_id, old_enabled, new_enabled, old_fee_bps, new_fee_bps, wording_version, owner_told_on, actor, reason, verification_reference)
    values (p_studio_id, true, false, v_old.fee_bps, v_old.fee_bps, v_old.wording_version, v_old.owner_told_on, v_actor, v_reason, nullif(v_ref, ''));
    return 'ok';
  end if;
  if not p_enabled and p_fee_bps is null then
    return 'unchanged';
  end if;

  -- From here: prepare (enabled = false, with a rate) or enable.
  if p_fee_bps < 1 or p_fee_bps > 50 or v_ref = '' then
    return 'invalid_input';
  end if;
  if not exists (
    select 1 from public.studio_payment_jurisdictions j
     where j.studio_id = p_studio_id and (j.payment_country, j.payment_currency) in (('US', 'usd'), ('CA', 'cad'))
  ) then
    return 'refused_region';
  end if;
  v_bps := p_fee_bps::smallint;
  if p_enabled and not v_have then
    return 'refused_not_prepared';
  end if;
  if v_have then
    v_wording := coalesce(v_wording, v_old.wording_version);
  end if;
  v_same := v_have and v_old.fee_bps = v_bps and v_old.wording_version = v_wording;
  v_told := case when v_same then coalesce(p_owner_told_on, v_old.owner_told_on) else p_owner_told_on end;
  if v_wording is null then
    return 'invalid_input';
  end if;
  if v_wording ~* '^\s*draft' then
    return 'refused_draft_wording';
  end if;
  if v_same and v_old.enabled = p_enabled and v_old.owner_told_on is not distinct from v_told then
    return 'unchanged';
  end if;
  if p_enabled and not (v_same and public.platform_fee_accepted(p_studio_id, v_bps, v_wording, v_old.terms_set_at)) then
    return 'refused_not_accepted';
  end if;
  if p_enabled and public.platform_fee_notice_missing(p_studio_id, v_told) then
    return 'refused_notice';
  end if;
  insert into public.studio_platform_fee_settings (studio_id, enabled, fee_bps, wording_version, owner_told_on, verification_reference, terms_set_at)
  values (p_studio_id, p_enabled, v_bps, v_wording, v_told, v_ref, case when v_same then v_old.terms_set_at else clock_timestamp() end)
  on conflict (studio_id) do update
    set enabled = excluded.enabled, fee_bps = excluded.fee_bps, wording_version = excluded.wording_version, owner_told_on = excluded.owner_told_on,
        verification_reference = excluded.verification_reference;
  insert into public.studio_platform_fee_audit
    (studio_id, old_enabled, new_enabled, old_fee_bps, new_fee_bps, wording_version, owner_told_on, actor, reason, verification_reference)
  values (p_studio_id, case when v_have then v_old.enabled end, p_enabled, case when v_have then v_old.fee_bps end, v_bps, v_wording, v_told, v_actor, v_reason, v_ref);
  return 'ok';
end;
$$;
commit;
