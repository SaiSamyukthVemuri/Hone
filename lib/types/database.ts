import type { NumbingStatus } from "@/lib/sessions/clinical-response";
import type { ClientBudgetLevel } from "@/lib/budget/levels";

export type Modality = "electrolysis" | "laser";
export type ElectrolysisMode = "thermo" | "galv" | "blend";
export type PractitionerRole = "owner" | "practitioner";
export type InvitationRole = PractitionerRole | "receptionist";
export type PhotoType = "before" | "after" | "progress";
export type FitzpatrickType = 1 | 2 | 3 | 4 | 5 | 6;

export type Studio = {
  id: string;
  name: string;
  legal_entity_name: string | null;
  owner_email: string;
  created_at: string;
  timezone: string;
  time_format_preference?: "12h" | "24h";
  default_appointment_duration_minutes: number;
  buffer_minutes: number;
  slug: string;
  address: string | null;
  booking_description: string | null;
  /** @deprecated retired by 0159; always false. */
  clinical_finalization_enabled?: boolean;
  /** @deprecated retired by 0159; always false. */
  clinical_corrections_enabled?: boolean;
  google_calendar_connection_enabled?: boolean;
  google_calendar_outbound_sync_enabled?: boolean;
  google_calendar_inbound_busy_enabled?: boolean;
  google_calendar_two_way_updates_enabled?: boolean;
  practitioner_capacity_enabled?: boolean;
  appointment_edit_notice_enabled?: boolean;
  practitioner_capacity_booking_enabled?: boolean;
  practitioner_hours_enabled?: boolean;
  onboarding_v2_enabled?: boolean;
  new_client_admission_mode?: string;
  new_client_admission_mode_set_at?: string | null;
  new_client_admission_mode_set_by?: string | null;
  send_confirmation_emails: boolean;
  send_24h_reminders: boolean;
  send_2h_reminders: boolean;
  send_intake_reminders?: boolean;
  auto_mark_no_shows: boolean;
  send_no_show_followup: boolean;
  send_card_declined_email: boolean;
  show_treatment_time_to_clients: boolean;
  public_booking_horizon_months:
    | 1
    | 2
    | 3
    | 4
    | 5
    | 6
    | 7
    | 8
    | 9
    | 10
    | 11
    | 12;
  public_practitioner_choice_enabled?: boolean;
  booking_steps_v6_enabled?: boolean;
  separate_chart_per_treatment?: boolean;
  hone_closed_at?: string | null;
  booking_all_card_mode?: "test" | "live" | null;
  booking_card_policy?: "disabled" | "optional" | "required";
  booking_intake_policy?: "before_confirmation" | "after_booking" | "not_requested";
  birthday_reminder_color: BirthdayReminderColor;
  postcare_aftercare_text: string | null;
  postcare_warning_signs_text: string | null;
  postcare_product_recommendations_text: string | null;
  postcare_review_url: string | null;
  postcare_review_prompt_text: string | null;
  postcare_contact_email: string | null;
  postcare_delivery_mode?: "manual" | "auto_on_complete";
  email_templates_activated_at?: string | null;
  notify_practitioner_on_new_booking: boolean;
  cancellation_policy_text: string | null;
  no_show_policy_text: string | null;
  policy_version: string | null;
  policy_updated_at: string | null;
  late_cancel_fee_cents: number | null;
  no_show_fee_cents: number | null;
  late_cancel_fee_enabled: boolean;
  late_cancel_fee_mode: "fixed" | "percent";
  no_show_fee_mode: "fixed" | "percent";
  late_cancel_fee_percent_bp: number | null;
  no_show_fee_percent_bp: number | null;
  no_show_fee_enabled: boolean;
  send_confirmation_sms: boolean;
  send_24h_sms_reminders: boolean;
  send_2h_sms_reminders: boolean;
  confirmation_email_fallback?: boolean;
  reminder_24h_email_fallback?: boolean;
  reminder_2h_email_fallback?: boolean;
  send_waitlist_invitation_sms?: boolean;
  send_waitlist_invitation_reminder_email?: boolean;
  send_waitlist_withdrawn_email?: boolean;

  client_cancellation_enabled: boolean;
  client_reschedule_enabled: boolean;
};

