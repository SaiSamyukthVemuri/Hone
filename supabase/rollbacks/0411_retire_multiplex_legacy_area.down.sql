-- 0411 DOWN: drop the atomic MultiPlex legacy-area retire command.
-- ORDER MATTERS. The application that calls it (#1935, convert-multiplex-actions.ts) has no fallback: roll the APPLICATION back first, then run
-- this file. Nothing else references the function, and it owns no data: areas and passes it retired stay retired (soft-deleted, with the
-- switch's reason), exactly as the earlier non-atomic route would have left them.
-- IDEMPOTENT: `drop ... if exists`, so a second run succeeds and changes nothing.
begin;
set local lock_timeout = '5s';

drop function if exists public.retire_multiplex_legacy_area(uuid, uuid, uuid, timestamptz, uuid[], uuid[], text);

commit;
