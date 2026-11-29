-- 0402 DOWN: drop the recorded platform. After it, the application (which reads stripe_platform) must be rolled back too, or every
-- existing account resolves from the studio's country again. Nothing else references the column.
begin;
set local lock_timeout = '5s';

alter table public.studio_payment_settings drop constraint if exists studio_payment_settings_stripe_platform_account_check;
alter table public.studio_payment_settings drop constraint if exists studio_payment_settings_stripe_platform_check;
alter table public.studio_payment_settings drop column if exists stripe_platform;

commit;
