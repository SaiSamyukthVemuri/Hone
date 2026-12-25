import {
  CLINICAL_NOTES_CSV_FILENAME,
  CLINICAL_NOTES_CSV_HEADERS,
} from "@/lib/export/clinical-notes";


export const CUSTOMER_RESOURCE_SCHEMA = "public" as const;
export const STORAGE_RESOURCE_PREFIX = "storage:" as const;

export const NON_CUSTOMER_SCHEMAS: Readonly<Record<string, string>> = {
  books_internal: "Books integrity functions only. Studio records belong in the public schema and private receipt bucket.",
  auth: "Supabase Auth. Platform-owned identity tables; a studio owns no row here.",
  storage:
    "Supabase Storage internals. The BUCKETS are enumerated as resources; the object bookkeeping tables are platform-owned.",
  realtime: "Supabase Realtime internals.",
  _realtime: "Supabase Realtime internals.",
  supabase_migrations: "Migration bookkeeping. Hone's deployment record, not studio content.",
  supabase_functions: "Edge function internals.",
  extensions: "Installed PostgreSQL extensions.",
  graphql: "pg_graphql internals.",
  graphql_public: "pg_graphql internals.",
  net: "pg_net internals.",
  vault: "Supabase Vault. Secret storage; exporting it is precisely the thing never to do.",
  pgbouncer: "Connection-pooler internals.",
  cron: "pg_cron internals.",
  pgsodium: "pgsodium key management. Secret material.",
  information_schema: "SQL standard catalog.",
};


export type SourceCountCheck =
  | { readonly kind: "studio_scoped" }
  | { readonly kind: "via_parent"; readonly parent: string; readonly reason: string }
  | { readonly kind: "none"; readonly reason: string };

export type ColumnExclusionReason =
  | "tenant_key"
  | "delivery_mechanics"
  | "security_material"
  | "internal_state"
  | "retired_capability"
  | "pii_duplication"
  | "pending_review";

export type ExcludedColumn = {
  readonly column: string;
  readonly reason: ColumnExclusionReason;
  readonly note?: string;
};

export type EmittedAs = {
  readonly headers: readonly string[];
  readonly note: string;
};

export type ExportedDisposition = {
  readonly kind: "exported";
  readonly file: string;
  readonly csvHeaders: readonly string[];
  readonly includedColumns: readonly string[];
  readonly excludedColumns: readonly ExcludedColumn[];
  readonly emittedAs?: Readonly<Record<string, EmittedAs>>;
  readonly derivedHeaders?: Readonly<Record<string, string>>;
  readonly rowScope: string;
  readonly sourceCountCheck: SourceCountCheck;
  readonly description: string;
  readonly rpcSource?: RpcSourceDeclaration;
};

export type RpcSourceDeclaration = {
  readonly fn: string;
  readonly keyColumn: string;
  readonly returns: readonly string[];
  readonly notEmitted?: Readonly<Record<string, string>>;
};

export type ExclusionCategory =
  | "security"
  | "platform"
  | "derived"
  | "dead"
  | "deliberate_privacy";

export type ExcludedDisposition = {
  readonly kind: "excluded";
  readonly category: ExclusionCategory;
  readonly reason: string;
};

export type PendingDisposition = {
  readonly kind: "pending";
  readonly ticket: string;
  readonly tier: 1 | 2;
  readonly fieldReviewRequired?: boolean;
  readonly reason: string;
};

export type ResourceDisposition =
  | ExportedDisposition
  | ExcludedDisposition
  | PendingDisposition;


