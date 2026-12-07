begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.visit_bills where tax_settings_id is not null)
     or exists (select 1 from public.payment_charge_attempts where tax_settings_id is not null)
     or exists (select 1 from public.appointment_settlements where tax_settings_id is not null)
     or exists (select 1 from public.payment_refunds where reversed_tax_cents is not null)
     or exists (select 1 from public.studio_tax_settings where collection = 'on') then
    raise exception '0432 rollback: tax has been recorded; refusing' using errcode = '55000';
  end if;
end;
$$;

drop function public.set_studio_tax_collection(uuid, integer, boolean);
drop function public.set_studio_tax_service(uuid, uuid, boolean);
drop function public.record_studio_tax_rules(uuid, integer, text, boolean, boolean, text, date, text, uuid, text);
drop function public.set_studio_tax_settings(uuid, integer, text, date, text);
drop function public.studio_tax_active(uuid);

drop trigger payment_refunds_tax_guard_trg on public.payment_refunds;
drop function public.payment_refunds_tax_guard();
drop function public.payment_refund_sale_tax(uuid, uuid);
drop trigger visit_bills_tax_columns_trg on public.visit_bills;
drop trigger payment_charge_attempts_tax_columns_trg on public.payment_charge_attempts;
drop trigger appointment_settlements_tax_columns_trg on public.appointment_settlements;
drop function public.sale_tax_columns_guard();

alter table public.payment_refunds drop column reversed_tax_cents;
alter table public.visit_bills drop constraint visit_bills_tax_check, drop constraint visit_bills_tax_settings_fk,
  drop column tax_settings_id, drop column tax_date, drop column subtotal_cents, drop column tax_cents;
alter table public.payment_charge_attempts drop constraint payment_charge_attempts_tax_check, drop constraint payment_charge_attempts_tax_settings_fk,
  drop column tax_settings_id, drop column tax_date, drop column subtotal_cents, drop column tax_cents;
alter table public.appointment_settlements drop constraint appointment_settlements_tax_check, drop constraint appointment_settlements_tax_settings_fk,
  drop column tax_settings_id, drop column tax_date, drop column subtotal_cents, drop column tax_cents;

drop function public.studio_tax_current(uuid);
drop table public.studio_tax_services;
drop table public.studio_tax_settings;
drop function public.studio_tax_settings_guard();

delete from public.platform_rollout_studios where rollout_key = 'studio_taxes';
delete from public.platform_rollouts where key = 'studio_taxes';
alter table public.platform_rollouts drop constraint platform_rollouts_studio_taxes_mode_check;
alter table public.platform_rollouts drop constraint platform_rollouts_key_check;
alter table public.platform_rollouts
  add constraint platform_rollouts_key_check check (key in ('charting_new_view_xcell', 'front_desk', 'split_payments'));

commit;
