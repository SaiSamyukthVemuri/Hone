-- 0402 DOWN: drop the recorded platform, its two constraints and the column. Nothing else references the column in the database.
-- ORDER MATTERS. The application (#1821 and later) selects stripe_platform on EVERY platform resolve (readAccountBinding). Without the
-- column that read fails, every resolve becomes read_failed, and payments, refunds, status refresh and portal keys FAIL CLOSED for ALL
-- studios, Canadian ones included. So:
--   deploy:    apply 0402 BEFORE deploying the application that reads it;
--   rollback:  roll the APPLICATION back first, then run this file. Never run it while that application is live.
-- Rolling the application back is what restores routing by the studio's country; this file alone does not.
begin;
set local lock_timeout = '5s';

alter table public.studio_payment_settings drop constraint if exists studio_payment_settings_stripe_platform_account_check;
alter table public.studio_payment_settings drop constraint if exists studio_payment_settings_stripe_platform_check;
alter table public.studio_payment_settings drop column if exists stripe_platform;

commit;
