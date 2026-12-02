-- ===========================================================================
-- 0402: record WHICH STRIPE PLATFORM owns each connected account (#1821 / HON-90, Codex P1)
-- ===========================================================================
--
-- Until #1821 every connected account, whatever the studio's country, was created on the ONE platform account (the Canadian one). #1821 adds a
-- second platform, so the platform that owns an existing account can no longer be inferred from the studio's payment country: a studio stamped
-- US before #1821 holds an account the Canadian platform owns, and sending its id through the US platform's credentials would fail every
-- refresh, onboarding resume, refund and reconcile. The owner is therefore RECORDED, as a fact about the account:
--
--   studio_payment_settings.stripe_platform   'CA' | 'US' | NULL
--
-- THE BACKFILL IS SOUND: every row that has a stripe_account_id was created by code that only ever used the Canadian platform's client, so
-- each is set to 'CA'. A row with no account keeps NULL.
-- THERE IS NO DEFAULT. The application writes the owner right after the account is bound, from the client that created it. NULL means "not
-- recorded" and the application then derives the platform from the studio's verified jurisdiction, which is the platform a new account was
-- created on (a country cannot change once an attempt exists: 0214 refused_payment_account). A 'CA' default would mislabel a US account created
-- in the gap before the write.
--
-- No new function, so no new execute grants. The column takes the table's existing privileges and row-level security, like the 0214 columns.
-- ROLLBACK: supabase/rollbacks/0402_studio_payment_settings_stripe_platform.down.sql drops the constraints and the column.
-- ===========================================================================
begin;
set local lock_timeout = '5s';

alter table public.studio_payment_settings
  add column if not exists stripe_platform text;

alter table public.studio_payment_settings
  drop constraint if exists studio_payment_settings_stripe_platform_check;
alter table public.studio_payment_settings
  add constraint studio_payment_settings_stripe_platform_check
  check (stripe_platform is null or stripe_platform in ('CA', 'US'));

-- An owner names an account; a placeholder row has none.
alter table public.studio_payment_settings
  drop constraint if exists studio_payment_settings_stripe_platform_account_check;
alter table public.studio_payment_settings
  add constraint studio_payment_settings_stripe_platform_account_check
  check (stripe_platform is null or stripe_account_id is not null);

update public.studio_payment_settings
   set stripe_platform = 'CA'
 where stripe_account_id is not null
   and stripe_platform is null;

comment on column public.studio_payment_settings.stripe_platform is
  'The Stripe PLATFORM account that owns stripe_account_id: CA or US. Recorded when the account is bound (the creating client''s platform); backfilled to CA for every account that predates it. NULL = not recorded: derive from the studio''s verified payment jurisdiction. Never inferred from the country for an account that has a value.';

commit;