export const EXPORT_RESOURCE_REGISTRY: Readonly<Record<string, ResourceDisposition>> = {
  clients: {
    kind: "exported",
    file: "clients.csv",
    csvHeaders: [
      "id",
      "name",
      "pronouns",
      "date_of_birth",
      "fitzpatrick_type",
      "allergies",
      "skin_notes",
      "emergency_contact_name",
      "emergency_contact_phone",
      "email",
      "phone",
      "created_at",
      "address",
      "contraindications",
      "photo_consent",
      "sms_consent_at",
      "sms_consent_source",
      "sms_opted_out_at",
      "sms_opt_out_source",
      "archived_at",
    ],
    includedColumns: [
      "id",
      "name",
      "pronouns",
      "date_of_birth",
      "fitzpatrick_type",
      "allergies",
      "skin_notes",
      "emergency_contact_name",
      "emergency_contact_phone",
      "email",
      "phone",
      "created_at",
      "address",
      "contraindications",
      "photo_consent",
      "sms_consent_at",
      "sms_consent_source",
      "sms_opted_out_at",
      "sms_opt_out_source",
      "archived_at",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
      { column: "notes", reason: "pending_review", note: "General client note text." },
      { column: "created_by", reason: "pending_review", note: "Creator attribution; belongs with the wider actor-attribution export decision." },
      { column: "normalized_email", reason: "internal_state", note: "Generated from email, which is exported; a second copy carries no new fact." },
      { column: "sms_phone", reason: "internal_state", note: "Generated from exported `phone`; carries no additional customer fact and exists to support canonical SMS routing/eligibility. Same call as normalized_email: the export preserves the AUTHORED customer value, never a second generated copy of it. Migration 0199 added the column as `generated always as (public.sms_normalized_phone(phone)) stored`." },
      { column: "archived_by", reason: "pending_review", note: "Archive attribution; see archived_at." },
      { column: "paused_at", reason: "pending_review", note: "0559: when the client was paused. Adding a CSV column changes the export contract, so it is decided with the export file map, not as a side effect of the migration." },
      { column: "paused_by", reason: "pending_review", note: "0559: pause attribution; see paused_at." },
      { column: "portrait_image_id", reason: "pending_review", note: "0231 identification-portrait pointer to one of the client's own treatment_images rows; it travels with the treatment-photo export decision, not as a bare id." },
      { column: "preferred_name", reason: "pending_review", note: "0258: the name the client goes by. Studio-owned client data that belongs in this file; adding a CSV column changes the export contract (0242 file map), so it is decided with the legal identity work, not as a side effect of the migration." },
      { column: "name_revision", reason: "internal_state", note: "0281: a counter that rises when the client's name changes, used only to detect a stale save; it is not a customer fact." },
      { column: "preferred_name_revision", reason: "internal_state", note: "0281: the same stale-save counter for the preferred name; not a customer fact." },
      { column: "awaiting_first_booking", reason: "internal_state", note: "0470: controls the first-booking workflow for a client who verified an email link; the confirmed visit clears it." },
      { column: "first_visit_isolated_at", reason: "internal_state", note: "0471: marks a client created by the inline first-visit booking so its booking session can only reach that client; a workflow marker, not a customer fact." },
      { column: "first_visit_match_client_id", reason: "internal_state", note: "0495: points an isolated first-visit client at the existing client whose email it typed, so a verified sign-in can link them; a workflow pointer, not a customer fact." },
      { column: "first_visit_linked_client_id", reason: "internal_state", note: "0495: the existing client an isolated first visit was linked to after a verified sign-in; link provenance for staff, not a customer fact." },
      { column: "first_visit_linked_at", reason: "internal_state", note: "0495: when that verified-sign-in link happened; link provenance, not a customer fact." },
      { column: "pending_email", reason: "pending_review", note: "0471: the address a first-visit client typed when it already belonged to another client of the studio. The studio does not get it in clients.csv; adding a CSV column changes the export contract (0242 file map), so it is decided with the duplicate-client review." },
    ],
    sourceCountCheck: { kind: "studio_scoped" },
    rowScope: "Every client row this studio holds is exported, archived clients included — the read does not filter on archived_at — and archived_at IS emitted, so archived state stays distinguishable from active.",
    description:
      "Client master list with names, contact info, allergies, skin notes, Fitzpatrick type, emergency contacts.",
  },

  sessions: {
    kind: "exported",
    file: "sessions.csv",
    csvHeaders: [
      "id",
      "client_id",
      "practitioner_id",
      "performed_by_practitioner_id",
      "modality",
      "started_at",
      "ended_at",
      "price_paid_cents",
      "session_notes",
      "created_at",
      "appointment_id",
      "treatment_plan_id",
      "started_at_original",
      "next_session_note",
      "aftercare_and_risks_explained_at",
      "record_origin",
      "legacy_classification",
    ],
    includedColumns: [
      "id",
      "client_id",
      "practitioner_id",
      "performed_by_practitioner_id",
      "modality",
      "started_at",
      "ended_at",
      "price_paid_cents",
      "session_notes",
      "created_at",
      "appointment_id",
      "treatment_plan_id",
      "started_at_original",
      "next_session_note",
      "aftercare_and_risks_explained_at",
      "record_origin",
      "legacy_classification",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
      { column: "deleted_at", reason: "internal_state", note: "Constant NULL for every exported row: the read filters deleted_at IS NULL. Soft-deleted sessions are a ROW-scope gap, recorded in rowScope." },
      { column: "deleted_by", reason: "internal_state", note: "See deleted_at." },
      { column: "delete_reason", reason: "internal_state", note: "See deleted_at." },
      { column: "aftercare_and_risks_explained_by", reason: "pending_review", note: "Aftercare/risk disclosure attribution." },
      { column: "chart_completed_at", reason: "pending_review", note: "Chart completion state (migration 0558). Not exported until its field review." },
      { column: "chart_completed_by", reason: "pending_review", note: "Chart completion attribution (migration 0558)." },
      { column: "chart_completion_tracked", reason: "internal_state", note: "False for sessions that existed before chart completion was tracked; workflow bookkeeping only." },
      { column: "record_status", reason: "retired_capability", note: "Signed/finalized clinical records were retired by migration 0159." },
      { column: "finalized_at", reason: "retired_capability", note: "Retired by 0159." },
      { column: "finalized_by", reason: "retired_capability", note: "Retired by 0159." },
      { column: "record_version", reason: "retired_capability", note: "Retired by 0159." },
      { column: "current_snapshot_id", reason: "retired_capability", note: "Retired by 0159." },
    ],
    sourceCountCheck: { kind: "studio_scoped" },
    rowScope: "Sessions with deleted_at IS NULL. A soft-deleted session, and every entry beneath it, is absent from the export.",
    description:
      "One row per session: client, performer, started_at, ended_at, price_paid_cents, session_notes.",
  },

  electrolysis_entries: {
    kind: "exported",
    file: "electrolysis_entries.csv",
    csvHeaders: [
      "id",
      "session_id",
      "area",
      "areas",
      "probe_size",
      "probe_lot_id",
      "mode",
      "intensity",
      "duration_seconds",
      "pulse_count",
      "comments",
      "created_at",
      "block_id",
      "energy_level",
      "apilus_modality",
      "machine_frequency",
      "minutes_performed",
      "probe_type",
      "hairs_treated",
      "galvanic_ma",
      "galvanic_duration_seconds",
      "galvanic_intensity_percent",
      "thermolysis_intensity_percent",
      "thermolysis_duration_seconds",
      "units_of_lye",
      "observation_chips",
      "block_primary_area",
      "block_side",
      "block_areas",
      "block_custom_area_detail",
      "probe_key",
      "probe_brand",
      "probe_material",
      "probe_piece_type",
      "probe_shank",
      "probe_size_value",
      "probe_length",
      "probe_label",
      "pulse_delay_seconds",
      "deleted_at",
      "block_areas_label",
    ],
    includedColumns: [
      "id",
      "session_id",
      "area",
      "areas",
      "probe_size",
      "probe_lot_id",
      "mode",
      "intensity",
      "duration_seconds",
      "pulse_count",
      "comments",
      "created_at",
      "block_id",
      "energy_level",
      "apilus_modality",
      "machine_frequency",
      "minutes_performed",
      "probe_type",
      "hairs_treated",
      "galvanic_ma",
      "galvanic_duration_seconds",
      "galvanic_intensity_percent",
      "thermolysis_intensity_percent",
      "thermolysis_duration_seconds",
      "units_of_lye",
      "observation_chips",
      "pulse_delay_seconds",
      "deleted_at",
    ],
    excludedColumns: [
      { column: "deleted_by", reason: "pending_review", note: "See deleted_at." },
      { column: "delete_reason", reason: "pending_review", note: "See deleted_at." },
    ],
    sourceCountCheck: { kind: "via_parent", parent: "sessions", reason: "The table carries no studio_id (RLS reaches it through the parent session), so no safe studio-scoped count query exists. Rows are filtered against the exported session ids, so completeness follows the sessions check." },
    derivedHeaders: {
      block_primary_area: "session_blocks.primary_area, joined by block_id",
      block_side: "session_blocks.side, joined by block_id",
      block_areas: "session_block_areas for the block as stored (for example Left upper_lip), joined with semicolons",
      block_areas_label: "the same areas as readable labels (for example Left Upper lip), joined with semicolons; appended last so earlier columns keep their positions",
      block_custom_area_detail: "session_blocks.custom_area_detail, joined by block_id",
      probe_key: "session_blocks.probe_key, joined by block_id",
      probe_brand: "session_blocks.probe_brand, joined by block_id",
      probe_material: "session_blocks.probe_material, joined by block_id",
      probe_piece_type: "session_blocks.probe_piece_type, joined by block_id",
      probe_shank: "session_blocks.probe_shank, joined by block_id",
      probe_size_value: "session_blocks.probe_size_value, joined by block_id",
      probe_length: "session_blocks.probe_length, joined by block_id",
      probe_label: "session_blocks.probe_label, joined by block_id",
    },
    rowScope: "Entries whose parent session is in sessions.csv. The entry's own soft-delete state is NOT filtered — a soft-deleted entry is still exported, so the archive stays historical — and it IS emitted, as deleted_at, so a soft-deleted entry is distinguishable from a live one.",
    description:
      "Every electrolysis entry with area, mode, energy level, modality, machine frequency, pulse count, hairs treated, blend/galvanic and thermolysis readings (galvanic mA/duration/intensity, thermolysis intensity/duration, units of lye), the structured probe (brand, material, piece type, shank, size, length), the treatment area (primary area, side, specifics), structured observation chips, and free-text comments.",
  },

  laser_entries: {
    kind: "exported",
    file: "laser_entries.csv",
    csvHeaders: [
      "id",
      "session_id",
      "zone",
      "treatment_number",
      "fluence",
      "pulse_width",
      "spot_size",
      "observation_notes",
      "created_at",
      "ejection_results",
      "deleted_at",
    ],
    includedColumns: [
      "id",
      "session_id",
      "zone",
      "session_number",
      "equipment_params",
      "observation_notes",
      "created_at",
      "ejection_results",
      "deleted_at",
    ],
    excludedColumns: [
      { column: "deleted_by", reason: "pending_review", note: "See deleted_at." },
      { column: "delete_reason", reason: "pending_review", note: "See deleted_at." },
    ],
    sourceCountCheck: { kind: "via_parent", parent: "sessions", reason: "The table carries no studio_id (RLS reaches it through the parent session), so no safe studio-scoped count query exists. Rows are filtered against the exported session ids, so completeness follows the sessions check." },
    emittedAs: {
      session_number: { headers: ["treatment_number"], note: "Emitted under the practitioner-facing name." },
      equipment_params: { headers: ["fluence", "pulse_width", "spot_size"], note: "The jsonb blob is FLATTENED into three top-level columns so a spreadsheet shows plain fields. Any key the blob holds beyond these three does not reach the CSV." },
    },
    rowScope: "Entries whose parent session is in sessions.csv. The entry's own soft-delete state is NOT filtered — a soft-deleted entry is still exported, so the archive stays historical — and it IS emitted, as deleted_at, so a soft-deleted entry is distinguishable from a live one.",
    description:
      "Every laser entry with zone, fluence, pulse width, treatment number, observations.",
  },

  practitioners: {
    kind: "exported",
    file: "practitioners.csv",
    csvHeaders: [
      "id",
      "display_name",
      "email",
      "role",
      "active",
      "created_at",
      "color",
      "default_machine_frequency",
    ],
    includedColumns: [
      "id",
      "display_name",
      "email",
      "role",
      "active",
      "created_at",
      "color",
      "default_machine_frequency",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
      { column: "user_id", reason: "internal_state", note: "Supabase auth user identifier. Platform identity, not studio content." },
      { column: "terms_accepted_at", reason: "internal_state", note: "Hone platform agreement acceptance, not studio-owned client content." },
      { column: "terms_version", reason: "internal_state", note: "See terms_accepted_at." },
      { column: "privacy_accepted_at", reason: "internal_state", note: "See terms_accepted_at." },
      { column: "privacy_version", reason: "internal_state", note: "See terms_accepted_at." },
      { column: "calendar_feed_token_hash", reason: "security_material", note: "Calendar-feed credential material. Never exported." },
      { column: "last_public_assignment_at", reason: "internal_state", note: "0222 fair-assignment bookkeeping: when public booking last assigned this practitioner, read only by create_public_appointment_v2's ordering. It is a scheduling-fairness cursor, not studio-owned content, and it describes Hone's assignment mechanism rather than anything the studio recorded. Exporting it would invite reading it as an activity history, which it is not: NULL means NEVER RECORDED rather than never assigned, it is written only for capacity-ON assignments, and every legacy studio's rows are therefore empty. The practitioner's real activity is already exported through appointments and sessions." },
      { column: "default_machine_id", reason: "pending_review", note: "Migration 0223. A UI default, not a treatment record: what was actually used is on treatment_setup_readings. It is also an opaque uuid pointing at studio_machines, whose own export disposition is still pending, so emitting it would hand a studio an identifier it cannot resolve inside the archive. Unlike default_machine_frequency below, it is not self-describing. Revisit with the MPX-02 export decision." },
      { column: "default_machine_mode", reason: "pending_review", note: "Migration 0223. The mode half of the same UI default, meaningful only alongside default_machine_id. Held with it rather than emitted on its own." },
    ],
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database. Adding the check is later work; declaring the gap here is what stops the manifest reading as though every file were verified." },
    rowScope:
      "Every practitioner row this studio holds, ACTIVE AND INACTIVE. Tenant scope is studio_id and nothing else: the read carries no `active` predicate. Inactive rows are in scope deliberately, because service_practitioners rows survive a practitioner's deactivation by design (0134 - removal is a separate, explicit action), so an active-only read left service_practitioners.csv and historical session rows naming a practitioner_id that appeared in no file. The `active` column is emitted, so a deactivated practitioner is exported and honestly labelled rather than presented as current.",
    description:
      "Practitioners at your studio, with role and active flag.",
  },

  client_pricing: {
    kind: "exported",
    file: "client_pricing.csv",
    csvHeaders: [
      "id",
      "client_id",
      "service_name",
      "price_cents",
      "notes",
      "effective_from",
    ],
    includedColumns: [
      "id",
      "client_id",
      "service_name",
      "price_cents",
      "notes",
      "effective_from",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
    ],
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database. Adding the check is later work; declaring the gap here is what stops the manifest reading as though every file were verified." },
    rowScope: "Every custom price row this studio holds.",
    description:
      "Per-client custom pricing.",
  },

  appointments: {
    kind: "exported",
    file: "appointments.csv",
    csvHeaders: [
      "id",
      "client_id",
      "client_name",
      "practitioner_id",
      "practitioner_name",
      "service_id",
      "service_name",
      "starts_at",
      "ends_at",
      "duration_minutes",
      "status",
      "notes",
      "cancellation_reason",
      "cancelled_at",
      "cancelled_by",
      "created_at",
      "updated_at",
      "referral_source",
      "rescheduled_from_appointment_id",
      "rescheduled_to_appointment_id",
      "cancellation_kind",
      "booked_outside_availability",
    ],
    includedColumns: [
      "id",
      "client_id",
      "practitioner_id",
      "service_id",
      "starts_at",
      "ends_at",
      "duration_minutes",
      "status",
      "notes",
      "cancellation_reason",
      "cancelled_at",
      "cancelled_by",
      "created_at",
      "updated_at",
      "referral_source",
      "rescheduled_from_appointment_id",
      "rescheduled_to_appointment_id",
      "cancellation_kind",
      "booked_outside_availability",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
      { column: "confirmation_sent_at", reason: "delivery_mechanics" },
      { column: "reminder_24h_sent_at", reason: "delivery_mechanics" },
      { column: "reminder_2h_sent_at", reason: "delivery_mechanics" },
      { column: "no_show_email_sent_at", reason: "delivery_mechanics" },
      { column: "confirmation_send_attempts", reason: "delivery_mechanics" },
      { column: "reminder_24h_send_attempts", reason: "delivery_mechanics" },
      { column: "reminder_2h_send_attempts", reason: "delivery_mechanics" },
      { column: "no_show_email_send_attempts", reason: "delivery_mechanics" },
      { column: "buffer_minutes_snapshot", reason: "internal_state", note: "Trigger-managed scheduling snapshot." },
      { column: "blocked_ends_at", reason: "internal_state", note: "Trigger-managed scheduling snapshot." },
      { column: "postcare_email_sent_at", reason: "delivery_mechanics" },
      { column: "postcare_email_send_attempts", reason: "delivery_mechanics" },
      { column: "sms_confirmation_sent_at", reason: "delivery_mechanics" },
      { column: "sms_confirmation_send_attempts", reason: "delivery_mechanics" },
      { column: "sms_confirmation_claimed_at", reason: "delivery_mechanics" },
      { column: "sms_reminder_24h_sent_at", reason: "delivery_mechanics" },
      { column: "sms_reminder_24h_send_attempts", reason: "delivery_mechanics" },
      { column: "sms_reminder_24h_claimed_at", reason: "delivery_mechanics" },
      { column: "sms_reminder_2h_sent_at", reason: "delivery_mechanics" },
      { column: "sms_reminder_2h_send_attempts", reason: "delivery_mechanics" },
      { column: "sms_reminder_2h_claimed_at", reason: "delivery_mechanics" },
      { column: "reminder_generation", reason: "delivery_mechanics", note: "0507 SMS-03: counts start-time changes for the reminder claim." },
      { column: "sms_reminder_24h_fallback_due_at", reason: "delivery_mechanics", note: "Text-then-email fallback scheduling stamp (migration 0512)." },
      { column: "sms_reminder_24h_fallback_starts_at", reason: "delivery_mechanics", note: "Text-then-email fallback scheduling stamp (migration 0512)." },
      { column: "sms_reminder_2h_fallback_due_at", reason: "delivery_mechanics", note: "Text-then-email fallback scheduling stamp (migration 0512)." },
      { column: "sms_reminder_2h_fallback_starts_at", reason: "delivery_mechanics", note: "Text-then-email fallback scheduling stamp (migration 0512)." },
      { column: "confirmation_claimed_at", reason: "delivery_mechanics" },
      { column: "reminder_24h_claimed_at", reason: "delivery_mechanics" },
      { column: "reminder_2h_claimed_at", reason: "delivery_mechanics" },
      { column: "cancellation_token_hash", reason: "security_material", note: "Public cancellation credential. Never exported." },
      { column: "intake_reminder_7d_sent_at", reason: "delivery_mechanics" },
      { column: "intake_reminder_7d_send_attempts", reason: "delivery_mechanics" },
      { column: "intake_reminder_7d_claimed_at", reason: "delivery_mechanics" },
      { column: "intake_reminder_3d_sent_at", reason: "delivery_mechanics" },
      { column: "intake_reminder_3d_send_attempts", reason: "delivery_mechanics" },
      { column: "intake_reminder_3d_claimed_at", reason: "delivery_mechanics" },
      { column: "postcare_email_claimed_at", reason: "delivery_mechanics" },
      { column: "postcare_email_failed_at", reason: "delivery_mechanics" },
      { column: "postcare_email_last_error", reason: "delivery_mechanics" },
      { column: "postcare_email_last_attempt_at", reason: "delivery_mechanics" },
      { column: "sync_version", reason: "internal_state", note: "Google-calendar sync bookkeeping." },
      { column: "capacity_enabled", reason: "internal_state", note: "Feature-state snapshot at booking time." },
      { column: "created_by_practitioner_id", reason: "pending_review", note: "Booking attribution (migration 0174)." },
      { column: "cancelled_by_practitioner_id", reason: "pending_review", note: "Cancellation attribution (migration 0174)." },
      { column: "outside_availability_authorized_by_practitioner_id", reason: "pending_review", note: "Override authorization (migration 0174)." },
      { column: "outside_availability_authorized_role", reason: "pending_review", note: "Override authorization (migration 0174)." },
      { column: "outside_availability_authorized_at", reason: "pending_review", note: "Override authorization (migration 0174)." },
      { column: "created_by_receptionist_id", reason: "pending_review", note: "Front-desk booking attribution (migration 0220)." },
      { column: "cancelled_by_receptionist_id", reason: "pending_review", note: "Front-desk cancellation attribution (migration 0220)." },
      { column: "postcare_override_text", reason: "pending_review", note: "Aftercare wording written for this one visit (migration 0511); the export does not yet carry it, so the studio does not get a visit's custom aftercare text." },
      { column: "postcare_skipped_at", reason: "pending_review", note: "When the practitioner chose to send no aftercare for this visit (migration 0511); the export does not yet carry it, so the studio does not get which visits skipped aftercare." },
    ],
    sourceCountCheck: { kind: "studio_scoped" },
    derivedHeaders: {
      client_name: "clients.name, resolved from an in-memory map",
      practitioner_name: "practitioners.display_name, resolved from an in-memory map",
      service_name: "services.name, resolved from an in-memory map",
    },
    rowScope: "Every appointment this studio holds, in every status.",
    description:
      "One row per appointment with client, practitioner, and service (IDs plus readable names), start/end times, duration, status, appointment notes, and cancellation details.",
  },

  treatment_plans: {
    kind: "exported",
    file: "treatment_plans.csv",
    csvHeaders: [
      "id",
      "client_id",
      "client_name",
      "name",
      "primary_area",
      "treatment_areas",
      "estimated_timeline_months_min",
      "estimated_timeline_months_max",
      "status",
      "suggested_visit_count",
      "treatment_goal_minutes_override",
      "budget_notes",
      "practitioner_notes",
      "created_by_practitioner_id",
      "closed_by_practitioner_id",
      "created_at",
      "closed_at",
    ],
    includedColumns: [
      "id",
      "client_id",
      "name",
      "primary_area",
      "treatment_areas",
      "estimated_timeline_months_min",
      "estimated_timeline_months_max",
      "status",
      "suggested_visit_count",
      "treatment_goal_minutes_override",
      "budget_notes",
      "practitioner_notes",
      "created_by_practitioner_id",
      "closed_by_practitioner_id",
      "created_at",
      "closed_at",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
    ],
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database. Adding the check is later work; declaring the gap here is what stops the manifest reading as though every file were verified." },
    derivedHeaders: {
      client_name: "clients.name, resolved from an in-memory map",
    },
    rowScope: "Every plan this studio holds, open and closed.",
    description:
      "One row per treatment plan with client, name, primary area, all treatment areas (pipe-joined), estimated timeline months window, status, estimated visit count, treatment-goal minutes override, and plan/budget notes.",
  },

  treatment_plan_stages: {
    kind: "exported",
    file: "treatment_plan_stages.csv",
    csvHeaders: [
      "id",
      "plan_id",
      "plan_name",
      "client_id",
      "client_name",
      "sort_order",
      "name",
      "how_often_unit",
      "visit_length_minutes",
      "stage_length_value",
      "stage_length_unit",
      "notes",
      "created_at",
      "updated_at",
    ],
    includedColumns: [
      "id",
      "plan_id",
      "sort_order",
      "name",
      "how_often_unit",
      "visit_length_minutes",
      "stage_length_value",
      "stage_length_unit",
      "notes",
      "created_at",
      "updated_at",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
    ],
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database. Adding the check is later work; declaring the gap here is what stops the manifest reading as though every file were verified." },
    derivedHeaders: {
      plan_name: "treatment_plans.name for the parent plan",
      client_id: "treatment_plans.client_id for the parent plan",
      client_name: "clients.name for the parent plan's client",
    },
    rowScope: "Every stage of every exported plan.",
    description:
      "Schedule stages for treatment plans (cadence, visit length, stage length, notes), with the parent plan and client for reference.",
  },

  record_keeping_sterile_items: {
    kind: "exported",
    file: "record_keeping_sterile_items.csv",
    csvHeaders: [
      "id",
      "date_purchased",
      "item_description",
      "manufacturer_name",
      "amount_purchased",
      "lot_number",
      "expiry_date",
      "date_discarded",
      "notes",
      "created_by_practitioner_id",
      "created_at",
      "updated_at",
      "probe_key",
      "used_up_on",
      "used_up_by_practitioner_id",
    ],
    includedColumns: [
      "id",
      "date_purchased",
      "item_description",
      "manufacturer_name",
      "amount_purchased",
      "lot_number",
      "expiry_date",
      "date_discarded",
      "notes",
      "created_by_practitioner_id",
      "created_at",
      "updated_at",
      "probe_key",
      "used_up_on",
      "used_up_by_practitioner_id",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
    ],
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database. Adding the check is later work; declaring the gap here is what stops the manifest reading as though every file were verified." },
    rowScope: "Every sterile-supply row this studio holds, discarded stock included.",
    description:
      "Sterile-supply inspection log: item, manufacturer, amount, lot number, purchase/expiry/discarded dates, notes. Expiry status is derivable from the expiry_date column (a date on or before today is expired); the in-app Records list and the print view flag expired / expires-today / expires-soon items. A date_discarded value means the practitioner recorded that this stock was physically thrown away on that date: it is then no longer current inventory (it raises no expiry reminder and is not offered as a probe lot), but the record and every treatment that used it are kept in full. An empty date_discarded means no discard was recorded. A used_up_on value (0518) means a practitioner (used_up_by_practitioner_id) marked the lot used up that day: it is likewise no longer current inventory, and its history is kept.",
  },

  record_keeping_disinfectants: {
    kind: "exported",
    file: "record_keeping_disinfectants.csv",
    csvHeaders: [
      "id",
      "date_prepared",
      "disinfectant_name",
      "concentration",
      "date_discarded",
      "discard_due_date",
      "operator_practitioner_id",
      "operator_name",
      "notes",
      "created_by_practitioner_id",
      "created_at",
      "updated_at",
    ],
    includedColumns: [
      "id",
      "date_prepared",
      "disinfectant_name",
      "concentration",
      "date_discarded",
      "discard_due_date",
      "operator_practitioner_id",
      "operator_name",
      "notes",
      "created_by_practitioner_id",
      "created_at",
      "updated_at",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
    ],
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database. Adding the check is later work; declaring the gap here is what stops the manifest reading as though every file were verified." },
    rowScope: "Every disinfectant-preparation row this studio holds.",
    description:
      "Disinfectant preparation log: name, concentration, prepared/discarded/discard-due dates, operator, notes.",
  },

  record_keeping_exposure_incidents: {
    kind: "exported",
    file: "record_keeping_exposure_incidents.csv",
    csvHeaders: [
      "id",
      "incident_date",
      "exposed_person_full_name",
      "exposed_person_address",
      "exposed_person_phone",
      "exposure_details",
      "action_taken",
      "staff_involved_name",
      "notes",
      "created_by_practitioner_id",
      "created_at",
      "updated_at",
    ],
    includedColumns: [
      "id",
      "incident_date",
      "exposed_person_full_name",
      "exposed_person_address",
      "exposed_person_phone",
      "exposure_details",
      "action_taken",
      "staff_involved_name",
      "notes",
      "created_by_practitioner_id",
      "created_at",
      "updated_at",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
    ],
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database. Adding the check is later work; declaring the gap here is what stops the manifest reading as though every file were verified." },
    rowScope: "Every exposure-incident row this studio holds. Owner-only twice over: the action's role gate and an owner-only RLS SELECT.",
    description:
      "Exposure-incident log (OWNER-ONLY). Contains sensitive personal information about the exposed person (name, address, phone) and incident details.",
  },

  record_keeping_audit_events: {
    kind: "exported",
    file: "record_keeping_audit_events.csv",
    csvHeaders: [
      "id",
      "record_type",
      "record_id",
      "action",
      "changed_fields",
      "actor_practitioner_id",
      "actor_display_name",
      "created_at",
    ],
    includedColumns: [
      "id",
      "record_type",
      "record_id",
      "action",
      "changed_fields",
      "actor_practitioner_id",
      "actor_display_name",
      "created_at",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
      { column: "changes", reason: "pii_duplication", note: "The value snapshot can contain exposure-incident personal information; the 2026-07-01 reduced-audit decision keeps it out of a second file." },
      { column: "actor_user_id", reason: "internal_state", note: "Supabase auth user identifier; actor_practitioner_id and actor_display_name are exported instead." },
      { column: "metadata", reason: "pii_duplication", note: "Free-form metadata, same reduced-audit decision as changes." },
    ],
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database. Adding the check is later work; declaring the gap here is what stops the manifest reading as though every file were verified." },
    rowScope: "Every record-keeping change event this studio holds, reduced to the columns below.",
    description:
      "Record-keeping change history: record type/id, action, which fields changed, who made the change, and when. (Reduced: it does not include the before/after value snapshots.)",
  },

  client_clinical_notes: {
    kind: "exported",
    file: CLINICAL_NOTES_CSV_FILENAME,
    csvHeaders: CLINICAL_NOTES_CSV_HEADERS,
    includedColumns: [
      "id",
      "client_id",
      "practitioner_id",
      "kind",
      "body",
      "areas",
      "occurred_at",
      "created_at",
      "supersedes_note_id",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
    ],
    sourceCountCheck: { kind: "studio_scoped" },
    derivedHeaders: {
      client_name: "clients.name, resolved by buildClinicalNoteExportRows",
      practitioner_display_name: "practitioners.display_name, resolved by buildClinicalNoteExportRows",
    },
    rowScope: "Every clinical note this studio holds, INCLUDING superseded revisions: the table is append-only and a correction is its own row.",
    description:
      "The clinical narrative for every client: consultation notes and skin/hair analyses, with the authoring practitioner, the treatment areas tagged, when the note describes (occurred_at) and when it was recorded (created_at). FULL HISTORY: these records are append-only, so a correction appears as its own row whose supersedes_note_id points at the note it revised, and the superseded note is kept.",
  },

  client_budget_context: {
    kind: "exported",
    file: "client_budget_context.csv",
    csvHeaders: [
      "client_id",
      "client_name",
      "budget_level",
      "budget_notes",
      "updated_by_practitioner_id",
      "created_at",
      "updated_at",
    ],
    includedColumns: [
      "client_id",
      "budget_level",
      "budget_notes",
      "updated_by_practitioner_id",
      "created_at",
      "updated_at",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
    ],
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database. Adding the check is later work; declaring the gap here is what stops the manifest reading as though every file were verified." },
    derivedHeaders: {
      client_name: "clients.name, resolved from an in-memory map",
    },
    rowScope: "One row per client for whom budget context was recorded.",
    description:
      "The client's CURRENT budget context as recorded by the practitioner: a broad budget level (no_stated_limit / somewhat_limited / severely_limited, or empty when none was recorded) and free-text budget notes, with who last updated it and when. One row per client, and only for clients where something was recorded. This is practitioner-authored planning context, not a financial assessment of the client: it holds no income, no affordability score and no payment data, and it never affected pricing or charges. Historical plan-scoped budget notes written before this record existed remain in treatment_plans.csv and were deliberately not copied here.",
  },


  dashboard_attention_events: {
    kind: "excluded",
    category: "derived",
    reason:
      "An owner's own tidy-up of the Dashboard Needs attention list (dismiss and restore events). View state, not studio content: it holds record identifiers (client, appointment, session ids) and, for unpaid reminders, the dismissed outstanding amount; no names, free text or clinical content. Every reminder it hides is recomputed from records that ARE exported.",
  },

  client_note_draft_enabled_studios: {
    kind: "excluded",
    category: "platform",
    reason:
      "The server-side allow-list that switches autosaved note drafts on for a studio. Operations configuration, not studio content: it holds studio ids and an enable time only, is writable by the service role alone, and is never shown to a studio.",
  },
  client_note_drafts: {
    kind: "excluded",
    category: "derived",
    reason:
      "Transient autosaved text on its way to a note or budget record. Author-private, expires after the retention period and is swept; the saved record is exported from its own table. A draft is never the record and is not exported, searched or shared.",
  },

  sms_destination_blocks: {
    kind: "excluded",
    category: "derived",
    reason:
      "Derived from SMS delivery-ledger failures (0449): a sender and a one-way digest of a destination that a US carrier refused (Twilio 30034), so Hone stops paying for texts that cannot arrive. Holds counts, timestamps and no phone number, nothing a studio authored; the attempt history is decided with sms_outbound_messages.",
  },

  sms_send_destinations: {
    kind: "excluded",
    category: "derived",
    reason:
      "Derived from the SMS delivery ledger (0449): the sender and a one-way digest of the destination each ledger row was sent with, kept so a US carrier block applies to the number actually texted. No phone number and nothing a studio authored; it cascades with its ledger row, whose attempt history is decided with sms_outbound_messages.",
  },

  calendar_connection_secrets: {
    kind: "excluded",
    category: "security",
    reason:
      "Google Calendar refresh/access token material. Exporting it would hand over live credentials to a third-party account.",
  },
  google_oauth_states: {
    kind: "excluded",
    category: "security",
    reason:
      "Short-lived OAuth state/nonce values used to defend the Google connect flow against CSRF. Credential material, never studio content.",
  },
  client_portal_magic_links: {
    kind: "excluded",
    category: "security",
    reason:
      "Client-portal login credentials (token hashes and their expiry). Exporting them would export a way to sign in as a client.",
  },
  client_portal_signup_links: {
    kind: "excluded",
    category: "security",
    reason:
      "Single-use client sign-up links (0470): token hashes plus the name, email and phone typed before the email was verified. It is a credential for creating a client record, not client data; a verified link becomes a clients row. Expired links carry no lasting meaning; no job removes them yet.",
  },
  client_portal_sessions: {
    kind: "excluded",
    category: "security",
    reason:
      "Live client-portal session credentials. Same reason as the magic links they are issued from.",
  },
  payment_recovery_tokens: {
    kind: "excluded",
    category: "security",
    reason:
      "Payment-recovery credential material from migration 0032. The credential category is the entire ground for excluding it, and it does not depend on anything being established about which code touches the table.",
  },

  demo_requests: {
    kind: "excluded",
    category: "platform",
    reason:
      "Inbound Hone sales enquiries. Hone's records, not any studio's, and the table carries no studio_id.",
  },
  waitlist: {
    kind: "excluded",
    category: "platform",
    reason:
      "The Hone product waitlist from migration 0004. Platform marketing, not studio content, and unrelated to new_client_waitlist_entries.",
  },
  calendar_sync_control: {
    kind: "excluded",
    category: "platform",
    reason:
      "A single global row holding the calendar worker kill-switch. No studio_id, no studio meaning.",
  },
  platform_rollouts: {
    kind: "excluded",
    category: "platform",
    reason:
      "Hone operator rollout switch (one row per platform feature: off, pilot or all). Hone's own release configuration; it holds no studio data.",
  },
  auth_signup_policy: {
    kind: "excluded",
    category: "platform",
    reason:
      "A single global row (migration 0433) saying whether paid self-serve signup may create accounts, read by the auth before-user-created hook. Hone's own signup configuration; no studio_id, no studio data.",
  },
  platform_rollout_studios: {
    kind: "excluded",
    category: "platform",
    reason:
      "Hone operator pilot list (which studios a platform feature is piloted for). Hone's own release configuration, keyed by studio id only; it holds no studio-authored content.",
  },
  studio_front_desk_seats: {
    kind: "excluded",
    category: "platform",
    reason:
      "Hone operator grants of Front Desk receptionist seats (capacity, a short operator reason, expiry, revocation). Hone's own release and entitlement configuration, keyed by studio id; it holds no studio-authored content and no client data.",
  },
  admin_action_events: {
    kind: "excluded",
    category: "platform",
    reason:
      "Hone operator (platform administrator) action log. Hone's own accountability record.",
  },

  studio_calendar_reservations: {
    kind: "excluded",
    category: "derived",
    reason:
      "A shadow projection of appointments, blockouts and break occurrences, rebuilt by trigger. Every fact in it is already in, or derivable from, its sources.",
  },
  studio_recurring_break_occurrences: {
    kind: "excluded",
    category: "derived",
    reason:
      "Materialized from studio_recurring_break_rules. The rule is the fact; the occurrence is the expansion.",
  },
  calendar_sync_outbox: {
    kind: "excluded",
    category: "derived",
    reason:
      "Transient outbound job queue for Google Calendar. Rows are consumed and carry no record of studio activity that is not already in appointments.",
  },
  calendar_sync_metric_events: {
    kind: "excluded",
    category: "derived",
    reason:
      "Sync telemetry Hone uses to observe the worker. Operational instrumentation, not studio content.",
  },
  conversion_event_deliveries: {
    kind: "excluded",
    category: "derived",
    reason:
      "Delivery log for outbound marketing-tracking events. The underlying booking is already exported in appointments.csv.",
  },
  stripe_events: {
    kind: "excluded",
    category: "derived",
    reason:
      "Raw Stripe webhook receipts kept for idempotency. The authoritative copy lives at Stripe and is retrievable from the Stripe dashboard.",
  },

  payment_consents: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Introduced by migration 0032. NOT included in this CSV export yet. This export makes NO FINDING about which code paths reach this table, so this record neither claims nor denies that anything uses it. It is pending a field review of the payment-consent decisions and the metadata recorded with them.",
  },
  pending_booking_payment_sessions: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Introduced by migration 0032. NOT included in this CSV export yet. This export makes NO FINDING about which code paths reach this table, so this record neither claims nor denies that anything uses it. What IS established comes from the database rather than from reading application code: studio_id carries ON DELETE CASCADE from studios, read from pg_constraint, so PostgreSQL removes these rows when a studio row is deleted. It is pending a field review of the public-booking payment session state and provider identifiers it carries.",
  },
  stripe_charge_attempts: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Introduced by migration 0032. NOT included in this CSV export yet. This export makes NO FINDING about which code paths reach this table, so this record neither claims nor denies that anything uses it. It is pending a field review of the Stripe charge identifiers and provider failure detail it carries.",
  },
  stripe_disputes: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Introduced by migration 0032. NOT included in this CSV export yet. This export makes NO FINDING about which code paths reach this table, so this record neither claims nor denies that anything uses it. It is pending a field review of the Stripe dispute identifiers and provider detail it carries.",
  },
  stripe_payment_audit: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Introduced by migration 0032. NOT included in this CSV export yet. This export makes NO FINDING about which code paths reach this table, so this record neither claims nor denies that anything uses it. It is pending a field review of the free-form provider audit payloads it carries.",
  },
  stripe_refund_attempts: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Introduced by migration 0032. NOT included in this CSV export yet. This export makes NO FINDING about which code paths reach this table, so this record neither claims nor denies that anything uses it. It is pending a field review of the Stripe refund identifiers and provider failure detail it carries.",
  },
  stripe_refunds: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Introduced by migration 0032. NOT included in this CSV export yet. This export makes NO FINDING about which code paths reach this table, so this record neither claims nor denies that anything uses it. It is pending a field review of the Stripe refund identifiers it carries.",
  },

  client_personal_notes: {
    kind: "excluded",
    category: "deliberate_privacy",
    reason:
      "Private practitioner warnings about a client, deliberately withheld from the general studio export and disclosed as withheld on the Data settings page. Recorded here as the decision it is; whether it should survive a studio DEPARTURE is a product question for a later export decision, not a defect in this slice.",
  },
  client_pinned_notes: {
    kind: "excluded",
    category: "deliberate_privacy",
    reason:
      "Pinned private notes, same deliberate withholding and same open departure question as client_personal_notes.",
  },


  session_blocks: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "The unit of charting, and it has no file of its own. Eleven of its forty columns travel as denormalized decoration on electrolysis_entries.csv; a block with no electrolysis entry is absent from the export entirely, and block-level clinical fields (tolerance_rating, reaction_notes, caution_for_next_session, caution_note, numbing_status, numbing_notes, probe_lot_number, probe_inventory_item_id) reach no file. Migration 0301 adds three more that also reach no file: machine_profile_id, studio_machine_id and machine_mode_key (the machine and mode an area was charted on; NULL means not recorded). They are left out of the denormalized decoration on purpose: that list is a fixed twelve-column join, and the identity travels with the area when session_blocks gets its own file under this ticket.",
  },
  session_block_areas: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Folded into electrolysis_entries.csv as two semicolon-joined columns, block_areas (stored values) and block_areas_label (readable labels). Both are lossy and cannot be parsed back into rows.",
  },
  services: {
    kind: "exported",
    file: "services.csv",
    csvHeaders: [
      "id","name","description","default_duration_minutes","price_cents","active",
      "modality","sort_order","pre_care_instructions","calendar_color","created_at","updated_at",
    ],
    includedColumns: [
      "id","name","description","default_duration_minutes","price_cents","active",
      "modality","sort_order","pre_care_instructions","calendar_color","created_at","updated_at",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
      { column: "postcare_aftercare_text", reason: "pending_review", note: "Aftercare wording written for this service (migration 0511); the export does not yet carry it, so the studio does not get its per-service aftercare text." },
      { column: "postcare_auto_send", reason: "pending_review", note: "Whether aftercare sends automatically for this service (migration 0511); the export does not yet carry it, so the studio does not get that per-service choice." },
    ],
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database - the same posture as the other unverified files. Declaring the gap is what stops the manifest reading as though every file were checked." },
    rowScope: "Every service this studio has defined, active or not.",
    description:
      "The studio's service catalogue: name, description, duration, price, modality and booking presentation. Exported because the archive already names services on appointments and custom prices without letting a studio reconstruct the catalogue those names came from. price_cents is exported as recorded, including an authoritative zero.",
  },
  client_legal_identities: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Introduced by migration 0258. Staff-entered legal name of a client, one row per client, readable only by an owner or practitioner of the studio. Studio-owned client data with no representation in any exported file yet; the export decision (and whether it joins clients.csv) belongs with the preferred-name column and the document identity work.",
  },
  studio_legal_name_access: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Introduced by migration 0266. The studio's own switch for whether front desk staff may see client legal names (no row = off). Studio-owned configuration with no representation in any exported file yet.",
  },
  client_legal_name_access_audit: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Introduced by migration 0266. Append-only record of who changed the front-desk legal-name switch, when, and from what to what. Studio-owned audit history with no representation in any exported file yet.",
  },
  client_identity_audit: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Introduced by migration 0281. Append-only record of which concept of a client's name changed (name, preferred name or legal name), when, by which practitioner and at which revision. It stores NO name value. Studio-owned audit history with no representation in any exported file yet.",
  },
  client_intake_forms: {
    kind: "exported",
    file: "client_intake_forms.csv",
    csvHeaders: [
      "id","client_id","status","current_step","questionnaire_version","responses","started_at","submitted_at",
      "reviewed_at","practitioner_notes","requested_at","revision","created_at","updated_at","practitioner_assisted",
    ],
    includedColumns: [
      "id","client_id","status","current_step","questionnaire_snapshot","responses","started_at","submitted_at",
      "reviewed_at","practitioner_notes","requested_at","revision","created_at","updated_at",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
      { column: "reviewed_by", reason: "pending_review", note: "Reviewer attribution; belongs with the wider actor-attribution export decision." },
      { column: "requested_by", reason: "pending_review", note: "Requester attribution; see reviewed_by." },
      { column: "intake_link_last_sent_at", reason: "delivery_mechanics" },
      { column: "intake_link_expires_at", reason: "delivery_mechanics" },
      { column: "intake_link_send_count", reason: "delivery_mechanics" },
      { column: "deleted_at", reason: "internal_state", note: "Constant NULL for every exported row: the read filters deleted_at IS NULL. Soft-deleted intakes are a ROW-scope gap, recorded in rowScope." },
    ],
    emittedAs: {
      questionnaire_snapshot: {
        headers: ["questionnaire_version"],
        note: "The questionnaire is pinned to the intake when it is issued (migration 0246); until the issuing code pins it, every intake is legacy. The CSV carries its catalogue_version, or `legacy` for an intake issued before pinning; manifest.json carries each referenced questionnaire once, under intake_questionnaires, so a row is never repeated with the whole form.",
      },
    },
    derivedHeaders: {
      practitioner_assisted: "true when responses carries the practitioner_assisted_entry provenance record (a practitioner entered the answers with the client). That record is REMOVED from the exported responses: it holds practitioner ids and display names, actor attribution held with reviewed_by and requested_by.",
    },
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database." },
    rowScope: "Every intake this studio holds that has not been deleted, in every status (in progress, submitted, reviewed). Soft-deleted intakes are not exported.",
    description:
      "Client intake forms: each client's answers (responses, as JSON keyed by question), the practitioner's review notes, status and timestamps. questionnaire_version names the exact questionnaire the client answered; read the answers against the matching entry under intake_questionnaires in manifest.json. Contains clinical history the client disclosed.",
  },
  client_consent_signatures: {
    kind: "exported",
    file: "client_consent_signatures.csv",
    csvHeaders: [
      "id","client_id","template_id","template_title_snapshot","template_body_snapshot",
      "template_version","template_hash","signature_name","signed_at","response","response_label_snapshot","created_at",
    ],
    includedColumns: [
      "id","client_id","template_id","template_title_snapshot","template_body_snapshot",
      "template_version","template_hash","signature_name","signed_at","response","response_label_snapshot","created_at",
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
      {
        column: "ip_hash",
        reason: "security_material",
        note: "A hash of the signer's IP address. Device telemetry captured for anti-repudiation, not consent content a studio acts on.",
      },
      {
        column: "user_agent_hash",
        reason: "security_material",
        note: "A hash of the signer's user agent. Same anti-repudiation purpose as ip_hash.",
      },
    ],
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database." },
    rowScope: "Every consent signature this studio holds, across all of its clients.",
    description:
      "Signed consent records, each carrying the exact template title and body the client agreed to at the time plus their typed signature name and response. The snapshot columns are what make this evidence rather than a pointer to a template that may since have changed, and template_hash is the SHA-256 fingerprint persisted at signing (migration 0057) so a studio can verify those exported snapshots against the digest actually stored rather than against one recomputed from the export. DEVICE TELEMETRY IS STILL WITHHELD: ip_hash and user_agent_hash are anti-repudiation material about the signer, not consent content, and are not exported.",
  },
  consent_form_templates: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "The studio's consent template catalogue. Signed evidence is NOT what is missing here: client_consent_signatures.csv carries the exact title, body, version and persisted template_hash for every signature, so what a client agreed to is reconstructable from the signature row alone. What is absent is the catalogue itself - every template as a row in its own right, including `draft` and `archived` templates and any `active` template no client has signed yet, together with each template's status and is_live state.",
  },
  treatment_images: {
    kind: "pending",
    ticket: "TRUTH-01C",
    tier: 1,
    reason:
      "Treatment photo METADATA (client, session, block, note, capture time). Deferred with the photo files it describes, so metadata and files ship together rather than as a catalogue of things the studio did not receive.",
  },
  treatment_photo_gallery_details: {
    kind: "pending",
    ticket: "TRUTH-01C",
    tier: 1,
    reason: "Internal gallery annotations of archived treatment photos. They travel with the original photo files and photo metadata.",
  },
  photos: {
    kind: "pending",
    ticket: "TRUTH-01C",
    tier: 1,
    reason:
      "Legacy photo records from migration 0001. Same binary-bearing deferral as treatment_images.",
  },
  treatment_goals: {
    kind: "exported",
    file: "treatment_goals.csv",
    csvHeaders: ["id","client_id","estimated_total_minutes","notes","status","created_at","updated_at"],
    includedColumns: ["id","client_id","estimated_total_minutes","notes","status","created_at","updated_at"],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
      {
        column: "created_by",
        reason: "pending_review",
        note: "Creator attribution. Held with the wider actor-attribution export decision rather than settled here, so this file follows whatever that decision concludes.",
      },
    ],
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database." },
    rowScope: "Every treatment goal recorded for this studio's clients.",
    description:
      "Per-client treatment goals: the estimated total treatment time, the practitioner's goal notes and the goal's current status.",
  },
  client_tags: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Studio-authored client tags. Small, but it is how a studio segments its own client list, and none of it is recoverable from any other exported file.",
  },
  probe_lots: {
    kind: "exported",
    file: "probe_lots.csv",
    csvHeaders: ["id","probe_size","lot_number","expiry_date","active","notes","created_at"],
    includedColumns: ["id","probe_size","lot_number","expiry_date","active","notes","created_at"],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
    ],
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database." },
    rowScope: "Every probe lot this studio has recorded.",
    description:
      "Probe lot inventory - size, lot number, expiry and status. Exported because electrolysis entries already carry probe_lot_id, which a studio could not resolve to a real lot from the archive alone.",
  },
  studio_care_shortcuts: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Introduced by migration 0561 (Care shortcuts): the owner's list of care shortcuts, its wording, order and archive state. Studio-owned configuration, an offer rather than a record; what a chart recorded is in session_care_actions with the wording as saved. Not exported yet: adding a file needs the governed export audit map (last redefined in migration 0454) to name it, which is its own migration.",
  },
  session_care_actions: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Introduced by migration 0561 (Care shortcuts): care provided on a visit, one row per saved action with the wording as saved (label_snapshot), who recorded it and when, and who removed it and when. CLINICAL and studio-owned, so it belongs in the export as session_care_actions.csv joined to sessions.csv by session_id. Not exported yet: adding a file needs the governed export audit map (last redefined in migration 0454) to name it, which is its own migration.",
  },
  session_care_action_requests: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Introduced by migration 0561 (Care shortcuts) as a retry ledger: one row per saved Care provided request id, so a retried save records once. It holds only a session id and an opaque request id and carries no care content of its own (that is in session_care_actions), and no client role can read it. Like the other retry ledgers it is expected to stay out of the archive.",
  },
  treatment_reading_change_events: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Migrations 0244 and 0542 clinical correction diffs and actor snapshots: readings plus free clinical text and area sets (electrolysis areas, area, comments, observation_chips; treatment area side, primary_area, custom_area_detail, block_notes, reaction_notes, caution_note, numbing_notes, block_areas; laser zone, observation_notes). PENDING field review, NOT EXPORTED: old/new values are clinical data; this registry entry grants no new export authority or retention policy. Retired signed-record ledgers and native setup captures remain separate.",
  },
  session_chart_events: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Migration 0558 chart completion history: completions, reopenings with the practitioner's reason, and edits after completion. PENDING field review, NOT EXPORTED: reopen reasons are free text written about a client's chart; this registry entry grants no new export authority or retention policy.",
  },
  imported_treatment_memories: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Treatment history brought in by operator-assisted CSV migration. A studio that paid to have its history imported cannot currently get that history back out.",
  },
  import_batches: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Provenance for imported_treatment_memories: what was imported, when, and from what.",
  },
  practice_expenses: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason: "Recorded purchases and refunds, including free text and original currency. Excluded from the general CSV pending owner-only field review. Books has a separate accountant export.",
  },
  practice_recurring_expenses: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason: "Recurring expense templates, vendor details and receipt associations. Excluded from the general CSV pending owner-only field review. Books has a separate accountant export.",
  },
  practice_expense_receipts: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason: "Private receipt metadata and storage references. Never disclose storage paths. Excluded from the general CSV pending owner-only field review. Books has a separate accountant export.",
  },
  practice_expense_events: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason: "Immutable expense history including previous values and actor identity. Excluded from the general CSV pending owner-only field review. Books has a separate accountant export.",
  },
  practice_expense_categories: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason: "Studio category names, ordering and accounting classifications. Excluded from the general CSV pending owner-only field review. Books has a separate accountant export.",
  },
  practice_import_batches: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason: "Import provenance and undo history for owner financial records. Excluded from the general CSV pending owner-only field review. Books has a separate accountant export.",
  },
  practice_external_income: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason: "Owner-entered income outside Statements, including counterparty details. Excluded from the general CSV pending owner-only field review. Books has a separate accountant export.",
  },
  practice_budgets: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason: "Monthly budget amounts per studio category. Excluded from the general CSV pending owner-only field review. Books has a separate accountant export.",
  },
  practice_finance_settings: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason: "Owner financial targets and budget currency. Excluded from the general CSV pending owner-only field review. Books has a separate accountant export.",
  },
  practice_stripe_records: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason: "Stripe's own fee and payout records of the studio's account. Excluded from the general CSV pending owner-only field review. Books has a separate accountant export.",
  },
  practice_stripe_reads: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason: "How far Stripe's records were read for Books. Excluded from the general CSV pending owner-only field review.",
  },
  practice_finance_audit: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason: "Private financial history, including original and corrected values. Excluded from the general CSV pending owner-only field review. Books has a separate accountant export.",
  },
  "storage:insurance-documents": {
    kind: "pending",
    ticket: "TRUTH-01C",
    tier: 1,
    fieldReviewRequired: true,
    reason: "Private insurance files (cards, referrals, approval letters). A CSV export must never include original files or object keys. Excluded pending field review.",
  },
  "storage:practice-receipts": {
    kind: "pending",
    ticket: "TRUTH-01C",
    tier: 1,
    fieldReviewRequired: true,
    reason: "Private receipt uploads. General CSV exports must never include original files or object keys. Excluded from the general CSV pending owner-only field review. Books has a separate accountant export.",
  },
  visit_bills: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "The one bill of a visit (migration 0393), versioned by superseding. Customer-owned financial truth with the fee-adjustment evidence staff entered. NOT included in this CSV export yet: field review first, together with visit_external_payments and payment_refunds, so the studio's payments and refunds are exported as one coherent set.",
  },
  visit_external_payments: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Cash, e-transfer and other transfer payments recorded against a visit (migration 0393), including transfers still pending confirmation and voided ones. Customer-owned financial truth with a free-text note. NOT included in this CSV export yet: field review first (the note field, and pending and voided rows).",
  },
  commission_settings: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Whether a studio tracks practitioner commissions, from which day, its pay period, and whether practitioners see their own earnings (migration 0620). Customer-owned configuration with no free text. NOT included in this CSV export yet: practitioner pay needs a field review first.",
  },
  commission_agreements: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Each version of a commission agreement (migration 0620): who it is for, its dates and rates. Insert-only. It shows what a colleague is paid. NOT included in this CSV export yet: practitioner pay needs a field review first.",
  },
  visit_contribution_sets: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "The owner's answer to who worked on a visit and how its payment is split (migration 0620), with a free-text reason. Insert-only. NOT included in this CSV export yet: practitioner pay needs a field review first.",
  },
  visit_contributions: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Each person in a visit_contribution_sets row with minutes or share (migration 0620). Exported together with its set. NOT included in this CSV export yet: practitioner pay needs a field review first.",
  },
  commission_statements: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Final commission statements (migration 0620): person, period and totals. Insert-only. The owner downloads these from Business > Commissions today. NOT included in this CSV export yet: practitioner pay needs a field review first.",
  },
  commission_statement_lines: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "The lines frozen in each commission statement (migration 0620), with how each amount was worked out. The owner downloads these from Business > Commissions today. NOT included in this CSV export yet: practitioner pay needs a field review first.",
  },
  commission_adjustments: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Bonuses and corrections the owner added (migration 0620), with a free-text reason. NOT included in this CSV export yet: practitioner pay needs a field review first.",
  },
  commission_payments: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "When the owner marked a commission statement as paid outside Hone (migration 0620), with a free-text reason when undone. No bank details. NOT included in this CSV export yet: practitioner pay needs a field review first.",
  },
  commission_events: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Who changed commission records and when (migration 0620). Codes and ids only. NOT included in this CSV export yet: practitioner pay needs a field review first.",
  },
  payment_refund_reviews: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "A refund Stripe reports on a card payment that Hone did not make (migration 0393): Stripe refund and event identifiers, amount, a closed reason and closed outcome code. No free text. NOT included in this CSV export yet: field review first, with payment_refunds and the same provider-identifier review.",
  },
  payment_refund_failure_reviews: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "An owner's mark that a failed refund was reviewed (migration 0443): the refund, its Stripe refund and event identifiers at the time, who marked it and when. No free text. NOT included in this CSV export yet: field review first, with payment_refunds and the same provider-identifier review.",
  },
  payment_refunds: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "One row per refund against a selected payment (migration 0393), card and external, with the Stripe refund identifiers and the Hone platform fee returned. Customer-owned money truth, but the row also carries provider identifiers and a staff reason. NOT included in this CSV export yet: field review first, with the same provider-identifier review as payment_charge_attempts.",
  },
  appointment_settlements: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Practitioner-attested settlement of a visit (paid cash / e-transfer / another way / waived / still owes), live since migration 0187. Customer-owned financial truth. Field review first: the table carries actor attribution and supersession lineage, and the export shape has to state that an attestation is not a Stripe receipt.",
  },
  studio_tax_settings: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "The studio's tax settings history (migrations 0432 and 0442), one append-only version per change: registration number, start date, the accountant-confirmed rules with who confirmed them and a reference, and whether collection was on. Customer-owned tax record. NOT included in this CSV export yet: field review first, together with the tax columns on the sale and refund tables, so a studio's taxes are exported as one coherent set.",
  },
  studio_tax_services: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Each service's tax choice (migrations 0432 and 0442): exempt, or one of the studio's named taxes, always added on top of the price, with who decided and when. A service with no row has no tax configured. Customer-owned configuration with no free text. NOT included in this CSV export yet: exported with studio_tax_settings after the same field review.",
  },
  payment_receipts: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Introduced by migration 0501 (unified receipts). One receipt per receipted payment (card charge, studio-recorded split payment or settlement, waivers included): the studio's permanent receipt number, the issue time, the frozen snapshot of the sale as issued (amounts, currency, method, tax lines and registration, dates, service, client name and the studio's business details), the client's legal name as issued and the email send state. A number and its snapshot never change. Customer-owned financial record. NOT included in this CSV export yet: field review first, with visit_bills, visit_external_payments and appointment_settlements, because the snapshot is a nested document that repeats client and studio details.",
  },
  payment_receipt_counters: {
    kind: "excluded",
    category: "derived",
    reason:
      "Introduced by migration 0501. The studio's last issued receipt number, kept as a lock row so numbers are issued one at a time with no gaps. It always equals the highest receipt_number of that studio in payment_receipts, so it holds no fact of its own.",
  },
  sale_tax_lines: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "The tax recorded on each sale (migration 0446): which named tax applied to a visit bill or settlement, with the label, rate, tax date, taxable amount and tax copied when the sale was recorded. Insert-only. Customer-owned tax record. NOT included in this CSV export yet: exported with studio_tax_settings after the same field review.",
  },
  studio_taxes: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "The studio's own named taxes (migration 0442): the label and rate the studio entered, the period each applies, who confirmed the rate, and who created and ended it. Insert-only apart from a one-time end date. Customer-owned tax record. NOT included in this CSV export yet: exported with studio_tax_settings after the same field review.",
  },
  studios: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "The studio's own settings row - name, slug, timezone, booking policy. Field review first: the row also carries operational and feature-gate columns that are Hone configuration rather than studio content.",
  },
  studio_availability_default: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Weekly working hours - the studio's own opening pattern. Practice configuration it authored, and the base every availability override is measured against.",
  },
  studio_availability_overrides: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Date-specific availability overrides: the days a studio deliberately opened, shortened or closed. Practice configuration it authored and cannot rebuild from the appointments file.",
  },
  studio_blockouts: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Calendar blockouts the studio authored - holidays, personal time, anything held out of bookable hours. Not derivable from any exported file.",
  },
  studio_timed_blocks: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Timed calendar blocks the studio authored. Same class as blockouts: configuration the studio entered by hand and would have to re-enter elsewhere.",
  },
  studio_recurring_break_rules: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Recurring break rules. The rule, not the derived occurrence, is the studio's fact.",
  },
  service_practitioners: {
    kind: "exported",
    file: "service_practitioners.csv",
    csvHeaders: ["id","service_id","practitioner_id","created_at"],
    includedColumns: ["id","service_id","practitioner_id","created_at"],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
    ],
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database." },
    rowScope: "Every service-to-practitioner assignment in this studio. The join cannot cross studios: both foreign keys are COMPOSITE - (service_id, studio_id) and (practitioner_id, studio_id) - so a row's service and practitioner must belong to the same studio as the row.",
    description:
      "Which practitioners offer which services. Completes the service catalogue: without it the archive says a studio offers a service but not who performs it.",
  },
  new_client_waitlist_entries: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Prospective clients who asked to be seen. Studio-owned demand records.",
  },
  client_portal_messages: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Messages exchanged with clients through the portal. Studio-client correspondence.",
  },
  client_portal_message_replies: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Client replies to portal messages. The other half of the same correspondence.",
  },
  appointment_policy_acknowledgements: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Client acknowledgement of the studio's booking policy. Consent-adjacent evidence.",
  },
  booking_policy_acceptances: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Introduced by migration 0508. Append-only record of the booking policy a client accepted when they booked: the exact wording, the fee terms in effect, the typed name, and the hashed IP and user agent. Consent-adjacent evidence; the hashes are anti-repudiation material and need the same field review as client_consent_signatures before any export carries them.",
  },
  booking_tracking_consents: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Per-booking tracking consent decisions. Compliance evidence.",
  },
  clinical_record_snapshots: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Migration 0159 retired signed clinical records but deliberately dropped nothing: existing rows are untouched. Any pre-retirement row is clinical evidence a studio owns, so this is PENDING rather than EXCLUDED until a later review establishes whether production holds any such row.",
  },
  clinical_record_amendments: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Same 0159 retirement and the same unverified row-bearing question as clinical_record_snapshots.",
  },
  clinical_audit_events: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Same 0159 retirement and the same unverified row-bearing question as clinical_record_snapshots.",
  },

  appointment_payments: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Created by migration 0032, and NOT dead. Two database functions READ it and both are invoked from live user paths: reschedule_appointment_v2 (app/reschedule/[token]/actions.ts) and appointment_has_blocking_dependents (app/(app)/calendar/appointment-repair-actions.ts). Its contents decide whether a client may reschedule and whether an appointment outcome may be reverted, so a studio's own operations depend on it. An earlier revision classified it dead and said so in this very list - a false statement that reached the ZIP README and the settings page, which is exactly the class of untruth this registry exists to remove. Field review before any export: the row is Stripe-linked provider state, and whether a studio can act on any of it outside Hone is the question a later field review has to answer, not this slice.",
  },
  payment_charge_attempts: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The Stripe-verified card ledger. Customer-owned money truth, but the row also carries Stripe account, customer, payment-method, PaymentIntent and charge identifiers, idempotency keys and provider failure codes. A raw dump would export provider identifiers; the field selection is a deliberate decision a later field review must make, not a default.",
  },
  manual_fee_charge_attempts: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Legacy manual fee ledger, same provider-identifier review as payment_charge_attempts.",
  },
  audit_logs: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The studio's own audit trail, which this export writes to on every run. Customer-relevant, but metadata is free-form JSON and needs a field review before any raw dump.",
  },
  appointment_audit: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Appointment lifecycle audit. Its details JSON has historically carried raw booking payloads, so it needs field-level review before export.",
  },
  session_audit: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Session change audit. Same free-form payload review as appointment_audit.",
  },
  imported_treatment_memory_audit_events: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Audit of the import path. Same free-form payload review.",
  },
  client_portal_access_events: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Portal access telemetry (who opened what, when). Security-relevant observation data rather than studio content; review before export.",
  },
  ops_alerts: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Operational alerts, studio-scoped. safe_details is deliberately bounded but is still operational telemetry, and some rows reference Stripe identifiers.",
  },
  client_payment_methods: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Card-on-file metadata. The authoritative copy lives at Stripe; a Hone export would carry provider identifiers and nothing a studio can act on independently.",
  },
  client_stripe_customers: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Stripe customer identifiers per client. Provider identifiers; review before export.",
  },
  stripe_account_provisioning_attempts: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The Stripe Connect onboarding attempt ledger, and it is LIVE: create_or_claim_stripe_account_provisioning, complete_stripe_account_provisioning and mark_stripe_account_provisioning_failed are all invoked from lib/stripe/account.ts, which the payment settings actions and the return/refresh pages drive. It was classified `dead` in the first version of this registry, which was wrong - the liveness check looked for direct table access and could not see a SECURITY DEFINER writer - and that error would have printed a false statement into the generated README and settings page. Field review before any export: the row carries the Stripe account identifier, the onboarding claim token and provider failure detail, none of which a studio can act on outside Hone.",
  },
  stripe_customer_provisioning_attempts: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The Stripe customer provisioning ledger, and it is LIVE: create_or_claim_stripe_customer_provisioning and complete_stripe_customer_provisioning are invoked from lib/stripe/setup-intent.ts, which app/portal/payment-method-actions.ts drives when a client saves a card. Same mis-classification and same correction as stripe_account_provisioning_attempts. Field review before any export: it is per-client provider linkage, so it carries a Stripe customer identifier and nothing independently useful.",
  },
  studio_payment_settings: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Stripe Connect account state per mode. Provider configuration and identifiers, not studio content.",
  },
  calendar_connections: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Which Google account is connected and its sync state. Non-secret half of the connection (the secrets are separately and permanently EXCLUDED); still provider metadata needing review.",
  },
  calendar_event_links: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Mapping between Hone appointments and Google Calendar event ids. Provider identifiers with no standalone studio value.",
  },
  studio_tracking_providers: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Configured marketing-tracking providers. Configuration that can contain provider credentials or ids; review before export.",
  },
  practitioner_notifications: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "In-app notifications to practitioners. Operational rather than record-keeping; decide deliberately.",
  },
  pending_invitations: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Outstanding team invitations. Transient onboarding state; decide deliberately.",
  },
  studio_onboarding: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Onboarding checklist progress. Product state rather than studio content; decide deliberately.",
  },
  session_copy_operations: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Whole-session-copy operation log written by the 0157 command. Provenance for copied charting; decide deliberately.",
  },
  new_client_waitlist_invitations: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Private invitation history for the new-client waitlist, live since migration 0188. The lifecycle itself is studio-owned demand truth and belongs in the backlog alongside new_client_waitlist_entries, so this is PENDING rather than EXCLUDED. It is tier 2 and field-review-required because the row is not only that history: token_hash is security material and MUST NEVER be emitted, raw or otherwise, and the row also carries operational attribution and lifecycle stamps (issued_by_practitioner_id, redeemed_at, expired_at, released_at) whose export shape has not been reviewed. Excluding the whole resource on account of one column would hide legitimate studio-owned invitation history from the backlog; the field review decides the payload column by column, the way calendar_connections separates its non-secret half from secrets that stay permanently excluded.",
  },
  waitlist_invitation_batches: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Over-invite batches the owner confirms for the new-client waitlist: the batch key, the live-count snapshot and who confirmed. Studio-owned operational history; export shape not yet reviewed, so PENDING.",
  },
  waitlist_invitation_batch_items: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "One row per waitlist entry in an over-invite batch with its send state (pending, claimed, issued, sent, failed, skipped). Holds no token, address or phone number. Studio-owned operational history; PENDING.",
  },
  studio_sms_senders: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The per-studio SMS sender Hone rents on a studio's behalf, live since migration 0191 (COMMS-01B). Studio-scoped and genuinely split down the middle, which is why this is a field review rather than a whole-resource verdict: the E.164 number IS studio-meaningful — it is the number their clients see and reply to — while phone_number_sid, messaging_service_sid and provisioning_claim_key are Hone's provider-infrastructure identifiers, carry no customer meaning, and are already withheld from the studio's own browser session by a column-level grant. Dumping them into an export would hand out through one door what the schema deliberately closes at another. The claim key is additionally an idempotency handle whose whole purpose is to be the unique thing that identifies one billable provisioning attempt. Same shape as calendar_connections: a real customer-facing half beside provider material that must never be emitted raw, decided column by column rather than by excluding the resource and hiding the studio's own number from the backlog. No export surface ships in COMMS-01B.",
  },
  sms_outbound_messages: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The outbound SMS delivery ledger, live since migration 0206 (SMS-00): one row per appointment or waitlist-invitation text attempt, with its purpose, status, skip reason and timestamps. It holds no message body and no phone number. Studio-scoped operational history, so PENDING rather than EXCLUDED, and field-review-required for the same reason as studio_sms_senders: provider_message_sid is Hone's provider identifier for one message and carries no customer meaning, while the status history is what a studio would recognise (whether a reminder reached a client). No export surface ships in SMS-00.",
  },
  sms_consent_events: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The SMS consent ledger, live since migration 0409 (texting self-serve PR1): one append-only row per client agreement, keyed by studio, the client's phone number and purpose, with the exact wording the client saw, its version, the source and the time. Studio-scoped evidence about the studio's own clients, so PENDING rather than EXCLUDED; field-review-required because it holds a phone number and consent wording whose export shape has not been reviewed. Deleted with its client. No export surface ships in PR1.",
  },
  waitlist_sms_reconsent_attempts: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Code requests on a waitlist client's own texts-choice link (0428): the studio, the waitlist entry, a hash of the link's one-time value, a keyed hash of the number and the STOP ledger position when the code was asked for. No number, code or message. Studio-scoped evidence about the studio's own waitlist, so PENDING rather than EXCLUDED; field-review-required because its hashes mean nothing to a studio. Deleted with its waitlist entry. No export surface ships with 0428.",
  },
  waitlist_sms_reconsent_events: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "A waitlist client's own choice for that studio's waitlist (0428): texts, confirmed by a code texted to the number on the entry, or email only, from the signed link; the exact wording and version, the method, and when. Lifts no STOP. Holds a keyed hash of the number, never the number. Studio-scoped consent evidence, so PENDING rather than EXCLUDED; field-review-required for its consent wording and hashes. Deleted with its waitlist entry. No export surface ships with 0428.",
  },
  sms_inbound_receipts: {
    kind: "excluded",
    category: "platform",
    reason:
      "Platform-owned receipt log (0410): the provider MessageSid of every inbound STOP / START, kept only so a provider retry is recognised as a duplicate. It holds no studio_id, no phone number and no sender number, so a receipt alone says nothing about a studio.",
  },
  sms_keyword_events: {
    kind: "excluded",
    category: "platform",
    reason:
      "Platform-owned STOP / START ledger, live since migration 0410: one append-only row per inbound keyword, keyed by the sender number and the client's phone (from 0423 kept as a keyed hash, with the plaintext only on rows not yet backfilled), with the provider message id and the time. It has no studio_id column, but from 0423 the sender number is a studio's own number (one active sender per studio, 0191), so a row can identify the studio a person asked to stop hearing from, and the client phone is personal data. It is still not studio-owned data: it is Hone's record of who asked not to be texted from which number, kept across client erasure and studio closure by design (deleting it would text someone who said STOP).",
  },
  sms_platform_numbers: {
    kind: "excluded",
    category: "platform",
    reason:
      "Platform-owned, append-only list (0427) of Hone's own sending identities: its shared number and Messaging Service, who listed them and when. No studio_id and no client data. It keeps Hone's own number from ever becoming a studio sender; a STOP sent to it blocks that number only.",
  },
  sms_legacy_stop_attribution: {
    kind: "excluded",
    category: "platform",
    reason:
      "Platform-owned, append-only, single-row record (0427) of the shared number an operator named for the STOPs received before per-studio senders existed: that number, how many ledger rows took it, who named it and when. No studio_id and no client data.",
  },
  sms_shared_stop_carries: {
    kind: "excluded",
    category: "platform",
    reason:
      "Platform-owned, append-only marker (0427): one row per studio sender and its own number once the shared-number STOPs were carried to it at the move, with the time. No studio_id and no client data. It makes the carry run once and keeps a studio that has moved off the shared number from falling back to it.",
  },
  sms_keyword_backfill_runs: {
    kind: "excluded",
    category: "platform",
    reason:
      "Platform-owned, append-only record (0423) of each run of the one-time keyed-hash backfill of sms_keyword_events: who ran it, when, the key id and a count. No studio_id, no phone number, no hash. It records the backfill; it is not an input to the send verdict.",
  },
  sms_stop_holds: {
    kind: "excluded",
    category: "platform",
    reason:
      "Platform-owned STOP holds from migration 0410. Each hold records the provider message id, a fallback stamp time, and the client or waitlist entry that stays blocked until the ledger records that STOP. No studio_id and no phone number. It is Hone's safety record, not studio data, and it is deleted with its client or entry.",
  },
  appointment_reminder_deliveries: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "The appointment reminder delivery history, added by migration 0507 (SMS-03): one row per 24h or 2h reminder delivered, or possibly delivered, per channel and per start time the appointment had, kept so a rescheduled appointment is reminded about its new time without reminding a time twice. It holds ids, the channel, the interval, the start time and timestamps; no address, phone number, body or provider identifier. Studio-scoped operational history, so PENDING rather than EXCLUDED, decided with sms_outbound_messages and email_outbound_messages. No export surface ships in SMS-03.",
  },
  email_outbound_messages: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The outbound email delivery ledger, live since migration 0212 (DELIVERY-EVENTS-01), the email counterpart of sms_outbound_messages. One row per appointment email attempt, with its purpose, status, skip reason, normalised provider reason codes and timestamps. It holds no recipient address, subject or body. It is studio-scoped operational history, so PENDING rather than EXCLUDED. It is field-review-required for the same reason as sms_outbound_messages: provider_email_id is Hone's provider identifier for one message and means nothing to a customer, while the status history is something a studio would recognise (whether a reminder reached a client's mail server). No export surface ships in DELIVERY-EVENTS-01.",
  },
  client_email_sends: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Introduced by migration 0514. One send claim per client email that is not keyed by an appointment (the declined fee-charge email first): the template key, a dedupe key built from internal ids, an optional suppression key (a client id or the Stripe payment method id), the claim state, attempt count and timestamps. No recipient, subject, body, name or amount. These emails do not write email_outbound_messages, so this is the only record that one was sent: studio-scoped operational history, PENDING rather than EXCLUDED. Field review first, for the same provider-identifier reason as email_outbound_messages (the suppression key can carry a Stripe payment method id).",
  },
  email_provider_events: {
    kind: "excluded",
    category: "platform",
    reason:
      "Hone's intake of Resend's signed delivery webhooks, live since migration 0212 (DELIVERY-EVENTS-01). One receipt per provider delivery, kept so an event is applied exactly once and a lost one can be finished. A receipt carries the provider's delivery id and email id plus normalised reason codes. It holds no studio content, and an unmatched or quarantined receipt is attributable to no studio by construction. What a studio would recognise, whether an email reached a client's mail server, lives on email_outbound_messages, which is decided separately.",
  },
  new_client_waitlist_entry_events: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Append-only lifecycle provenance for waitlist entries, written by trigger on every status change since migration 0188. Studio-owned operational history - it is the only record of a claim/release cycle that issues no invitation - but it is an event log whose payload and export shape have not been reviewed, so it is tier 2 and decided deliberately rather than dumped.",
  },
  waitlist_decline_answers: {
    kind: "exported",
    file: "waitlist-decline-answers.csv",
    csvHeaders: [
      "answer_id", "followup_id", "entry_id", "invitation_id", "client_id", "kind",
      "why_not_work", "better_times", "submitted_at", "answers_erased_at",
    ],
    includedColumns: ["followup_id", "why_not_work", "better_times", "submitted_at", "erased_at"],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
      {
        column: "erased_by_practitioner_id",
        reason: "internal_state",
        note: "Who erased the answers is the studio's own audit detail, not the client's answer; the erased marker (answers_erased_at) is exported.",
      },
    ],
    emittedAs: {
      followup_id: { headers: ["answer_id", "followup_id"], note: "The answer's id is its follow-up's id; emitted under both names." },
      erased_at: { headers: ["answers_erased_at"], note: "The function names the erased marker answers_erased_at." },
    },
    derivedHeaders: {
      entry_id: "the waitlist entry the person answered as",
      invitation_id: "the invitation that was declined",
      client_id: "the client whose normalized email equals the entry's, in this studio; empty when there is none",
      kind: "decline or withdrawal, from the follow-up",
    },
    rowScope:
      "Every saved decline answer of this studio, erased ones included as a marker row. Read only through the owner-gated function export_waitlist_decline_answers after the owner check; the table has no policy and no browser grant.",
    sourceCountCheck: {
      kind: "none",
      reason:
        "The table has no browser-readable surface to count against; the owner-gated database function is its only reader and re-derives ownership itself.",
    },
    description:
      "What waiting-list recipients answered when they said the offered times did not work. An erased answer is a row with no text and the time it was erased.",
    rpcSource: {
      fn: "export_waitlist_decline_answers",
      keyColumn: "answer_id",
      returns: [
        "answer_id", "followup_id", "entry_id", "invitation_id", "client_id", "kind",
        "why_not_work", "better_times", "submitted_at", "answers_erased_at",
      ],
    },
  },
  waitlist_invitation_followups: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "The owner's durable follow-up item for a waitlist invitation that was used without a confirmed booking, draft migration 0313. One row per invitation (unique), with a closed reason code, created and resolved instants and the entry it belongs to. Studio-owned operational history, so PENDING rather than EXCLUDED, decided with new_client_waitlist_entries. It holds no client text, name, contact or appointment time; any free-text response a client later leaves is a separate owner-only column that is not registered here. Rows are erased with the studio. No export surface ships in 0313.",
  },
  waitlist_invitation_bookings: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Evidence link from a waitlist invitation to the appointment its booking command created, draft migration 0313. One row per invitation (primary key), with the studio, the appointment and a created instant. It holds no client text, name or contact; it exists so a reopened, already-used invitation can show the time that was actually booked rather than infer it. Studio-owned operational history, so PENDING, decided with new_client_waitlist_invitations. Rows are erased with the invitation, the appointment or the studio. No export surface ships in 0313.",
  },
  waitlist_times_feedback: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Owner-only record that an invited prospect said the offered times do not work, draft migration 0319. One row per invitation (unique) with an optional free-text note of at most 500 characters written by the recipient, beside the prospect's name on the entry, plus created and acknowledged instants. Client-supplied free text, so tier 1 and PENDING review of retention and export shape: not exported by default and never selected by a count. Rows are erased with the STUDIO only: an invited entry cannot be deleted on its own (invitations are append-only), so person-level erasure of this text is not possible yet (open item L1). No export surface ships in 0319.",
  },
  waitlist_followups: {
    kind: "excluded",
    category: "derived",
    reason:
      "Operational record (ids, status and dates only); contains no client text.",
  },
  waitlist_decline_owner_emails: {
    kind: "excluded",
    category: "derived",
    reason:
      "Operational email-status record (ids, statuses and dates only); contains no client text.",
  },
  waitlist_erase_records: {
    kind: "excluded",
    category: "deliberate_privacy",
    reason:
      "Retained for 30 days by policy, then purged by the scheduled cleanup.",
  },
  waitlist_retention_runs: {
    kind: "excluded",
    category: "platform",
    reason:
      "Platform maintenance log of the waitlist cleanup job (run times and counts only). It has no studio column and holds no client data, so it is not studio content.",
  },
  studio_waitlist_admission_rounds: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "One DURABLE ROW PER ADMISSION ROUND for the new-client waitlist, live since migration 0192 (WAIT-03B). PENDING rather than EXCLUDED because the allowance is the owner's OWN decision about how many people they will admit in a round - studio-owned intent, not a machine-derived projection - and these rows are now the only record of what the studio chose and when. THE SHAPE CHANGED AND SO DID THE STAKES: this was previously one mutable row per studio holding a single current number, which carried no history worth exporting. It is now an append-mostly ledger of rounds, each with its own identity, allowance, opening and closing instants and the practitioners who opened and closed it - so an export that dropped it would lose the studio's admission history outright, and one that emitted only the latest row would silently misrepresent it. Still tier 2 and still decided with new_client_waitlist_entries rather than dumped on its own. No security material and no provider identifier, so no field review is required; opened_by_practitioner_id and closed_by_practitioner_id are ordinary attribution of the kind new_client_waitlist_entries already carries. No export surface ships in WAIT-03B.",
  },
  new_client_waitlist_entry_preferences: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Which days a waiting prospect told the studio they can attend (weekdays / weekends / both), live since migration 0193 (WAIT-ADMIT-01). Tier 1 for the same reason new_client_waitlist_entries is: this is the prospect's OWN answer, a one-to-one attribute of a studio-owned demand record rather than an event log or a derived projection, and the absence of a row is itself the meaningful state (nobody has asked yet). It carries no security material and no provider identifier, so it needs no field review; recorded_by_practitioner_id is ordinary attribution of the kind new_client_waitlist_entries already carries at tier 1 (claimed_by_practitioner_id, removed_by_practitioner_id, created_by_practitioner_id). It should be decided with new_client_waitlist_entries, whose demand records it belongs to. No export surface ships in WAIT-ADMIT-01.",
  },
  new_client_waitlist_preference_grants: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The expiring, hashed capability that lets a prospect update their own availability without an account, live since migration 0193 (WAIT-ADMIT-01). Same verdict and the same reasoning as new_client_waitlist_invitations, which this table deliberately mirrors: the lifecycle is studio-owned truth about who was asked and when, so PENDING rather than EXCLUDED, but token_hash is security material and MUST NEVER be emitted, raw or otherwise, and the row also carries operational attribution and lifecycle stamps (issued_by_practitioner_id, redeemed_at, revoked_at) whose export shape has not been reviewed. Excluding the whole resource on account of one column would hide legitimate history from the backlog; the field review decides the payload column by column. The schema already withholds token_hash from the studio's own browser session by a positive column-level SELECT grant, and an export must not hand out through one door what the schema closes at another. No export surface ships in WAIT-ADMIT-01.",
  },
  studio_email_template_versions: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "The wording an owner writes for each client email, live since migration 0506 (email templates): one row per draft, published or superseded version, so it holds the published wording and its history. Practice content the studio authored, the same tier 1 class as studio_waitlist_admission_policy. It holds no client data: the client facts in a sent email are filled in at send time and never stored here. No export surface ships with email templates.",
  },
  studio_email_branding: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "A studio's email branding, live since migration 0506 (email templates): the design, colours, font, button shape and logo path the owner chose, plus an unpublished draft of them. Practice configuration the studio authored; no client data. The logo itself is in storage:studio-email-assets. No export surface ships with email templates.",
  },
  studio_email_branding_versions: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Each published version of a studio's email branding, live since migration 0506 (email templates), so an owner can see and restore earlier branding. Practice configuration history the studio authored; no client data. No export surface ships with email templates.",
  },
  studio_email_template_counters: {
    kind: "excluded",
    category: "derived",
    reason:
      "The last version number handed out per studio and email, live since migration 0506, so a discarded draft's version is never reused. Internal allocation state: it holds no wording, branding or client data, and every version it counts is in studio_email_template_versions.",
  },
  studio_waitlist_admission_policy: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "How an owner wants their waitlist ranked and how many people they invite at a time, live since migration 0193 (WAIT-ADMIT-01). STANDING BUSINESS CONFIGURATION THE OWNER AUTHORED, which is the tier 1 class studio_availability_default (\"practice configuration it authored\") and studio_recurring_break_rules (\"the rule, not the derived occurrence, is the studio's fact\") already occupy. It is deliberately NOT grouped with studio_waitlist_admission_rounds despite the adjacent name: that table holds THIS ROUND's transient allowance — per-round workflow state — whereas this one holds the durable policy a studio sets once and keeps. Not provider telemetry, not credential material, not audit telemetry, so no field review is required; ranking_policy is the owner's own configuration document rather than a machine-derived payload, and updated_by_practitioner_id is ordinary attribution. Absence of a row means FIFO, so a studio that has configured nothing has nothing here to export. No export surface ships in WAIT-ADMIT-01.",
  },
  "storage:studio-email-assets": {
    kind: "pending",
    ticket: "TRUTH-01C",
    tier: 1,
    reason:
      "The public bucket holding the logo each studio uploads for its client emails (0506, email templates), one small PNG or JPEG under the studio's own folder. A studio-owned asset, not client data. It cannot ship on the current path for the same reason as storage:treatment-images: the exporter returns one string from a server action, which is not a mechanism for binaries.",
  },
  "storage:client-identification-photos": {
    kind: "pending",
    ticket: "TRUTH-01C",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "The private bucket holding client identification photos (0375), apart from treatment photography. Consent-bound and deleted on withdrawal; an export of it needs its own consent and deletion decision. PENDING grants no export authority.",
  },
  "storage:treatment-images": {
    kind: "pending",
    ticket: "TRUTH-01C",
    tier: 1,
    reason:
      "The private bucket holding every treatment photo a studio has taken. It is the single largest studio-owned asset the export does not carry, and it CANNOT ship on the current path: the exporter returns one base64 string from a server action, which is not a mechanism for an image corpus. A later export slice is the asynchronous, object-storage-backed export that makes binaries possible; deferring it here is a capability statement, not a decision that photos do not matter. Terms section 6 defines Your Data to include photos, so the settings page must say plainly that this export does not contain them.",
  },

  client_id_photos: {
    kind: "pending",
    ticket: "TRUTH-01C",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "The client's optional identification photo (0375). Consent-bound and deleted on withdrawal, removal or client archive, so it must never travel in an export without its own decision about consent and deletion. PENDING grants no export authority.",
  },
  client_id_photo_consents: {
    kind: "pending",
    ticket: "TRUTH-01C",
    tier: 1,
    reason:
      "Append-only consent evidence for the identification photo: who provided, who recorded, channel, time, wording version and hash. Studio-held evidence, decided with the photo itself. No export surface ships in 0375.",
  },
  client_id_photo_audit: {
    kind: "pending",
    ticket: "TRUTH-01C",
    tier: 2,
    reason:
      "Image-free audit facts for identification photos (actor, client reference, event, time). Operational history, decided with the consent evidence.",
  },
  studio_client_id_photo_settings: {
    kind: "pending",
    ticket: "TRUTH-01C",
    tier: 2,
    reason:
      "The per-studio OFF-by-default switch for identification photos, operator-controlled. Configuration the studio does not author.",
  },
  studio_client_id_photo_switch_log: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Append-only log of operator changes to the identification-photo switch. Platform operations record, not studio content.",
  },
  client_id_photo_wording_versions: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "The platform's versioned consent wording. The text a client agreed to is identified by version and hash on the consent rows.",
  },
  first_visit_card_attempts: {
    kind: "excluded",
    category: "security",
    reason:
      "0472 setup bindings tie one held booking to the current card authorization and connected account. They contain internal verification identifiers, not charges or payment records.",
  },
  public_booking_holds: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Short-lived booking holds (0470): the slot a client held for 20 minutes while finishing booking steps, and whether it became an appointment. Client data with no lasting meaning once closed; deleted with the client by ON DELETE CASCADE and has no separate removal job.",
  },
  client_reminder_preferences: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "A client's own reminder opt-outs (0466): which of the 24h and 2h email and text reminders they turned off. Client personal data, so a client export must carry it once emitted; deleted with the client by ON DELETE CASCADE. It only restricts delivery and is never SMS consent, which stays on clients.",
  },
  client_profile_changes: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Append-only audit of a client's own portal profile edits (0469): which fields changed, when, and the portal session. Field names only, never values. Deleted with the client by ON DELETE CASCADE.",
  },
  studio_intake_questions: {
    kind: "pending",
    ticket: "TRUTH-01C",
    tier: 2,
    reason:
      "The studio's own added intake questions (0468). Studio-authored configuration with no client data; each issued intake keeps its own copy in client_intake_forms.questionnaire_snapshot, which travels with the intake export. Deleted with the studio.",
  },
  client_id_photo_pending_object_deletions: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Transient queue of storage objects awaiting deletion through the Storage API. Holds only paths already removed from the record; never studio content.",
  },

  delivery_concerns: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Owner-reported \"client says they did not receive it\" records, live since migration 0221 (DELIVERY-VISIBILITY-04). Studio-scoped operational history the owner created themselves: which message, which appointment, when, and what the delivery ledger said at that moment. It holds no free text, no client address and no provider payload, so it needs no field review. It is PENDING rather than EXCLUDED because the studio authored it, and it is decided with email_outbound_messages, whose attempts it refers to. No export surface ships in DELIVERY-VISIBILITY-04.",
  },
  delivery_incidents: {
    kind: "excluded",
    category: "derived",
    reason:
      "Deduplicated delivery-failure incidents, live since migration 0215 (DELIVERY-VISIBILITY-01). Each row is derived from attempts on the SMS and email delivery ledgers (one open row per studio, channel, purpose and failure class) and holds counts, timestamps and reason slugs, nothing a studio authored. The underlying attempt history is decided with sms_outbound_messages and email_outbound_messages.",
  },
  delivery_sweep_heartbeat: {
    kind: "excluded",
    category: "platform",
    reason:
      "One row recording Hone's last email delivery-event recovery sweep, live since migration 0215 (DELIVERY-VISIBILITY-01). Platform scheduler health, holding no studio data.",
  },
  hone_billing_events: {
    kind: "excluded",
    category: "platform",
    reason:
      "Migration 0387 (paid studio signup). One text id per Stripe billing event Hone has already handled, kept only so a replayed webhook is applied once. It holds no studio, client or owner data and no provider payload, and no API role can read it.",
  },
  hone_renewal_invoices: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Migrations 0387 and 0389 (paid studio signup). Hone's own record of each subscription renewal invoice for a studio's paid plan: the provider invoice id, the failure and settlement instants, whether it was paid, and the former subscription id after a plan change. It holds no client data. Whether the owner receives their own Hone invoice history in the export (rather than through the billing portal), and in what form, is decided with the other operational records. It is not exported yet, and the provider ids must not be dumped raw.",
  },
  hone_access_endings: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason: "Migration 0601. Each notice that a studio's complimentary access ends: the last day, who set it and why, and whether it was taken back. It holds no client data. Whether the owner gets it in the export is decided with the agreement; it is not exported yet, and the operator's reason must not be dumped raw.",
  },
  hone_checkout_consents: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Migration 0602 (subscription tax and consent). What the owner agreed to before each Checkout that starts a monthly charge with Hone: the versions of the Terms, the privacy policy and the charge authorization, and for the charge the plan, the amount, the currency, the words and the time. The record stays when the purchase or the account is deleted; only its link becomes empty, and the provider's own checkout and subscription ids stay, so the record can still be matched to the payment it allowed. It holds no client data, no name and no address, and the provider ids must not be dumped raw. Whether and how the owner gets this record in the export is decided with their signup and subscription record; it is not exported yet.",
  },
  hone_signup_attempts: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Migrations 0387 to 0389 (paid studio signup). The owner's own signup and subscription record with Hone: the chosen plan, the owner and studio names and the owner's email, the provider customer, subscription and checkout ids, the paid, canceled and pending-change state and the seat revision. It holds no client data. Whether and how the owner gets this record in the export is decided with the other operational records; it is not exported yet, and the provider ids must not be dumped raw.",
  },
  hone_terms_notice_choices: {
    kind: "excluded",
    category: "platform",
    reason: "Migration 0607. Hone's own note of which owner an operator leaves out of the email about new Terms, and who decided it. It holds no client data, and no API role except the server can read it.",
  },
  hone_studio_accounts: {
    kind: "excluded",
    category: "platform",
    reason: "Migration 0599. Hone's own sales record of a new studio: the owner's name and phone, business region, expected start, referral source and Hone's internal notes. It holds no client data, and no API role except the server can read it.",
  },
  hone_studio_agreements: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason: "Migration 0599. What Hone and the studio agreed: plan, seats, free access, the exact text and who accepted it when. It holds no client data. Whether the owner gets it in the export is decided with the other subscription records; it is not exported yet, and the operator's reason must not be dumped raw.",
  },
  hone_studio_drafts: {
    kind: "excluded",
    category: "platform",
    reason: "Migration 0599. The operator's unfinished Create Studio forms, before a studio exists. No API role except the server can read it.",
  },
  hone_studio_messages: {
    kind: "excluded",
    category: "platform",
    reason: "Migrations 0599, 0607 and 0637. Hone's outbox of emails to a studio's owner (invitation, end of free access, new Terms, access suspended or back), with the delivery state. It holds no client data, and no API role except the server can read it.",
  },
  hone_studio_closures: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason: "Migration 0632. Each time Hone suspended or archived the studio and gave access back: from when, until when, why, and what happened to billing. It is about the studio itself and holds no client data. It is not in the export yet: the operator's address and internal wording need a field decision first.",
  },
  hone_studio_closure_members: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason: "Migration 0632. Which practitioners and receptionists lost access when Hone closed the studio, so that the same people get it back. It holds no client data. It belongs with the closure record and is decided together with it; it is not in the export yet.",
  },
  hone_studio_deletion_requests: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason: "Migration 0632. Each request to delete the studio's records: when it was made, until when the records are kept and under which rule, what it would affect, and the decision. It is about the studio's own records and holds no client's name. It is not in the export yet: the operators' addresses and internal notes need a field decision first.",
  },
  hone_billing_pauses: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason: "Migration 0632. Each time Hone paused what the studio pays and resumed it: when and why. It holds no client data. It is decided with the other subscription records and is not in the export yet: the provider's subscription id, the operator's address and internal wording need a field decision first.",
  },
  hone_subscription_changes: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason: "Migration 0630. The history of the studio's own subscription with Hone: active, past due, paused or ended, with the plan, the price and the dates. It holds no client data. It is decided with the other subscription records and is not in the export yet.",
  },
  hone_offer_prices: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason: "Migration 0633. When a price that the owner accepted was asked for, took effect and ended on the studio's running subscription. It holds no client data. It belongs with the agreement and is decided together with it; it is not in the export yet, and the provider's subscription id needs a field decision first.",
  },
  hone_money_entries: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason: "Migration 0630. What the studio paid Hone for its subscription, one row for each payment, refund or dispute, with the tax. It is never what clients pay the studio. The owner's own payments are decided with the renewal invoices and are not in the export yet. The provider's ids need a field decision, and the rows with the provider's fee are Hone's own cost.",
  },
  hone_money_syncs: {
    kind: "excluded",
    category: "platform",
    reason: "Migration 0630. Hone's own log of each comparison of its books with the payment provider: the time span, whether it worked and how many records it added. It names no studio and holds no client data, and no API role except the server can read it.",
  },
  hone_invoice_tax_reviews: {
    kind: "excluded",
    category: "platform",
    reason: "Migration 0630. Hone's own check of whether tax on one of its subscription invoices needs a correction, with the reviewer's note. It changes nothing on the invoice and holds no client data. No API role except the server can read it.",
  },
  hone_tax_registration_reviews: {
    kind: "excluded",
    category: "platform",
    reason: "Migration 0630. What Hone confirmed about its own tax registrations: the place, the selling entity, the number and the start. It is about Hone, not about any studio, and no API role except the server can read it.",
  },
  hone_issue_actions: {
    kind: "excluded",
    category: "platform",
    reason: "Migration 0634. Hone's own history of technical problems that an operator closed or opened again, with the operator's note. One entry can cover several studios. It holds no client data, and no API role except the server can read it.",
  },
  hone_sample_rows: {
    kind: "excluded",
    category: "platform",
    reason: "Migrations 0631 and 0632. Made-up studios, people and amounts for Hone's test site. No row is about a real studio or client, and no API role except the server can read it.",
  },
  hone_support_sessions: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason: "Migration 0606. Each time Hone asked to look at the studio: who, why, which parts, how long, the owner's answer and how it ended. It holds no client data. The owner reads all of it in Settings, Support access; it is not in the export yet.",
  },
  hone_support_views: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason: "Migration 0606. Each part of the studio that Hone support opened, and when. It holds no client data. The owner reads all of it in Settings, Support access; it is not in the export yet.",
  },
  hone_subscription_notices: {
    kind: "excluded",
    category: "platform",
    reason:
      "Migrations 0387 and 0389 (paid studio signup). Hone's own queue state for the subscription receipt, warning and pause emails: the invoice id, the kind, retry and lease instants, the send time and a payload hash. It holds no message body, no client data and no address, and no API role can read it.",
  },
  machine_profile_field_contract: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Introduced by migration 0223 (MPX-03, #829). The FIELD half of the published contract: for a (profile, version, mode), which fields exist, in what native unit and precision, and what kind of quantity each is. The setup-group recording command that 0223 introduced validates every reading against it and derives unit and precision from it. Like its mode-level parent it is a GLOBAL PRODUCT FACT with no studio_id, published by deployment authority only and immutable once published, holding no client, clinical or provider data. A studio export probably should not carry it, but an exported reading is only interpretable against the contract version it was captured under, so the decision belongs with whoever decides the readings' disposition.",
  },
  machine_profile_mode_contract: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Introduced by migration 0223 (MPX-03, #829) when field-contract validation moved into the recording command's authority boundary. The MODE-level half of the published contract for a (profile, version, mode): how many independently controlled channels the model has and any physical option the mode requires. It is a GLOBAL PRODUCT FACT, not studio data - there is no studio_id, it is published by deployment authority only, and it is immutable once published. It holds no client, clinical or provider data. A studio export almost certainly should NOT carry it, but it may need to be resolvable to interpret exported readings, so the decision belongs with whoever decides the readings' disposition.",
  },
  platform_lead_alerts: {
    kind: "excluded",
    category: "platform",
    reason:
      "Hone's own operator-alert state for its sales leads, live since migration 0213 (LEAD-ALERT-01): one row per demo_requests or waitlist lead, holding only the alert's status, attempt count, lease and provider message id. The leads it points at are platform records excluded above, and the table carries no studio_id, so it is no studio's content.",
  },
  studio_signup_alerts: {
    kind: "excluded",
    category: "platform",
    reason:
      "Hone's own operator-alert state for new studios (migration 0413): one row per studio saying whether Hone's internal signup email was sent, with its attempt count, timestamps and a random provider idempotency key. It is about the studio, not by or for it: it holds no client, clinical or studio-authored data, and no API role can read it, so it is no studio's content.",
  },
  studio_welcome_emails: {
    kind: "excluded",
    category: "platform",
    reason:
      "Hone's own delivery state for the one \"Welcome to Hone\" email it sends a new studio's owner (migration 0430): one row per studio with the plan, whether the studio was paid for or made by Hone's operator, the send status, attempt count, timestamps and a random provider idempotency key. No message, address or client content, and no API role can read it. It is Hone's record of its own email, not data the studio created.",
  },
  studio_booking_page_reviews: {
    kind: "excluded",
    category: "platform",
    reason:
      "Hone's own operator review state for a self-serve studio's public booking page (migration 0437): one row per paid self-serve studio, with when Hone's operator reviewed the page and which operator did. While it is unreviewed the page is marked noindex. It holds no client, clinical or studio-authored data, only the service role can read it, and the reviewer is Hone staff, so it is Hone's record about the studio, not data the studio created.",
  },
  studio_machines: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Introduced by migration 0223 (MPX-02, #829). The studio's own list of physical electrolysis machines: a display name, the catalogue profile and version it was registered against, the options physically fitted, and a retirement instant. It holds NO client or clinical data and no provider identifier. It is plainly studio-owned content and a studio export should probably carry it, but that is a product decision this lane was not asked to make, so nothing is claimed here. Whoever takes it should note that treatment_setup_readings references this table, so exporting the readings without the machines would leave an unresolvable identifier in the archive. Migration 0385 adds is_unspecified: an inert, internal placeholder row per studio and xCell Pur version, named 'Machine not specified', created by a practitioner's first MultiPlex save in a studio with no registered machine. It is not a machine the studio owns, so an export of this table must exclude rows where is_unspecified, and any file that emits studio_machine_id (treatment_setup_readings) must leave it blank for such a row.",
  },
  studio_portal_presentations: {
    kind: "pending", ticket: "TRUTH-01B", tier: 2,
    reason: "Studio-authored client portal wording, overview order and published state. These presentation settings contain no client records and are considered alongside other studio settings for export.",
  },
  studio_cancellation_fee_rule_changes: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "The studio's own record of changes to its cancellation fee tiers: the previous and new rule, who changed it and when. It holds no client data and no free text, only a staff user id. It is not in this export yet; whether it is included is decided together with the studio's other settings histories.",
  },
  studio_cancellation_fee_rules: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "The studio's current cancellation fee tiers: one row per studio holding the notice window in hours, a fixed or percentage rate for the notice window and for the same day, whether charging is switched on, the revision and a hash of the policy text the owner reviewed. It is studio payment configuration, not client data, and holds no free text. It is not in this export yet; it is decided together with the studio's other payment settings.",
  },
  studio_manual_fee_setting_changes: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "The studio's own record of changes to its manual late-cancellation and no-show fee settings (0351): which setting, the old and new value, who changed it and when. Studio-owned settings history, so PENDING rather than EXCLUDED; the same class as studio_payment_jurisdiction_changes. It holds no client data and no free text (the field is a fixed list), only a staff user id, so it needs no field review, but whether an owner's export includes it is decided with the other settings histories.",
  },
  studio_platform_fee_acceptances: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: false,
    reason:
      "0597: the studio owner's own acceptance of Hone's platform fee: rate, wording version, who and when. No client data and no free text. Decided together with the studio's other settings histories.",
  },
  studio_platform_fee_audit: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "0597: operator record of switching a studio's platform fee on or off, with free-text actor and reason. Operator records; review before any export.",
  },
  studio_platform_fee_stops: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "0666: operator record of stopping a studio's platform fee, with free-text actor and reason. Operator records; review before any export.",
  },
  studio_platform_fee_exemptions: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "0597: operator record of a studio's exemption from Hone's platform fee, with free-text actor and reason. Operator records; review before any export.",
  },
  studio_platform_fee_settings: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "0597: whether a studio pays Hone's platform fee and at which rate, with an operator reference. The fee on each payment is what the studio's payment export shows.",
  },
  studio_payment_jurisdiction_changes: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "PAY-CCY-02 (0214): operator audit of payment country/currency changes, with free-text actor and reason. Operator records; review before any export.",
  },
  studio_payment_jurisdictions: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "PAY-CCY-02 (0214): the studio's payment country and charge currency. Payment configuration, not studio content; the currency of every exported amount is the deciding reader, so decide deliberately.",
  },
  studio_receptionists: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The studio's front-desk team, live since migration 0216 (STUDIO-READY-02a): who holds receptionist access, under what display name, and whether that access is active. Studio-owned staffing records, so this is PENDING rather than EXCLUDED. It is tier 2 and field-review-required because the row also carries the Supabase auth user identifier — platform identity, which practitioners.csv already withholds — and the owner attribution created_by_practitioner_id, whose export shape has not been reviewed.",
  },
  studio_sms_pause_events: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Hone operations' append-only history of pausing and resuming one studio's SMS, live since migration 0427: action, time, the operator's handle, the database role and a free-text reason. Studio-scoped, so PENDING rather than EXCLUDED: whether and when the studio's texts were paused is studio-meaningful, while the operator handle, database role and reason are Hone's own operational notes whose export shape has not been reviewed. Revoked from every client role; written and read only through service-role commands. No export surface ships in 0427.",
  },
  studio_sms_sender_campaign_bindings: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "What a provider check observed about a studio sender's Messaging Service and its US A2P campaign, one current row per sender, live since migration 0229. Studio-scoped and split like studio_sms_sender_registrations: whether the campaign was verified, and when it was checked, are studio-meaningful, while messaging_service_sid and campaign_sid are Hone's provider identifiers with no customer meaning. Decided column by column, not excluded. Revoked from every client role; read only through the service-role snapshot. No export surface ships in SMS-CAMPAIGN-BINDING-01.",
  },
  studio_sms_identities: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "A studio's current owner-confirmed texting name and HELP contact (an email address or phone number), with who confirmed it and when, live since migration 0429. Studio-owned configuration, so PENDING rather than EXCLUDED; field-review-required because sms_help_contact_confirmed_by is the Supabase auth user identifier. Read by the service role only; written only by record_studio_sms_sender_owner_consent. No export surface ships yet.",
  },
  studio_sms_customer_profiles: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason: "Studio business verification state (0464). Review the status and dates separately from provider profile identifiers before export.",
  },
  studio_sms_sender_owner_consents: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The studio owner's consent to setting up the studio's sending number, live since migration 0429: which owner confirmed, when, the exact wording and version of each statement, the two choices, select/connect, and the texting name and HELP contact confirmed with it. Studio-owned evidence, so PENDING rather than EXCLUDED; field-review-required because owner_user_id is the Supabase auth user identifier. It holds no client data and never the owner's test number; the HELP contact may be the studio's own phone number. Revoked from every client role and the service role; written only by record_studio_sms_sender_owner_consent. No export surface ships yet.",
  },
  studio_sms_shared_number_requests: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "A studio owner's earlier request to text from Hone's shared Canadian number and Hone's decision, live once migration 0576 is applied and written by nothing since 0663: who asked and when, the answer, when and by whom, and the decline reason. Studio-owned, so PENDING rather than EXCLUDED; field-review-required because requested_by is the Supabase auth user identifier and decided_by names Hone staff. Holds no client data. Revoked from every client role and the service role. No export surface ships yet.",
  },
  studio_shared_texting_agreements: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The studio owner's agreement when they turned texts on from Hone's shared Canadian number, live once migration 0663 is applied: who, when, the version and the exact words. Studio-owned evidence, so PENDING rather than EXCLUDED; field-review-required because agreed_by is the Supabase auth user identifier. Holds no client data. Revoked from every client role and the service role; written only by turn_on_shared_texting. No export surface ships yet.",
  },
  studio_shared_texting_days: {
    kind: "excluded",
    category: "platform",
    reason:
      "How many message parts a studio sent from Hone's shared number on a day, live once migration 0663 is applied. Counters that hold Hone's spending limits, never a record of a message or a client. Written only by reserve_shared_texts.",
  },
  shared_texting_switch: {
    kind: "excluded",
    category: "platform",
    reason:
      "Hone's one row that opens the shared number for Canadian studios, live once migration 0663 is applied. It belongs to no studio. Written only by set_shared_texting_open.",
  },
  studio_twilio_accounts: {
    kind: "excluded",
    category: "platform",
    reason:
      "Which Twilio subaccount Hone made for a studio, its state and the marks of the check for missed texts, live once migration 0650 is applied. Hone's own provider bookkeeping: a provider identifier and lease times, no client data and nothing the studio wrote. The number itself is in studio_sms_senders. Revoked from every client role and the service role; read and written only by the 0650 commands.",
  },
  studio_texting_days: {
    kind: "excluded",
    category: "platform",
    reason:
      "How many message parts one Twilio subaccount sent on a day, live once migration 0660 is applied. Counters that hold Hone's spending limits, never a record of a message or a client. Written only by the 0660 commands.",
  },
  studio_texting_costs: {
    kind: "excluded",
    category: "platform",
    reason:
      "What a studio's texting cost Hone at Twilio per month, live once migration 0660 is applied. Hone's own cost, never charged to a client or shown to a studio. No message and no client data. Written only by the 0660 commands.",
  },
  studio_text_choices: {
    kind: "excluded",
    category: "platform",
    reason:
      "Which texts a studio's owner chose during set-up, live once migration 0662 is applied. A step on the way: at the approval the choice becomes the studio's own switches, which are exported with the studio. No client data. Written only by the 0662 commands.",
  },
  studio_texting_emails: {
    kind: "excluded",
    category: "platform",
    reason:
      "Which emails about setting up texts Hone sent a studio's owner, and the owner's stop of the reminders, live once migration 0661 is applied. Delivery bookkeeping: no text of an email and no client data. Written only by the 0661 commands.",
  },
  studios_made_before: {
    kind: "excluded",
    category: "platform",
    reason:
      "Which studios existed when 0661 was applied and when texting from Hone's shared number was first opened, so that neither starts anything for them. Studio ids only. Written once for each moment.",
  },
  texting_limit_settings: {
    kind: "excluded",
    category: "platform",
    reason:
      "Hone's one row of texting limits and message prices, live once migration 0660 is applied. It belongs to no studio. Changed only by an operator in the database.",
  },
  studio_sms_campaign_sweep_attempts: {
    kind: "excluded",
    category: "platform",
    reason:
      "When the daily carrier-campaign check last attempted each studio, live since migration 0429: a rotation stamp so every studio is checked in turn, never evidence of approval. Platform bookkeeping, not studio content. Revoked from every client role and the service role; written only by studio_sms_campaign_sweep_batch.",
  },
  studio_sms_sender_test_verifications: {
    kind: "excluded",
    category: "security",
    reason:
      "Short-lived results of Twilio Verify checks of the number an owner types for the sender picker's test text, live since migration 0429. Security material, not studio content: the number only as a keyed hash, no code, and stamps, purged an hour after each start. Exporting it would serve no departing studio. Revoked from every client role and the service role; written only by its service-role commands.",
  },
  studio_sms_sender_registrations: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "US registration evidence (10DLC or toll-free verification) for a studio's live SMS sender, live since migration 0217 (SMS-SENDER-REG-01). Studio-scoped and split like studio_sms_senders: the registration status and what is missing are studio-meaningful, while provider_reference is a provider brand or campaign identifier already withheld from the studio's own session by a column grant. Decided column by column, not excluded. No export surface ships in SMS-SENDER-REG-01.",
  },
  studio_sms_sender_stop_preflights: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The recorded inbound STOP preflight of a studio sender, one current row per sender, live since migration 0230. Studio-scoped and split like studio_sms_sender_campaign_bindings: whether the STOP path passed, which checks passed, and when it was checked are studio-meaningful, while messaging_service_sid is Hone's provider identifier and webhook_base and credentials_epoch are Hone deployment configuration with no customer meaning. It holds no secret and no free text. Decided column by column, not excluded. Revoked from every client role; read only through the service-role snapshot. No export surface ships in SMS-STOP-PREFLIGHT-RECORD-01.",
  },
  treatment_area_create_claims: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Introduced by migration 0223 (MPX-03, #829) to make the INITIAL save of a treatment area repeatable. One row per (session, caller-supplied retry key), recording a digest of the whole initial payload together with the block, entry and submission that key produced - so a retry after a lost response returns the original area instead of creating a second one carrying a second copy of the settings. TIER 2 RATHER THAN 1 because nothing in it is clinical content: it is a RECEIPT for a transport, and the three ids in it point at rows that each carry their own disposition in this registry. THE OBVIOUS ANSWER IS AN EXCLUSION on the same footing as studio_calendar_reservations - but `derived` would be an OVERCLAIM, and saying so is the point of leaving this pending. Two of its columns exist nowhere else: `idempotency_key`, which is opaque and minted by the caller's browser, and `payload_digest`, an md5 over the save's arguments. Neither is derivable from the rows it points at, and neither would mean anything to a client reading an archive - which is an argument for excluding it, not for calling it derived. It is studio-scoped and member-read like everything else here, because a key names a session and a session names a client.",
  },
  block_write_receipts: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Introduced by migration 0301 so a machine-identity write or a readings submission that committed and whose answer was lost can be answered again with the block version THAT write produced. One row per (treatment area, kind, caller-supplied retry key): a digest of the identity chosen, the identity itself (model id, unit id, mode key) and the updated_at the write produced. TIER 2 and the same disposition as treatment_area_create_claims, for the same reason: nothing in it is clinical content or free text, it is a RECEIPT for a transport, and the ids in it point at rows that each carry their own disposition in this registry. Left pending rather than declared derived because `idempotency_key` is opaque and minted by the caller's browser and `payload_digest` is a hash of the choice, so neither exists anywhere else to be re-derived from. RLS is on, no policy exists and every API role's privileges are revoked: only the 0301 commands write it, in the transaction of the write it describes. Kept for the life of the block (no pruning).",
  },
  treatment_setup_captures: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Introduced by migration 0223 (MPX-03, #829) when per-field revisions were replaced by atomic captures. One row per act of recording a settings group against a treatment block: which unit, which catalogue profile version, which mode, which channels, by whom, when, and which revision of that group it is. It is CLINICAL and studio-owned - the readings in treatment_setup_readings hang off it, and exporting readings without their captures would leave each reading unable to say what it was recorded under or in what order. Its disposition should therefore follow whatever treatment_setup_readings is given, and this lane was not asked to make that product decision. Note it carries recorded_by_practitioner_id, so it names a practitioner but no client directly.",
  },
  treatment_setup_readings: {
    kind: "exported",
    file: "treatment_setup_readings.csv",
    csvHeaders: ["id","session_block_id","studio_machine_id","machine_profile_id","machine_profile_version","mode_key","group_key","channels","stage_key","field_key","value_numeric","value_text","absence_reason","native_unit","decimals","observation_source","revision","recorded_by_practitioner_id","recorded_at","capture_id"],
    includedColumns: ["id","session_block_id","studio_machine_id","machine_profile_id","machine_profile_version","mode_key","group_key","channels","stage_key","field_key","value_numeric","value_text","absence_reason","native_unit","decimals","observation_source","revision","recorded_by_practitioner_id","recorded_at","capture_id"],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
    ],
    sourceCountCheck: { kind: "studio_scoped" },
    rowScope: "Every machine-native reading (for example xCell Pur MultiPlex) this studio has recorded, one row per field per capture, including readings under a removed area. A field left blank at the machine has NO row: a blank is never exported as 0.",
    description:
      "What a machine actually showed for a treatment area: mode, group, stage, field, value with the machine's own unit and decimals, and who recorded it and when. value_numeric is written to the contract's decimals (1.80 stays 1.80). Join to electrolysis_entries.csv by session_block_id = block_id. A native area's legacy pulse_count is blank in electrolysis_entries.csv: its pulse count is the snap_count row here.",
  },
  treatment_setup_submissions: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Introduced by migration 0223 (MPX-03, #829) when a Save of machine settings became ONE atomic fact rather than several independent calls. One row per press of Save, recording the setup identity it was made under - which physical unit, which catalogue profile version, which mode - plus a caller-supplied retry key and a digest of the payload, so a repeat after a lost response returns the original instead of appending a second capture. It is CLINICAL and studio-owned: the captures in treatment_setup_captures carry its id, and a submission without them says only that a save happened, while captures without it lose which groups were entered together in one act. Its disposition must therefore follow whatever treatment_setup_captures and treatment_setup_readings are given, and this lane was not asked to make that product decision. PROVENANCE: it carries recorded_by_practitioner_id, so it names a practitioner but no client directly - the client is reachable only through session_blocks -> sessions. The retry key is caller-supplied and opaque, and payload_digest is an md5 over the settings payload, not the readings themselves, so neither carries clinical values of its own; both are nonetheless studio-scoped operational metadata rather than anything a client would recognise, which is a reason to think an exported archive wants the captures and readings and not these two columns.",
  },
  studio_machine_models: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Introduced by migration 0435 (machine switches). One row per studio and supported machine model: whether the OWNER has switched that model on for the studio's charting. It is studio-owned configuration, not a treatment record, and nothing in a client's record depends on it (a treatment keeps the machine it was charted with whatever this says). Not exported yet; a studio leaving would want its machine choices listed with the registered machines, which is a later field review.",
  },
  studio_default_machine: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Introduced by migration 0520. One row per studio at most: which registered physical unit a new treatment area starts on, set by the owner. Studio-owned configuration, a starting point rather than a record of what was used (what was used is on the treatment). Not exported yet; it belongs with the machine choices in the same later field review.",
  },
  studio_machine_default: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Introduced by migration 0435 (machine switches). One row per studio: which switched-on model a new treatment area starts on (always one, always switched on). Studio-owned configuration, a starting point rather than a record of what was used (what was used is on the treatment). Not exported yet; it belongs with the machine choices in the same later field review.",
  },
  studio_machine_setting_events: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Introduced by migration 0435 (machine switches). An append-only audit log of changes to a studio's machine choices: which model or default changed, the new value, the practitioner account that did it and when, and the creation of a Senior 3G or Junior 3G unit when the owner switches that model on. It carries a user id and a free-form value object, so it must be reviewed field by field before it is dumped raw, which is why it is not exported yet.",
  },
  insurance_batches: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "Month-end lists of claims: dates, and when the owner sent them outside Hone. (migration 0671). NOT included in this CSV export yet: insurance details need a field and privacy review first.",
  },
  insurance_claims: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Claims prepared for insurers, with a copy of the client, insurance, diagnosis and provider details as they were on the day. (migration 0671). NOT included in this CSV export yet: insurance details need a field and privacy review first.",
  },
  insurance_claim_events: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Everything that happened to a claim. Append-only. (migration 0671). NOT included in this CSV export yet: insurance details need a field and privacy review first.",
  },
  insurance_payments: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "What an insurer answered for a claim. The money itself is the visit's own recorded payment, which has its own export decision. (migration 0671). NOT included in this CSV export yet: insurance details need a field and privacy review first.",
  },
  insurance_settings: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "The studio's insurance settings: billing name and address, business billing numbers, procedure codes. Restricted identifiers. (migration 0670). NOT included in this CSV export yet: insurance details need a field and privacy review first.",
  },
  insurance_practitioners: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Provider numbers and licences used on claims, per practitioner. Restricted identifiers. (migration 0670). NOT included in this CSV export yet: insurance details need a field and privacy review first.",
  },
  insurance_payers: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The insurers a studio works with and how to reach them. (migration 0670). NOT included in this CSV export yet: insurance details need a field and privacy review first.",
  },
  insurance_cases: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "A client's insurance: member and policy numbers, coverage dates, recorded diagnosis and billing notes. (migration 0670). NOT included in this CSV export yet: insurance details need a field and privacy review first.",
  },
  insurance_authorizations: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Approvals from insurers: number, dates and how much was approved. (migration 0670). NOT included in this CSV export yet: insurance details need a field and privacy review first.",
  },
  insurance_checks: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Eligibility checks: when, who, what the insurer said. (migration 0670). NOT included in this CSV export yet: insurance details need a field and privacy review first.",
  },
  insurance_documents: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Which private insurance files exist. The files are in the insurance-documents bucket. (migration 0670). NOT included in this CSV export yet: insurance details need a field and privacy review first.",
  },
  insurance_visits: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Which insurance and approval each visit used. (migration 0670). NOT included in this CSV export yet: insurance details need a field and privacy review first.",
  },
  insurance_history: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Every earlier version of the insurance records, and who opened a file. Append-only. (migration 0670). NOT included in this CSV export yet: insurance details need a field and privacy review first.",
  },
};


