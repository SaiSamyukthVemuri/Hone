-- 0729 — Correct outside income without rewriting the original ledger entry.
-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';

create function public.correct_practice_income(
  p_studio_id uuid, p_income_id uuid, p_request_id uuid, p_expected jsonb, p_replacement jsonb
) returns jsonb
language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  today date;
  prior record;
  saved record;
  draft record;
begin
  if public.is_studio_owner(p_studio_id) is not true then
    raise exception 'not available' using errcode = '42501';
  end if;
  select p.id, (now() at time zone s.timezone)::date into strict actor, today
    from public.practitioners p join public.studios s on s.id = p.studio_id
    where p.studio_id = p_studio_id and p.user_id = auth.uid() and p.active and p.role = 'owner';

  -- Import reversal locks its batch before changing any entries. Use the same order.
  perform 1 from public.practice_import_batches b join public.practice_external_income i
    on i.studio_id = b.studio_id and i.import_batch_id = b.id
    where i.studio_id = p_studio_id and i.id = p_income_id for share of b;
  select * into prior from public.practice_external_income
    where studio_id = p_studio_id and id = p_income_id for update;
  if not found then
    raise exception 'income changed' using errcode = '40001';
  end if;
  if p_expected is distinct from jsonb_build_object(
    'received_on',prior.received_on, 'category_key',prior.category_key, 'amount_cents',prior.amount_cents,
    'tax_cents',prior.tax_cents, 'currency',prior.currency, 'original_currency',prior.original_currency,
    'original_amount_cents',prior.original_amount_cents, 'description',prior.description
  ) then
    raise exception 'income changed' using errcode = '40001';
  end if;

  select * into draft from jsonb_to_record(p_replacement) as r(
    received_on date, category_key text, amount_cents bigint, tax_cents bigint, currency text,
    original_currency text, original_amount_cents bigint, description text
  );
  if p_request_id is null or draft.currency is distinct from prior.currency or prior.currency not in ('CAD','USD')
     or draft.received_on is null or draft.received_on > today then
    raise exception 'invalid correction' using errcode = '22023';
  end if;

  if prior.voided_at is not null then
    -- A lost response may only return the still-active result of this exact correction.
    select i.id, i.import_batch_id into saved from public.practice_external_income i
      where i.studio_id = p_studio_id and i.client_request_id = p_request_id
      and i.created_by = actor and i.voided_at is null
      and exists (select 1 from public.practice_finance_audit a where a.studio_id = p_studio_id
        and a.entity = 'income' and a.entity_id = p_income_id and a.action = 'correct'
        and a.actor_id = actor and a.detail->>'replacement_id' = i.id::text)
      and row(i.received_on,i.category_key,i.amount_cents,i.tax_cents,i.currency,i.original_currency,i.original_amount_cents,i.description)
          is not distinct from
          row(draft.received_on,draft.category_key,draft.amount_cents,draft.tax_cents,draft.currency,draft.original_currency,draft.original_amount_cents,draft.description);
    if not found then
      raise exception 'income changed' using errcode = '40001';
    end if;
  else
    update public.practice_external_income set voided_at = now(), voided_by = actor
      where studio_id = p_studio_id and id = p_income_id;
    insert into public.practice_external_income (
      studio_id, created_by, client_request_id, import_batch_id, received_on, category_key, amount_cents,
      tax_cents, currency, original_currency, original_amount_cents, description
    ) values (
      p_studio_id, actor, p_request_id, prior.import_batch_id, draft.received_on, draft.category_key, draft.amount_cents,
      draft.tax_cents, prior.currency, draft.original_currency, draft.original_amount_cents, draft.description
    ) returning id, import_batch_id into saved;
    insert into public.practice_finance_audit(studio_id, actor_id, entity, entity_id, action, detail)
      values(p_studio_id, actor, 'income', p_income_id, 'correct', jsonb_build_object('replacement_id', saved.id));
  end if;
  return to_jsonb(saved);
end;
$$;
revoke all on function public.correct_practice_income(uuid,uuid,uuid,jsonb,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.correct_practice_income(uuid,uuid,uuid,jsonb,jsonb) to authenticated;
commit;