export type OnboardingStatus =
  | "not_started"
  | "in_progress"
  | "completed"
  | "skipped";

export type WelcomeEmailStatus = "not_sent" | "sending" | "sent" | "failed";

export type StudioOnboarding = {
  studio_id: string;
  status: OnboardingStatus;
  current_step: string;
  completed_steps: string[];
  skipped_steps: string[];
  dismissed_at: string | null;
  completed_at: string | null;
  celebrated_at: string | null;
  welcome_email_status: WelcomeEmailStatus;
  welcome_email_attempt_id: string | null;
  welcome_email_last_attempted_at: string | null;
  welcome_email_last_sent_at: string | null;
  created_at: string;
  updated_at: string;
};

export type BirthdayReminderColor =
  | "purple"
  | "orange"
  | "blue"
  | "green"
  | "neutral";

export type TreatmentGoalStatus = "active" | "reached" | "revised" | "archived";

export type TreatmentGoal = {
  id: string;
  client_id: string;
  studio_id: string;
  estimated_total_minutes: number;
  notes: string | null;
  status: TreatmentGoalStatus;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type StudioAvailabilityDefault = {
  id: string;
  studio_id: string;
  day_of_week: number;
  is_open: boolean;
  open_time: string | null;
  close_time: string | null;
  created_at: string;
  updated_at: string;
};

export type StudioAvailabilityOverride = {
  id: string;
  studio_id: string;
  effective_date: string;
  is_open: boolean;
  open_time: string | null;
  close_time: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
};

export type StudioBlockout = {
  id: string;
  studio_id: string;
  starts_on: string;
  ends_on: string;
  reason: string | null;
  created_at: string;
};

export type StudioTimedBlockCategory =
  | "lunch"
  | "break"
  | "meeting"
  | "emergency"
  | "personal"
  | "training"
  | "admin"
  | "other";

export type StudioTimedBlock = {
  id: string;
  studio_id: string;
  starts_at: string;
  ends_at: string;
  category: StudioTimedBlockCategory;
  private_note: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  practitioner_id: string | null;
};

export type StudioRecurringBreakLabel =
  | "lunch"
  | "break"
  | "admin"
  | "other";

export type StudioRecurringBreakRule = {
  id: string;
  studio_id: string;
  label: StudioRecurringBreakLabel;
  days_of_week: number[];
  start_local_time: string;
  end_local_time: string;
  active: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  practitioner_id: string | null;
};

export type StudioRecurringBreakOccurrence = {
  id: string;
  rule_id: string | null;
  studio_id: string;
  occurrence_date: string;
  starts_at: string;
  ends_at: string;
  created_at: string;
  practitioner_id: string | null;
};

export type StudioCalendarReservationKind =
  | "appointment"
  | "timed_block"
  | "full_day_blockout"
  | "recurring_break_occurrence";

export type StudioCalendarReservation = {
  id: string;
  studio_id: string;
  source_kind: StudioCalendarReservationKind;
  source_id: string;
  starts_at: string;
  ends_at: string;
  resource_key?: string;
  practitioner_id?: string | null;
};

export type Service = {
  id: string;
  studio_id: string;
  name: string;
  description: string | null;
  default_duration_minutes: number;
  price_cents: number | null;
  active: boolean;
  modality: string | null;
  sort_order: number;
  pre_care_instructions: string | null;
  calendar_color?: string | null;
  created_at: string;
  updated_at: string;
};

export type ServiceModality = "electrolysis" | "laser" | "consultation";
export const KNOWN_MODALITIES: ReadonlyArray<{
  value: ServiceModality;
  label: string;
}> = [
  { value: "electrolysis", label: "Electrolysis" },
  { value: "laser", label: "Laser" },
  { value: "consultation", label: "Consultation" },
];

export type AppointmentStatus =
  | "confirmed"
  | "cancelled"
  | "completed"
  | "no_show";

export type CancelledBy = "client" | "practitioner" | "owner";

export type Appointment = {
  id: string;
  studio_id: string;
  practitioner_id: string | null;
  client_id: string;
  service_id: string | null;
  starts_at: string;
  ends_at: string;
  duration_minutes: number;
  status: AppointmentStatus;
  notes: string | null;
  cancellation_reason: string | null;
  cancelled_at: string | null;
  cancelled_by: CancelledBy | null;
  created_at: string;
  updated_at: string;
  capacity_enabled?: boolean;
  booked_outside_availability?: boolean;
  created_by_practitioner_id?: string | null;
  cancelled_by_practitioner_id?: string | null;
  outside_availability_authorized_by_practitioner_id?: string | null;
  outside_availability_authorized_role?: string | null;
  outside_availability_authorized_at?: string | null;
  confirmation_sent_at: string | null;
  reminder_24h_sent_at: string | null;
  reminder_2h_sent_at: string | null;
  no_show_email_sent_at: string | null;
  confirmation_send_attempts: number;
  reminder_24h_send_attempts: number;
  reminder_2h_send_attempts: number;
  reminder_generation: number;
  no_show_email_send_attempts: number;
  postcare_email_sent_at: string | null;
  postcare_email_send_attempts: number;
  postcare_email_claimed_at: string | null;
  postcare_override_text?: string | null;
  postcare_skipped_at?: string | null;
  postcare_email_failed_at: string | null;
  postcare_email_last_error: string | null;
  postcare_email_last_attempt_at: string | null;
  cancellation_token_hash: string | null;
  referral_source: string | null;
  buffer_minutes_snapshot: number;
  blocked_ends_at: string;
  sms_confirmation_sent_at: string | null;
  sms_confirmation_send_attempts: number;
  sms_confirmation_claimed_at: string | null;
  sms_reminder_24h_sent_at: string | null;
  sms_reminder_24h_send_attempts: number;
  sms_reminder_24h_claimed_at: string | null;
  sms_reminder_2h_sent_at: string | null;
  sms_reminder_2h_send_attempts: number;
  sms_reminder_2h_claimed_at: string | null;
  sms_reminder_24h_fallback_due_at?: string | null;
  sms_reminder_2h_fallback_due_at?: string | null;
  sms_reminder_24h_fallback_starts_at?: string | null;
  sms_reminder_2h_fallback_starts_at?: string | null;
  confirmation_claimed_at: string | null;
  reminder_24h_claimed_at: string | null;
  reminder_2h_claimed_at: string | null;
  intake_reminder_7d_sent_at: string | null;
  intake_reminder_7d_send_attempts: number;
  intake_reminder_7d_claimed_at: string | null;
  intake_reminder_3d_sent_at: string | null;
  intake_reminder_3d_send_attempts: number;
  intake_reminder_3d_claimed_at: string | null;
  sync_version: number;
  rescheduled_from_appointment_id: string | null;
  rescheduled_to_appointment_id: string | null;
  cancellation_kind: string | null;

  created_by_receptionist_id?: string | null;
  cancelled_by_receptionist_id?: string | null;
};

export type SmsType = "confirmation" | "reminder_24h" | "reminder_2h";

export type ClientPortalMagicLink = {
  id: string;
  studio_id: string;
  client_id: string;
  token_hash: string;
  email_normalized: string;
  expires_at: string;
  consumed_at: string | null;
  created_at: string;
  created_ip_hash: string | null;
  user_agent_hash: string | null;
};

export type ClientPortalSession = {
  id: string;
  studio_id: string;
  client_id: string;
  session_token_hash: string;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
  last_seen_at: string | null;
};

export type ClientPortalMessageStatus = "draft" | "published" | "archived";

export type ClientPortalMessage = {
  id: string;
  studio_id: string;
  client_id: string;
  created_by_practitioner_id: string;
  subject: string;
  body: string;
  status: ClientPortalMessageStatus;
  published_at: string;
  client_reviewed_at: string | null;
  notification_email_sent_at: string | null;
  notification_email_error: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

export type ClientPortalMessageReplyCreatedBy = "client";

export type ClientPortalMessageReply = {
  id: string;
  studio_id: string;
  client_id: string;
  message_id: string;
  body: string;
  created_by: ClientPortalMessageReplyCreatedBy;
  practitioner_seen_at: string | null;
  notification_email_sent_at: string | null;
  notification_email_error: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

export type ConsentTemplateStatus = "draft" | "active" | "archived";
export type ConsentTemplateFormType =
  | "general"
  | "treatment_consent"
  | "policy_acknowledgement"
  | "card_authorization"
  | "photo_consent";

export type ConsentFormTemplate = {
  id: string;
  studio_id: string;
  title: string;
  description: string | null;
  body: string;
  form_type: ConsentTemplateFormType;
  version: number;
  status: ConsentTemplateStatus;
  is_live: boolean;
  booking_requirement?: "before_booking" | "after_booking" | "not_requested" | null;
  created_by_practitioner_id: string | null;
  created_at: string;
  updated_at: string;
};

export type ClientConsentSignatureResponse = "accepted" | "denied";

export type ClientConsentSignature = {
  id: string;
  studio_id: string;
  client_id: string;
  template_id: string;
  template_title_snapshot: string;
  template_body_snapshot: string;
  template_version: number;
  template_hash: string;
  signature_name: string;
  signed_at: string;
  ip_hash: string | null;
  user_agent_hash: string | null;
  created_at: string;
  response: ClientConsentSignatureResponse;
  response_label_snapshot: string | null;
};

export type ClientPaymentMethodStatus = "active" | "removed";
export type ClientPaymentMethodAddedVia = "portal" | "practitioner_recovery";

export type ClientPaymentMethod = {
  id: string;
  studio_id: string;
  client_id: string;
  stripe_account_id: string;
  stripe_livemode: boolean;
  stripe_customer_id: string;
  stripe_payment_method_id: string;
  stripe_setup_intent_id: string;
  brand: string;
  last4: string;
  exp_month: number;
  exp_year: number;
  status: ClientPaymentMethodStatus;
  card_authorization_signature_id: string | null;
  added_via: ClientPaymentMethodAddedVia;
  added_at: string;
  removed_at: string | null;
  created_at: string;
  updated_at: string;
};

export type AppointmentAudit = {
  id: string;
  appointment_id: string | null;
  studio_id: string;
  actor_type: "practitioner" | "client" | "system";
  actor_id: string | null;
  actor_practitioner_id: string | null;
  action: string;
  details: Record<string, unknown> | null;
  created_at: string;
};

export type Practitioner = {
  id: string;
  studio_id: string;
  user_id: string | null;
  display_name: string;
  email: string;
  role: PractitionerRole;
  active: boolean;
  color: string;
  terms_accepted_at: string | null;
  terms_version: string | null;
  privacy_accepted_at: string | null;
  privacy_version: string | null;
  calendar_feed_token_hash: string | null;
  default_machine_frequency: MachineFrequency | null;
  default_machine_id: string | null;
  default_machine_mode: string | null;
  created_at: string;

  last_public_assignment_at: string | null;
};

export type Client = {
  id: string;
  studio_id: string;
  name: string;
  preferred_name?: string | null;
  name_revision?: number;
  preferred_name_revision?: number;
  pronouns: string | null;
  date_of_birth: string | null;
  phone: string | null;
  sms_phone: string | null;
  email: string | null;
  address: string | null;
  fitzpatrick_type: FitzpatrickType | null;
  skin_notes: string | null;
  allergies: string | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  contraindications: Record<string, unknown> | null;
  photo_consent: boolean;
  notes: string | null;
  created_at: string;
  created_by: string | null;
  archived_at: string | null;
  archived_by: string | null;
  paused_at: string | null;
  paused_by: string | null;
  awaiting_first_booking: boolean;
  sms_consent_at: string | null;
  sms_consent_source: "public_booking" | "practitioner" | "import" | null;
  sms_opted_out_at: string | null;
  sms_opt_out_source: "twilio_stop" | "practitioner" | null;
  normalized_email: string | null;
  pending_email?: string | null;
  first_visit_isolated_at?: string | null;
  first_visit_match_client_id?: string | null;
  first_visit_linked_client_id?: string | null;
  first_visit_linked_at?: string | null;

  portrait_image_id: string | null;
};

export type ClinicalNoteKind = "consultation" | "skin_hair_analysis";

export type ClientClinicalNote = {
  id: string;
  client_id: string;
  studio_id: string;
  practitioner_id: string;
  kind: ClinicalNoteKind;
  body: string;
  areas: string[];
  occurred_at: string;
  supersedes_note_id: string | null;
  created_at: string;
};

export type ClinicalNoteWithAuthor = ClientClinicalNote & {
  author_name: string | null;
  is_superseded: boolean;
};

export type ApilusModality =
  | "Multiplex"
  | "Microflash"
  | "Picoflash"
  | "Synchro"
  | "Thermoflash"
  | "Meloflash"
  | "Evolublend"
  | "Omniblend"
  | "Picoblend"
  | "Synchroblend"
  | "Multiblend";

export type ProbeType =
  | "Stainless steel regular"
  | "Stainless steel gold"
  | "IBL"
  | "ITH";
export type MachineFrequency = "13.56 MHz" | "27.12 MHz";

export type SessionRecordStatus = "draft" | "finalized" | "void";
export type SessionRecordOrigin = "native" | "legacy";
export type SessionLegacyClassification =
  | "clearly_completed"
  | "clearly_incomplete"
  | "ambiguous";

export type SnapshotVersionType = "original" | "correction";
export type ClinicalAmendmentType =
  | "late_note"
  | "clarification"
  | "missing_detail"
  | "photo"
  | "other";

export type ClinicalRecordSnapshotMeta = {
  id: string;
  studio_id: string;
  session_id: string;
  version_no: number;
  content_hash: string;
  hash_algorithm: string;
  canonicalization_version: number;
  finalized_by: string | null;
  finalized_at: string;
  version_type: SnapshotVersionType;
  supersedes_snapshot_id: string | null;
  correction_reason: string | null;
  corrected_by: string | null;
  corrected_by_display_name: string | null;
  corrected_at: string | null;
  created_at: string;
};

export type ClinicalRecordAmendment = {
  id: string;
  studio_id: string;
  session_id: string;
  applies_to_snapshot_id: string;
  amendment_type: ClinicalAmendmentType;
  reason: string;
  body: string | null;
  structured_addition: Record<string, unknown> | null;
  linked_entity_type: string | null;
  linked_entity_id: string | null;
  authored_by: string;
  authored_by_display_name: string | null;
  authored_at: string;
  content_hash: string;
  created_at: string;
};

export type ClinicalAuditEvent = {
  id: string;
  studio_id: string;
  session_id: string;
  operation_type: "correction" | "amendment";
  actor_practitioner_id: string;
  actor_display_name: string | null;
  record_version_before: number | null;
  record_version_after: number | null;
  snapshot_id: string | null;
  previous_snapshot_id: string | null;
  amendment_id: string | null;
  affected_entity_type: string | null;
  affected_entity_ids: string[] | null;
  reason: string | null;
  occurred_at: string;
};

export type Session = {
  id: string;
  studio_id: string;
  client_id: string;
  practitioner_id: string;
  performed_by_practitioner_id: string | null;
  modality: Modality;
  started_at: string;
  started_at_original: string;
  ended_at: string | null;
  session_notes: string | null;
  price_paid_cents: number | null;
  created_at: string;
  record_status: SessionRecordStatus;
  record_origin: SessionRecordOrigin;
  legacy_classification: SessionLegacyClassification | null;
  finalized_at: string | null;
  finalized_by: string | null;
  record_version: number;
  current_snapshot_id: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  delete_reason: string | null;
  treatment_plan_id: string | null;
  appointment_id: string | null;
  next_session_note: string | null;
  aftercare_and_risks_explained_at: string | null;
  aftercare_and_risks_explained_by: string | null;
  chart_completed_at: string | null;
  chart_completed_by: string | null;
  chart_completion_tracked: boolean;
};

export type TreatmentPlanStatus = "active" | "closed";

export type TreatmentPlan = {
  id: string;
  client_id: string;
  studio_id: string;
  name: string;
  suggested_visit_count: number;
  status: TreatmentPlanStatus;
  created_by_practitioner_id: string | null;
  closed_by_practitioner_id: string | null;
  created_at: string;
  closed_at: string | null;
  budget_notes: string | null;
  practitioner_notes: string | null;
  treatment_goal_minutes_override: number | null;
  primary_area: string | null;
  treatment_areas: string[] | null;
  estimated_timeline_months_min: number | null;
  estimated_timeline_months_max: number | null;
};

export type ClientBudgetContext = {
  client_id: string;
  studio_id: string;
  budget_level: ClientBudgetLevel | null;
  budget_notes: string;
  updated_by_practitioner_id: string | null;
  created_at: string;
  updated_at: string;
};

export type TreatmentPlanStageHowOftenUnit =
  | "weekly"
  | "every_2_weeks"
  | "monthly";
export type TreatmentPlanStageLengthUnit = "weeks" | "months";

export type TreatmentPlanStage = {
  id: string;
  plan_id: string;
  studio_id: string;
  sort_order: number;
  name: string | null;
  how_often_unit: TreatmentPlanStageHowOftenUnit;
  visit_length_minutes: number;
  stage_length_value: number;
  stage_length_unit: TreatmentPlanStageLengthUnit;
  notes: string | null;
  created_at: string;
  updated_at: string;
};

export type SessionAudit = {
  id: string;
  session_id: string;
  edited_by_practitioner_id: string | null;
  field: string;
  old_value: string | null;
  new_value: string | null;
  edited_at: string;
};

export type ElectrolysisEntry = {
  id: string;
  session_id: string;
  area: string;
  areas: string[] | null;
  probe_size: string | null;
  probe_lot_id: string | null;
  mode: ElectrolysisMode | null;
  intensity: number | null;
  duration_seconds: number | null;
  pulse_count: number | null;
  pulse_delay_seconds: number | null;
  comments: string | null;
  observation_chips: string[];
  apilus_modality: ApilusModality | null;
  energy_level: number | null;
  minutes_performed: number | null;
  probe_type: ProbeType | null;
  machine_frequency: MachineFrequency | null;
  hairs_treated: number | null;
  block_id: string | null;
  created_at: string;
  galvanic_ma: number | null;
  galvanic_duration_seconds: number | null;
  galvanic_intensity_percent: number | null;
  thermolysis_intensity_percent: number | null;
  thermolysis_duration_seconds: number | null;
  units_of_lye: number | null;
  deleted_at: string | null;
  deleted_by: string | null;
  delete_reason: string | null;
};

export type SessionMode = ElectrolysisMode;

export type SessionBlockSide =
  | "center"
  | "left"
  | "right"
  | "bilateral"
  | "n/a";

export type SessionBlockArea = {
  id: string;
  session_block_id: string;
  studio_id: string;
  area: string;
  laterality: "left" | "right" | "bilateral" | "midline" | "not_applicable";
  display_order: number;
  created_at: string;
};

export type SessionBlock = {
  id: string;
  studio_id: string;
  session_id: string;
  sort_order: number;
  block_name: string | null;
  block_notes: string | null;
  mode: SessionMode | null;
  apilus_modality: ApilusModality | null;
  energy_level: number | null;
  minutes_performed: number | null;
  probe_type: ProbeType | null;
  probe_size: string | null;
  machine_frequency: MachineFrequency | null;
  started_at: string | null;
  ended_at: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  delete_reason: string | null;
  created_at: string;
  updated_at: string;
  primary_area: string | null;
  side: SessionBlockSide | null;
  custom_area_detail: string | null;
  probe_key: string | null;
  probe_brand: string | null;
  probe_material: string | null;
  probe_piece_type: string | null;
  probe_shank: string | null;
  probe_size_value: string | null;
  probe_length: string | null;
  probe_label: string | null;
  probe_lot_number: string | null;
  tolerance_rating: number | null;
  reaction_type: string | null;
  reaction_notes: string | null;
  caution_for_next_session: boolean;
  caution_note: string | null;
  machine_profile_id: string | null;
  studio_machine_id: string | null;
  machine_mode_key: string | null;
  numbing_status: NumbingStatus | null;
  numbing_notes: string | null;
  probe_lot_confirmed: boolean;
  probe_inventory_item_id: string | null;
};

export type LaserEntry = {
  id: string;
  session_id: string;
  zone: string;
  session_number: number | null;
  equipment_params: Record<string, unknown> | null;
  observation_notes: string | null;
  ejection_results: string | null;
  created_at: string;
  deleted_at: string | null;
  deleted_by: string | null;
  delete_reason: string | null;
};

export type ProbeLot = {
  id: string;
  studio_id: string;
  probe_size: string;
  lot_number: string | null;
  expiry_date: string | null;
  active: boolean;
  notes: string | null;
  created_at: string;
};

export type ClientPricing = {
  id: string;
  studio_id: string;
  client_id: string | null;
  service_name: string;
  price_cents: number;
  notes: string | null;
  effective_from: string;
};

export type Photo = {
  id: string;
  studio_id: string;
  client_id: string;
  session_id: string | null;
  area: string | null;
  storage_path: string;
  photo_type: PhotoType | null;
  taken_at: string;
};

export type TreatmentImage = {
  id: string;
  studio_id: string;
  client_id: string;
  session_id: string | null;
  session_block_id: string | null;
  storage_bucket: string;
  storage_path: string;
  original_filename: string | null;
  content_type: string;
  size_bytes: number;
  uploaded_by: string | null;
  practitioner_note: string | null;
  capture_stage: "before" | "after" | null;
  photo_title: string | null;
  photo_area: string | null;
  photo_side: SessionBlockSide | null;
  photo_taken_on: string | null;
  gallery_stage: "before" | "after" | "other" | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  deleted_by: string | null;

};

export type InvitationStatus = "pending" | "accepted" | "revoked" | "expired";

export type PendingInvitation = {
  id: string;
  studio_id: string;
  email: string;
  invited_by: string | null;
  role: InvitationRole;
  display_name: string | null;
  status: InvitationStatus;
  created_at: string;
  accepted_at: string | null;
  expires_at?: string;
};

export type ClientPinnedNote = {
  id: string;
  client_id: string;
  studio_id: string;
  text: string;
  created_by_practitioner_id: string | null;
  created_at: string;
};

export type ClientPersonalNotes = {
  id: string;
  client_id: string;
  studio_id: string;
  personal_notes: string;
  private_warnings: string;
  updated_by_practitioner_id: string | null;
  created_at: string;
  updated_at: string;
};

export type ClientTag = {
  id: string;
  studio_id: string;
  client_id: string;
  label: string;
  color: string | null;
  created_at: string;
  created_by: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  delete_reason: string | null;
};

export type IntakeStatus = "in_progress" | "submitted" | "reviewed";

export type ClientIntakeForm = {
  questionnaire_snapshot: unknown | null;
  revision: string | number;
  id: string;
  studio_id: string;
  client_id: string;
  status: IntakeStatus;
  current_step: number;
  responses: Record<string, unknown>;
  started_at: string;
  submitted_at: string | null;
  reviewed_at: string | null;
  reviewed_by: string | null;
  practitioner_notes: string | null;
  deleted_at: string | null;
  requested_at: string | null;
  requested_by: string | null;
  intake_link_last_sent_at: string | null;
  intake_link_expires_at: string | null;
  intake_link_send_count: number;
  created_at: string;
  updated_at: string;
};

export type AuditLog = {
  id: string;
  studio_id: string;
  actor_id: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
};

export type PractitionerNotificationEventType =
  | "new_booking"
  | "appointment_cancelled"
  | "appointment_rescheduled"
  | "intake_submitted"
  | "card_added"
  | "card_replaced"
  | "waitlist_offer_declined"
  | "waitlist_withdrawal_requested"
  | "texting_ready"
  | "texting_needs_changes"
  | "texting_update";

export type PractitionerNotification = {
  id: string;
  studio_id: string;
  practitioner_id: string | null;
  event_type: string;
  title: string;
  body: string | null;
  appointment_id: string | null;
  client_id: string | null;
  href: string | null;
  read_at: string | null;
  created_at: string;
  dedupe_key: string | null;
};

export type RecordKeepingSterileItem = {
  id: string;
  studio_id: string;
  date_purchased: string;
  item_description: string;
  manufacturer_name: string;
  amount_purchased: string;
  lot_number: string;
  expiry_date: string | null;
  notes: string | null;
  created_by_practitioner_id: string | null;
  created_at: string;
  updated_at: string;
  probe_key: string | null;
  date_discarded: string | null;
  used_up_on: string | null;
  used_up_by_practitioner_id: string | null;
};

export type RecordKeepingDisinfectant = {
  id: string;
  studio_id: string;
  date_prepared: string;
  disinfectant_name: string;
  concentration: string;
  date_discarded: string | null;
  discard_due_date: string | null;
  operator_practitioner_id: string | null;
  operator_name: string;
  notes: string | null;
  created_by_practitioner_id: string | null;
  created_at: string;
  updated_at: string;
};

export type RecordKeepingExposureIncident = {
  id: string;
  studio_id: string;
  incident_date: string;
  exposed_person_full_name: string;
  exposed_person_address: string;
  exposed_person_phone: string;
  exposure_details: string;
  action_taken: string;
  staff_involved_name: string;
  notes: string | null;
  created_by_practitioner_id: string | null;
  created_at: string;
  updated_at: string;
};

export type RecordKeepingAuditEvent = {
  id: string;
  studio_id: string;
  record_type:
    | "sterile_item"
    | "disinfectant"
    | "exposure_incident"
    | "session_aftercare"
    | "session_block_probe_lot";
  record_id: string;
  action:
    | "created"
    | "updated"
    | "aftercare_marked"
    | "aftercare_cleared"
    | "probe_lot_updated";
  changed_fields: string[];
  changes: Record<string, { old: unknown; new: unknown }>;
  actor_practitioner_id: string | null;
  actor_user_id: string | null;
  actor_display_name: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
};

export type ImportSourceType =
  | "paper_card"
  | "jane"
  | "fresha"
  | "spreadsheet"
  | "other";

export type ImportBatch = {
  id: string;
  studio_id: string;
  source_type: ImportSourceType;
  source_system: string | null;
  source_label: string | null;
  row_count: number | null;
  created_by: string | null;
  created_at: string;
  completed_at: string | null;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  updated_at: string;
};

export type ImportedTreatmentMemory = {
  id: string;
  studio_id: string;
  client_id: string;
  import_batch_id: string;
  source_type: ImportSourceType;
  source_system: string | null;
  source_label: string | null;
  source_row_number: number | null;
  occurred_on: string | null;
  occurred_on_text: string | null;
  treatment_area_text: string | null;
  modality: string | null;
  method_or_machine: string | null;
  probe_type: string | null;
  probe_size: string | null;
  probe_lot: string | null;
  tolerance_text: string | null;
  reaction_text: string | null;
  caution_note: string | null;
  next_visit_note: string | null;
  aftercare_marked: boolean | null;
  imported_note: string | null;
  imported_by: string | null;
  imported_at: string;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  created_at: string;
  updated_at: string;
};

export type ImportedTreatmentMemoryAuditEvent = {
  id: string;
  studio_id: string;
  record_type: "import_batch" | "imported_treatment_memory";
  record_id: string;
  action: "created" | "updated";
  changed_fields: string[];
  changes: Record<string, { old: unknown; new: unknown }>;
  actor_practitioner_id: string | null;
  actor_user_id: string | null;
  actor_display_name: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
};

export type CalendarEventLinkSyncStatus =
  | "pending"
  | "synced"
  | "conflict"
  | "error"
  | "deleted";

export type CalendarEventLink = {
  id: string;
  studio_id: string;
  connection_id: string;
  hone_entity_type: "appointment" | "timed_block";
  hone_entity_id: string;
  google_calendar_id: string;
  google_event_id: string | null;
  google_ical_uid: string | null;
  source_system: "hone" | "google";
  last_hone_version: number;
  google_etag: string | null;
  sync_status: CalendarEventLinkSyncStatus;
  last_sync_direction: "hone_to_google" | "google_to_hone" | null;
  last_synced_at: string | null;
  last_error_code: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
};

export type CalendarSyncOutboxOpType =
  | "event.create"
  | "event.update"
  | "event.delete"
  | "full.resync";

export type CalendarSyncOutboxStatus = "pending" | "processing" | "done" | "dead";

export type CalendarSyncOutbox = {
  id: string;
  studio_id: string;
  connection_id: string;
  op_type: CalendarSyncOutboxOpType;
  hone_entity_type: "appointment" | "timed_block" | null;
  hone_entity_id: string | null;
  payload: Record<string, unknown>;
  idempotency_key: string;
  status: CalendarSyncOutboxStatus;
  priority: number;
  attempts: number;
  max_attempts: number;
  next_attempt_at: string;
  claimed_at: string | null;
  claim_token: string | null;
  lease_expires_at: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
  processed_at: string | null;
  created_at: string;
  updated_at: string;
};