export type RegistryEntry<T extends ResourceDisposition = ResourceDisposition> = {
  readonly resource: string;
  readonly disposition: T;
};

function entries(): RegistryEntry[] {
  return Object.entries(EXPORT_RESOURCE_REGISTRY).map(([resource, disposition]) => ({
    resource,
    disposition,
  }));
}

export function exportedResources(): ReadonlyArray<RegistryEntry<ExportedDisposition>> {
  return entries().filter(
    (e): e is RegistryEntry<ExportedDisposition> => e.disposition.kind === "exported",
  );
}

export function pendingResources(): ReadonlyArray<RegistryEntry<PendingDisposition>> {
  return entries().filter(
    (e): e is RegistryEntry<PendingDisposition> => e.disposition.kind === "pending",
  );
}

export function excludedResources(): ReadonlyArray<RegistryEntry<ExcludedDisposition>> {
  return entries().filter(
    (e): e is RegistryEntry<ExcludedDisposition> => e.disposition.kind === "excluded",
  );
}

export function exportSpec(resource: string): ExportedDisposition {
  const disposition = EXPORT_RESOURCE_REGISTRY[resource];
  if (!disposition || disposition.kind !== "exported") {
    throw new Error(
      `export registry: "${resource}" has no exported disposition, so it has no file or header row.`,
    );
  }
  return disposition;
}

