-- Reverses 0501. Issued receipt numbers and their frozen snapshots are lost with the table, so dump
-- public.payment_receipts first, and run this only before any number was given to a client.
begin;
set local lock_timeout = '5s';
drop function if exists public.settle_payment_receipt_send(uuid, text, uuid, text, text);
drop function if exists public.claim_payment_receipt_send(uuid, text, uuid);
drop function if exists public.issue_client_payment_receipt(uuid, uuid, text, uuid);
drop function if exists public.issue_payment_receipt(uuid, text, uuid);
drop function if exists public.client_card_receipt_refunds(uuid, uuid, uuid);
drop function if exists public.list_client_payment_receipts(uuid, uuid);
drop function if exists public.payment_receipt_issue_core(uuid, text, uuid);
drop function if exists public.payment_receipt_refunds(uuid, text, uuid);
drop function if exists public.payment_receipt_current_state(uuid, text, uuid);
drop function if exists public.payment_receipt_legal_name(uuid, uuid);
drop function if exists public.payment_receipt_snapshot(uuid, text, uuid);
drop function if exists public.payment_receipt_eligible(uuid, text, uuid);
drop table if exists public.payment_receipts;
drop table if exists public.payment_receipt_counters;
drop function if exists public.payment_receipts_guard();
commit;
