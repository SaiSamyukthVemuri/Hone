-- 0723: HON-93. A limit on how many texting numbers Hone buys.
-- ORDER: apply this BEFORE the application change ships
--
-- Each number costs Hone money every month, so the database decides about each purchase, right before the provider is asked for the number.
-- THE LIMITS stand in the one row of 0660's settings: 5 numbers in 24 hours and 25 numbers held at the same time. Only an operator changes
-- them, in SQL, at once and without a release. All purchases take the lock of that row in turn, so two at the same moment never pass a limit
-- together.
-- THE PLAN is read in the same transaction (hone_admin_subscriptions, 0605): a paid subscription that runs now. The server names the studios
-- on the operator's own list, which need none.
--
-- WHAT COUNTS. Each permission is written down under the claim of 0191 that it belongs to, so a second try of the same claim is the same
-- number and counts once. A claim that was given back without a number (0226) stops counting. A number that was bought and given back leaves
-- the total, not the last 24 hours. A purchase that nobody could confirm counts.
--
-- After 0191, 0605, 0650 and 0660. LOCKS: a brief ACCESS EXCLUSIVE on texting_limit_settings (one row).
begin;
set local lock_timeout = '5s';

alter table public.texting_limit_settings
  add column numbers_per_day integer not null default 5,
  add column numbers_held    integer not null default 25,
  add constraint texting_limit_settings_numbers_check check (numbers_per_day >= 0 and numbers_held >= 0);
comment on column public.texting_limit_settings.numbers_per_day is 'HON-93 (0723): how many texting numbers Hone may buy in 24 hours, for all studios together. 0 stops every purchase.';
comment on column public.texting_limit_settings.numbers_held is 'HON-93 (0723): how many texting numbers Hone may hold at the same time, for all studios together. 0 stops every purchase.';

create table public.studio_number_purchases (
  claim_key   text primary key,
  studio_id   uuid references public.studios(id) on delete set null,
  account_sid text not null,
  allowed_at  timestamptz not null default clock_timestamp()
);
create index studio_number_purchases_studio_id_idx on public.studio_number_purchases (studio_id);
comment on table public.studio_number_purchases is
  'HON-93 (0723): each permission to buy a texting number, under the claim of studio_sms_senders it belongs to. It outlives the studio, because the number costs money until it is given back. Holds no phone.';
alter table public.studio_number_purchases enable row level security;
revoke all on table public.studio_number_purchases from public, anon, authenticated, service_role;

create function public.allow_studio_number_purchase(p_studio_id uuid, p_claim_key text, p_lease_generation integer, p_needs_no_plan boolean)
returns table (answer text, bought_today integer, held_now integer)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_set     public.texting_limit_settings%rowtype;
  v_account text;
  v_today   integer;
  v_held    integer;
begin
  select s.* into strict v_set from public.texting_limit_settings s for update;

  select s.account_sid into v_account
    from public.studio_sms_senders s
   where s.studio_id = p_studio_id and s.provisioning_claim_key = p_claim_key and s.provisioning_lease_generation = p_lease_generation
     and s.status = 'provisioning' and s.phone_number_sid is null and s.account_owner = 'hone';
  if not found then
    return query select 'lease_lost'::text, null::integer, null::integer;
    return;
  end if;

  if p_needs_no_plan is distinct from true and not exists (
    select 1 from public.hone_admin_subscriptions(p_studio_id) x
     where x.status in ('active', 'canceling') and (x.cancel_at is null or x.cancel_at > clock_timestamp())
  ) then
    return query select 'no_plan'::text, null::integer, null::integer;
    return;
  end if;

  select count(*) filter (where b.allowed_at > clock_timestamp() - interval '24 hours'),
         count(*) filter (where s.status is distinct from 'released')
    into v_today, v_held
    from public.studio_number_purchases b
    left join public.studio_sms_senders s on s.provisioning_claim_key = b.claim_key
   where not (coalesce(s.status, '') = 'released' and s.phone_number_sid is null);

  if exists (select 1 from public.studio_number_purchases b where b.claim_key = p_claim_key) then
    return query select 'allowed'::text, v_today, v_held;
    return;
  end if;
  if v_held >= v_set.numbers_held then
    return query select 'held_limit'::text, v_today, v_held;
    return;
  end if;
  if v_today >= v_set.numbers_per_day then
    return query select 'day_limit'::text, v_today, v_held;
    return;
  end if;
  insert into public.studio_number_purchases (claim_key, studio_id, account_sid) values (p_claim_key, p_studio_id, v_account);
  return query select 'allowed'::text, v_today + 1, v_held + 1;
end;
$$;
comment on function public.allow_studio_number_purchase(uuid, text, integer, boolean) is
  'HON-93 (0723): may Hone buy the number of this claim now: allowed (and written down), no_plan, day_limit, held_limit or lease_lost (the claim is not this worker''s, or holds a number), with the numbers of the last 24 hours and those held. The same claim is allowed again without counting twice. service_role only.';

revoke execute on function public.allow_studio_number_purchase(uuid, text, integer, boolean) from public, anon, authenticated, service_role;
grant execute on function public.allow_studio_number_purchase(uuid, text, integer, boolean) to service_role;

do $$
declare
  v_role text;
begin
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    if has_function_privilege(v_role, 'public.allow_studio_number_purchase(uuid, text, integer, boolean)', 'execute') is distinct from (v_role = 'service_role') then
      raise exception '0723 self-check: % has the wrong right to run allow_studio_number_purchase', v_role using errcode = 'check_violation';
    end if;
    if has_table_privilege(v_role, 'public.studio_number_purchases', 'select, insert, update, delete, truncate')
       or has_table_privilege(v_role, 'public.texting_limit_settings', 'select, insert, update, delete, truncate') then
      raise exception '0723 self-check: % holds a privilege on a table of the limits', v_role using errcode = 'check_violation';
    end if;
  end loop;
  if (select (numbers_per_day, numbers_held) from public.texting_limit_settings) is distinct from (5, 25) then
    raise exception '0723 self-check: the limits are not 5 and 25' using errcode = 'check_violation';
  end if;
end;
$$;

commit;