export function expectedCsvFiles(): ReadonlySet<string> {
  return new Set(exportedResources().map((e) => e.disposition.file));
}

export function studioScopedCountResources(): ReadonlyArray<string> {
  return exportedResources()
    .filter((e) => e.disposition.sourceCountCheck.kind === "studio_scoped")
    .map((e) => e.resource);
}

export function pendingColumns(): ReadonlyArray<{ resource: string; column: string; note?: string }> {
  return exportedResources().flatMap((e) =>
    e.disposition.excludedColumns
      .filter((c) => c.reason === "pending_review")
      .map((c) => ({ resource: e.resource, column: c.column, note: c.note })),
  );
}


export type CoverageAudit = {
  readonly ok: boolean;
  readonly unregistered: readonly string[];
  readonly stale: readonly string[];
};

export function auditResourceCoverage(
  liveResources: readonly string[],
): CoverageAudit {
  const live = new Set(liveResources);
  const registered = new Set(Object.keys(EXPORT_RESOURCE_REGISTRY));
  const unregistered = [...live].filter((r) => !registered.has(r)).sort();
  const stale = [...registered].filter((r) => !live.has(r)).sort();
  return { ok: unregistered.length === 0 && stale.length === 0, unregistered, stale };
}


export type ColumnAudit = {
  readonly ok: boolean;
  readonly problems: ReadonlyArray<{
    readonly resource: string;
    readonly kind:
      | "unaccounted_column"
      | "phantom_column"
      | "listed_twice"
      | "missing_reason_note";
    readonly detail: string;
  }>;
};

