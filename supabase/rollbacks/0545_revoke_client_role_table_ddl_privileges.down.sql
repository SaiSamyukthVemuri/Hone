-- DOWN for 0545. EMERGENCY ONLY.
--
-- WARNING: this gives anon and authenticated TRUNCATE back on 58 public tables. TRUNCATE ignores row-level security, so any
-- path that ever runs SQL as those roles could wipe every studio's rows. It also gives service_role TRIGGER back on the four
-- lineage-guarded clinical tables (L20). Use it only to recover a path that 0545 broke, then re-apply 0545.
--
-- Restores exactly the privileges 0545 removed, as measured on a fresh chain through 0499 (local, 17 Dec 2026): 145
-- table/role pairs (116 maintain+references+trigger+truncate, 13 maintain+references+trigger, 16 maintain only), all
-- granted by postgres, plus the postgres default privileges in public. A table dropped since is skipped. Refuses to run
-- unless the database is in the 0545 end state.

begin;

set local lock_timeout = '5s';

do $guard$
begin
  if exists (
    select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace,
           unnest(array['anon', 'authenticated']) r, unnest(array['TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) p
     where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f') and pg_catalog.has_table_privilege(r, c.oid, p)) then
    raise exception '0545 down refuses to run: a browser role already holds a non-row table privilege, so this is not the 0545 end state';
  end if;
end
$guard$;

alter default privileges for role postgres in schema public
  grant truncate, references, trigger, maintain on tables to anon, authenticated;

grant trigger on table public.sessions, public.session_blocks, public.electrolysis_entries, public.laser_entries to service_role;

do $restore$
declare
  v_entry text;
  v_parts text[];
begin
  foreach v_entry in array array[
    'admin_action_events|anon|maintain, references, trigger',
    'admin_action_events|authenticated|maintain, references, trigger',
    'appointment_payments|anon|maintain, references, trigger, truncate',
    'appointment_payments|authenticated|maintain, references, trigger, truncate',
    'appointment_policy_acknowledgements|anon|maintain, references, trigger, truncate',
    'appointment_policy_acknowledgements|authenticated|maintain, references, trigger, truncate',
    'audit_logs|anon|maintain, references, trigger, truncate',
    'audit_logs|authenticated|maintain, references, trigger, truncate',
    'booking_tracking_consents|anon|maintain, references, trigger, truncate',
    'booking_tracking_consents|authenticated|maintain, references, trigger, truncate',
    'calendar_connections|anon|maintain, references, trigger, truncate',
    'calendar_connections|authenticated|maintain, references, trigger, truncate',
    'calendar_event_links|anon|maintain, references, trigger, truncate',
    'calendar_event_links|authenticated|maintain, references, trigger, truncate',
    'client_clinical_notes|authenticated|maintain, references, trigger',
    'client_consent_signatures|anon|maintain, references, trigger, truncate',
    'client_consent_signatures|authenticated|maintain, references, trigger, truncate',
    'client_intake_forms|anon|maintain, references, trigger, truncate',
    'client_intake_forms|authenticated|maintain, references, trigger, truncate',
    'client_payment_methods|anon|maintain, references, trigger, truncate',
    'client_payment_methods|authenticated|maintain, references, trigger, truncate',
    'client_personal_notes|anon|maintain, references, trigger, truncate',
    'client_personal_notes|authenticated|maintain, references, trigger, truncate',
    'client_pinned_notes|anon|maintain, references, trigger, truncate',
    'client_pinned_notes|authenticated|maintain, references, trigger, truncate',
    'client_portal_access_events|anon|maintain, references, trigger',
    'client_portal_access_events|authenticated|maintain, references, trigger',
    'client_portal_magic_links|anon|maintain, references, trigger, truncate',
    'client_portal_magic_links|authenticated|maintain, references, trigger, truncate',
    'client_portal_message_replies|anon|maintain, references, trigger, truncate',
    'client_portal_message_replies|authenticated|maintain, references, trigger, truncate',
    'client_portal_messages|anon|maintain, references, trigger, truncate',
    'client_portal_messages|authenticated|maintain, references, trigger, truncate',
    'client_portal_sessions|anon|maintain, references, trigger, truncate',
    'client_portal_sessions|authenticated|maintain, references, trigger, truncate',
    'client_pricing|anon|maintain, references, trigger, truncate',
    'client_pricing|authenticated|maintain, references, trigger, truncate',
    'client_stripe_customers|anon|maintain, references, trigger, truncate',
    'client_stripe_customers|authenticated|maintain, references, trigger, truncate',
    'client_tags|anon|maintain, references, trigger, truncate',
    'client_tags|authenticated|maintain, references, trigger, truncate',
    'clients|anon|maintain, references, trigger, truncate',
    'clients|authenticated|maintain, references, trigger, truncate',
    'clinical_audit_events|anon|maintain',
    'clinical_audit_events|authenticated|maintain',
    'clinical_record_amendments|anon|maintain',
    'clinical_record_amendments|authenticated|maintain',
    'clinical_record_snapshots|anon|maintain',
    'clinical_record_snapshots|authenticated|maintain',
    'consent_form_templates|anon|maintain, references, trigger, truncate',
    'consent_form_templates|authenticated|maintain, references, trigger, truncate',
    'conversion_event_deliveries|anon|maintain, references, trigger, truncate',
    'conversion_event_deliveries|authenticated|maintain, references, trigger, truncate',
    'electrolysis_entries|anon|maintain',
    'electrolysis_entries|authenticated|maintain',
    'import_batches|anon|maintain, references, trigger',
    'import_batches|authenticated|maintain, references, trigger',
    'imported_treatment_memories|anon|maintain, references, trigger',
    'imported_treatment_memories|authenticated|maintain, references, trigger',
    'imported_treatment_memory_audit_events|anon|maintain, references, trigger',
    'imported_treatment_memory_audit_events|authenticated|maintain, references, trigger',
    'laser_entries|anon|maintain',
    'laser_entries|authenticated|maintain',
    'manual_fee_charge_attempts|anon|maintain, references, trigger, truncate',
    'manual_fee_charge_attempts|authenticated|maintain, references, trigger, truncate',
    'payment_charge_attempts|anon|maintain, references, trigger, truncate',
    'payment_charge_attempts|authenticated|maintain, references, trigger, truncate',
    'payment_consents|anon|maintain, references, trigger, truncate',
    'payment_consents|authenticated|maintain, references, trigger, truncate',
    'payment_recovery_tokens|anon|maintain, references, trigger, truncate',
    'payment_recovery_tokens|authenticated|maintain, references, trigger, truncate',
    'pending_booking_payment_sessions|anon|maintain, references, trigger, truncate',
    'pending_booking_payment_sessions|authenticated|maintain, references, trigger, truncate',
    'pending_invitations|anon|maintain, references, trigger, truncate',
    'pending_invitations|authenticated|maintain, references, trigger, truncate',
    'photos|anon|maintain, references, trigger, truncate',
    'photos|authenticated|maintain, references, trigger, truncate',
    'practitioner_notifications|anon|maintain, references, trigger, truncate',
    'practitioner_notifications|authenticated|maintain, references, trigger, truncate',
    'probe_lots|anon|maintain, references, trigger, truncate',
    'probe_lots|authenticated|maintain, references, trigger, truncate',
    'record_keeping_audit_events|anon|maintain, references, trigger, truncate',
    'record_keeping_audit_events|authenticated|maintain, references, trigger, truncate',
    'record_keeping_disinfectants|anon|maintain, references, trigger, truncate',
    'record_keeping_disinfectants|authenticated|maintain, references, trigger, truncate',
    'record_keeping_exposure_incidents|anon|maintain, references, trigger, truncate',
    'record_keeping_exposure_incidents|authenticated|maintain, references, trigger, truncate',
    'record_keeping_sterile_items|anon|maintain, references, trigger, truncate',
    'record_keeping_sterile_items|authenticated|maintain, references, trigger, truncate',
    'service_practitioners|anon|maintain, references, trigger, truncate',
    'service_practitioners|authenticated|maintain, references, trigger, truncate',
    'services|anon|maintain, references, trigger, truncate',
    'services|authenticated|maintain, references, trigger, truncate',
    'session_audit|anon|maintain, references, trigger, truncate',
    'session_audit|authenticated|maintain, references, trigger, truncate',
    'session_blocks|anon|maintain',
    'session_blocks|authenticated|maintain',
    'sessions|anon|maintain',
    'sessions|authenticated|maintain',
    'stripe_account_provisioning_attempts|anon|maintain, references, trigger, truncate',
    'stripe_account_provisioning_attempts|authenticated|maintain, references, trigger, truncate',
    'stripe_charge_attempts|anon|maintain, references, trigger, truncate',
    'stripe_charge_attempts|authenticated|maintain, references, trigger, truncate',
    'stripe_customer_provisioning_attempts|anon|maintain, references, trigger, truncate',
    'stripe_customer_provisioning_attempts|authenticated|maintain, references, trigger, truncate',
    'stripe_disputes|anon|maintain, references, trigger, truncate',
    'stripe_disputes|authenticated|maintain, references, trigger, truncate',
    'stripe_events|anon|maintain, references, trigger, truncate',
    'stripe_events|authenticated|maintain, references, trigger, truncate',
    'stripe_payment_audit|anon|maintain, references, trigger, truncate',
    'stripe_payment_audit|authenticated|maintain, references, trigger, truncate',
    'stripe_refund_attempts|anon|maintain, references, trigger, truncate',
    'stripe_refund_attempts|authenticated|maintain, references, trigger, truncate',
    'stripe_refunds|anon|maintain, references, trigger, truncate',
    'stripe_refunds|authenticated|maintain, references, trigger, truncate',
    'studio_availability_default|anon|maintain, references, trigger, truncate',
    'studio_availability_default|authenticated|maintain, references, trigger, truncate',
    'studio_availability_overrides|anon|maintain, references, trigger, truncate',
    'studio_availability_overrides|authenticated|maintain, references, trigger, truncate',
    'studio_blockouts|anon|maintain, references, trigger, truncate',
    'studio_blockouts|authenticated|maintain, references, trigger, truncate',
    'studio_calendar_reservations|anon|maintain, references, trigger, truncate',
    'studio_calendar_reservations|authenticated|maintain, references, trigger, truncate',
    'studio_onboarding|authenticated|maintain, references, trigger',
    'studio_payment_settings|anon|maintain, references, trigger, truncate',
    'studio_payment_settings|authenticated|maintain, references, trigger, truncate',
    'studio_receptionists|authenticated|maintain, references, trigger',
    'studio_recurring_break_occurrences|anon|maintain, references, trigger, truncate',
    'studio_recurring_break_occurrences|authenticated|maintain, references, trigger, truncate',
    'studio_recurring_break_rules|anon|maintain, references, trigger, truncate',
    'studio_recurring_break_rules|authenticated|maintain, references, trigger, truncate',
    'studio_timed_blocks|anon|maintain, references, trigger, truncate',
    'studio_timed_blocks|authenticated|maintain, references, trigger, truncate',
    'studio_tracking_providers|anon|maintain, references, trigger, truncate',
    'studio_tracking_providers|authenticated|maintain, references, trigger, truncate',
    'studios|anon|maintain, references, trigger, truncate',
    'studios|authenticated|maintain, references, trigger, truncate',
    'treatment_goals|anon|maintain, references, trigger, truncate',
    'treatment_goals|authenticated|maintain, references, trigger, truncate',
    'treatment_images|anon|maintain',
    'treatment_images|authenticated|maintain',
    'treatment_plan_stages|anon|maintain, references, trigger, truncate',
    'treatment_plan_stages|authenticated|maintain, references, trigger, truncate',
    'treatment_plans|anon|maintain, references, trigger, truncate',
    'treatment_plans|authenticated|maintain, references, trigger, truncate'
  ] loop
    v_parts := pg_catalog.string_to_array(v_entry, '|');
    if pg_catalog.to_regclass('public.' || pg_catalog.quote_ident(v_parts[1])) is not null then
      execute pg_catalog.format('grant %s on table public.%I to %I', v_parts[3], v_parts[1], v_parts[2]);
    end if;
  end loop;
end
$restore$;

do $after$
begin
  if not pg_catalog.has_table_privilege('authenticated', 'public.audit_logs', 'TRUNCATE')
     or not pg_catalog.has_table_privilege('anon', 'public.stripe_events', 'TRUNCATE')
     or not pg_catalog.has_table_privilege('service_role', 'public.sessions', 'TRIGGER') then
    raise exception '0545 down refuses to commit: the measured privileges were not restored';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_default_acl d join pg_catalog.pg_namespace n on n.oid = d.defaclnamespace
     where d.defaclrole = 'postgres'::regrole and n.nspname = 'public' and d.defaclobjtype = 'r'
       and d.defaclacl @> array['authenticated=arwdDxtm/postgres'::aclitem, 'anon=arwdDxtm/postgres'::aclitem]) then
    raise exception '0545 down refuses to commit: the postgres default privileges in public were not restored';
  end if;
end
$after$;

commit;
