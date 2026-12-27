-- 0407 DOWN: drop release_hone_checkout_generation. Additive in 0407 (a new function; 0387's claim is unchanged), so this
-- drops only that function: no table, column or row is touched, nothing recorded can be lost, and nothing needs refusing.
-- A lease that is no longer released early still expires after its two minutes, exactly as before 0407.
-- ORDER: roll the APPLICATION back first (the 0407-era checkout action calls this function when a checkout request fails),
-- then run this file. IDEMPOTENT: DROP ... IF EXISTS, so a second run succeeds.
begin;
set local lock_timeout = '5s';

drop function if exists public.release_hone_checkout_generation(uuid, uuid, integer);

commit;