const REASONS_REQUIRING_NOTE: ReadonlySet<ColumnExclusionReason> = new Set([
  "security_material",
  "internal_state",
  "retired_capability",
  "pii_duplication",
  "pending_review",
]);

export function auditColumnCoverage(
  liveColumnsByResource: Readonly<Record<string, readonly string[]>>,
): ColumnAudit {
  const problems: Array<{
    resource: string;
    kind: "unaccounted_column" | "phantom_column" | "listed_twice" | "missing_reason_note";
    detail: string;
  }> = [];

  for (const { resource, disposition } of exportedResources()) {
    const live = liveColumnsByResource[resource];
    if (!live) {
      problems.push({
        resource,
        kind: "phantom_column",
        detail: `no live column list was supplied for exported resource "${resource}"`,
      });
      continue;
    }
    const liveSet = new Set(live);
    const included = disposition.includedColumns;
    const excluded = disposition.excludedColumns.map((c) => c.column);
    const includedSet = new Set(included);
    const excludedSet = new Set(excluded);

    for (const column of [...includedSet].filter((c) => excludedSet.has(c)).sort()) {
      problems.push({
        resource,
        kind: "listed_twice",
        detail: `"${column}" is in BOTH includedColumns and excludedColumns`,
      });
    }
    for (const column of live.filter((c) => !includedSet.has(c) && !excludedSet.has(c))) {
      problems.push({
        resource,
        kind: "unaccounted_column",
        detail: `"${column}" exists in the database and is in neither includedColumns nor excludedColumns`,
      });
    }
    for (const column of [...includedSet, ...excludedSet].filter((c) => !liveSet.has(c)).sort()) {
      problems.push({
        resource,
        kind: "phantom_column",
        detail: `"${column}" is accounted for in the registry but does not exist in the database`,
      });
    }
    for (const excludedColumn of disposition.excludedColumns) {
      if (
        REASONS_REQUIRING_NOTE.has(excludedColumn.reason) &&
        (excludedColumn.note ?? "").trim().length === 0
      ) {
        problems.push({
          resource,
          kind: "missing_reason_note",
          detail: `"${excludedColumn.column}" is excluded as "${excludedColumn.reason}" with no note explaining what the studio does not get`,
        });
      }
    }
  }
  return { ok: problems.length === 0, problems };
}


