-- Reverses 0501. Issued receipt numbers are lost with the table, so run this only before any number was given to a client.
begin;
set local lock_timeout = '5s';
drop function if exists public.settle_payment_receipt_send(uuid, text, uuid, text, text);
drop function if exists public.claim_payment_receipt_send(uuid, text, uuid);
drop function if exists public.issue_payment_receipt(uuid, text, uuid);
drop function if exists public.payment_receipt_eligible(uuid, text, uuid);
drop table if exists public.payment_receipts;
drop table if exists public.payment_receipt_counters;
drop function if exists public.payment_receipts_guard();
commit;