export type EmissionContractAudit = {
  readonly ok: boolean;
  readonly problems: ReadonlyArray<{
    readonly resource: string;
    readonly kind:
      | "included_not_emitted"
      | "excluded_but_emitted"
      | "unexplained_header"
      | "emitted_as_unknown_column"
      | "emitted_as_missing_header"
      | "derived_header_shadows_column";
    readonly detail: string;
  }>;
};

export function auditEmissionContract(
  resources: ReadonlyArray<RegistryEntry<ExportedDisposition>> = exportedResources(),
): EmissionContractAudit {
  const problems: Array<{
    resource: string;
    kind: EmissionContractAudit["problems"][number]["kind"];
    detail: string;
  }> = [];

  for (const { resource, disposition } of resources) {
    const headers = new Set(disposition.csvHeaders);
    const included = new Set(disposition.includedColumns);
    const excluded = new Set(disposition.excludedColumns.map((c) => c.column));
    const emittedAs = disposition.emittedAs ?? {};
    const derived = disposition.derivedHeaders ?? {};

    for (const [column, mapping] of Object.entries(emittedAs)) {
      if (!included.has(column)) {
        problems.push({
          resource,
          kind: "emitted_as_unknown_column",
          detail: `emittedAs names "${column}", which is not an included column`,
        });
      }
      if (mapping.headers.length === 0) {
        problems.push({
          resource,
          kind: "emitted_as_missing_header",
          detail: `emittedAs for "${column}" names no header at all`,
        });
      }
      for (const header of mapping.headers) {
        if (!headers.has(header)) {
          problems.push({
            resource,
            kind: "emitted_as_missing_header",
            detail: `emittedAs maps "${column}" to "${header}", which is not in csvHeaders`,
          });
        }
      }
    }

    for (const column of disposition.includedColumns) {
      if (headers.has(column)) continue;
      const mapping = emittedAs[column];
      if (mapping && mapping.headers.length > 0 && mapping.headers.every((h) => headers.has(h))) {
        continue;
      }
      problems.push({
        resource,
        kind: "included_not_emitted",
        detail: `"${column}" is declared included but reaches no header: it is not in csvHeaders and has no emittedAs mapping`,
      });
    }

    for (const column of disposition.excludedColumns) {
      if (headers.has(column.column)) {
        problems.push({
          resource,
          kind: "excluded_but_emitted",
          detail: `"${column.column}" is declared excluded (${column.reason}) but appears in csvHeaders`,
        });
      }
    }

    const emittedTargets = new Set(
      Object.values(emittedAs).flatMap((m) => [...m.headers]),
    );
    for (const header of disposition.csvHeaders) {
      if (included.has(header) || emittedTargets.has(header) || header in derived) {
        continue;
      }
      problems.push({
        resource,
        kind: "unexplained_header",
        detail: `header "${header}" is neither an included column, an emittedAs target, nor a declared derivation`,
      });
    }

    for (const header of Object.keys(derived)) {
      if (included.has(header) || excluded.has(header)) {
        problems.push({
          resource,
          kind: "derived_header_shadows_column",
          detail: `"${header}" is declared derived but is also a real column of this table`,
        });
      }
    }
  }
  return { ok: problems.length === 0, problems };
}

export type SelectedColumnAudit = {
  readonly ok: boolean;
  readonly notSelected: readonly string[];
  readonly notObserved: readonly string[];
};

export function selectedColumnError(audit: SelectedColumnAudit): string {
  const parts: string[] = [];
  if (audit.notSelected.length > 0) {
    parts.push(
      `${audit.notSelected.join(", ")} ${audit.notSelected.length === 1 ? "is" : "are"} declared in the export registry but the query that builds the file does not select ${audit.notSelected.length === 1 ? "it" : "them"}`,
    );
  }
  if (audit.notObserved.length > 0) {
    parts.push(`no select is declared for ${audit.notObserved.join(", ")}`);
  }
  return `Export aborted: ${parts.join("; ")}. No partial export was produced.`;
}

export function rpcSourceOf(resource: string): RpcSourceDeclaration | null {
  return exportedResources().find((e) => e.resource === resource)?.disposition.rpcSource ?? null;
}

export type RpcSourceAudit = {
  readonly ok: boolean;
  readonly problems: readonly string[];
};

export function auditRpcSources(
  liveReturnsByFn: Readonly<Record<string, readonly string[]>>,
  resources: ReadonlyArray<RegistryEntry<ExportedDisposition>> = exportedResources(),
): RpcSourceAudit {
  const problems: string[] = [];
  for (const { resource, disposition } of resources) {
    const rpc = disposition.rpcSource;
    if (!rpc) continue;
    const returns = new Set(rpc.returns);
    const headers = new Set(disposition.csvHeaders);
    const derived = new Set(Object.keys(disposition.derivedHeaders ?? {}));
    const emittedTargets = new Set(Object.values(disposition.emittedAs ?? {}).flatMap((e) => e.headers));
    if (!returns.has(rpc.keyColumn)) problems.push(`${resource}: key column ${rpc.keyColumn} is not a returned column`);
    for (const h of disposition.csvHeaders) {
      if (!returns.has(h) && !derived.has(h) && !emittedTargets.has(h)) problems.push(`${resource}: header ${h} is not returned by ${rpc.fn}`);
    }
    for (const c of rpc.returns) {
      const reaches = headers.has(c) || (disposition.emittedAs?.[c]?.headers ?? []).every((x) => headers.has(x)) && !!disposition.emittedAs?.[c];
      if (!reaches && !(rpc.notEmitted && c in rpc.notEmitted)) problems.push(`${resource}: ${rpc.fn} returns ${c} but it neither reaches the CSV nor is declared notEmitted`);
    }
    const live = liveReturnsByFn[rpc.fn];
    if (!live) {
      problems.push(`${resource}: no live return columns supplied for ${rpc.fn}`);
      continue;
    }
    const liveSet = new Set(live);
    for (const c of rpc.returns) if (!liveSet.has(c)) problems.push(`${resource}: declared column ${c} is not returned by live ${rpc.fn}`);
    for (const c of live) if (!returns.has(c)) problems.push(`${resource}: live ${rpc.fn} returns undeclared column ${c}`);
  }
  return { ok: problems.length === 0, problems: problems.sort() };
}

export function auditSelectedColumns(
  selectedByResource: Readonly<Record<string, readonly string[]>>,
  resources: ReadonlyArray<RegistryEntry<ExportedDisposition>> = exportedResources(),
): SelectedColumnAudit {
  const notSelected: string[] = [];
  const notObserved: string[] = [];
  for (const { resource, disposition } of resources) {
    const selected = selectedByResource[resource];
    if (!selected) {
      notObserved.push(resource);
      continue;
    }
    const have = new Set(selected);
    for (const column of disposition.includedColumns) {
      const names = disposition.rpcSource ? (disposition.emittedAs?.[column]?.headers ?? [column]) : [column];
      if (!names.every((n) => have.has(n))) notSelected.push(`${resource}.${column}`);
    }
  }
  return {
    ok: notSelected.length === 0 && notObserved.length === 0,
    notSelected: notSelected.sort(),
    notObserved: notObserved.sort(),
  };
}

export type FilenameAudit = {
  readonly ok: boolean;
  readonly duplicates: ReadonlyArray<{ file: string; resources: readonly string[] }>;
};

export function auditExportedFilenames(
  resources: ReadonlyArray<RegistryEntry<ExportedDisposition>> = exportedResources(),
): FilenameAudit {
  const byFile = new Map<string, string[]>();
  for (const { resource, disposition } of resources) {
    const bucket = byFile.get(disposition.file) ?? [];
    bucket.push(resource);
    byFile.set(disposition.file, bucket);
  }
  const duplicates = [...byFile.entries()]
    .filter(([, resourceNames]) => resourceNames.length > 1)
    .map(([file, resourceNames]) => ({ file, resources: [...resourceNames].sort() }))
    .sort((a, b) => a.file.localeCompare(b.file));
  return { ok: duplicates.length === 0, duplicates };
}

export function duplicateFilenameError(audit: FilenameAudit): string {
  const detail = audit.duplicates
    .map((d) => `${d.file} is declared by ${d.resources.join(" and ")}`)
    .join("; ");
  return (
    `Export aborted: the export registry declares the same filename twice (${detail}). ` +
    "One resource's rows would overwrite the other's. No export was produced."
  );
}


export type EmissionParity = {
  readonly ok: boolean;
  readonly missing: readonly string[];
  readonly unregistered: readonly string[];
};

export function auditEmissionParity(
  emittedCsvFiles: readonly string[],
  toleratedOmissions: readonly string[] = [],
): EmissionParity {
  const emitted = new Set(emittedCsvFiles);
  const tolerated = new Set(toleratedOmissions);
  const expected = expectedCsvFiles();
  const missing = [...expected]
    .filter((f) => !emitted.has(f) && !tolerated.has(f))
    .sort();
  const unregistered = [...emitted].filter((f) => !expected.has(f)).sort();
  return { ok: missing.length === 0 && unregistered.length === 0, missing, unregistered };
}

export function emissionParityError(parity: EmissionParity): string {
  const parts: string[] = [];
  if (parity.missing.length > 0) {
    parts.push(
      `the export registry declares ${parity.missing.join(", ")} but the archive does not contain ${parity.missing.length === 1 ? "it" : "them"}`,
    );
  }
  if (parity.unregistered.length > 0) {
    parts.push(
      `the archive contains ${parity.unregistered.join(", ")}, which no registry entry declares`,
    );
  }
  return `Export aborted: ${parts.join("; ")}. No partial export was produced.`;
}


export type CountCoverageAudit = {
  readonly ok: boolean;
  readonly uncovered: readonly string[];
  readonly undeclared: readonly string[];
};

export function auditSourceCountCoverage(
  checkedResources: readonly string[],
): CountCoverageAudit {
  const checked = new Set(checkedResources);
  const declared = new Set(studioScopedCountResources());
  const uncovered = [...declared].filter((r) => !checked.has(r)).sort();
  const undeclared = [...checked].filter((r) => !declared.has(r)).sort();
  return { ok: uncovered.length === 0 && undeclared.length === 0, uncovered, undeclared };
}
