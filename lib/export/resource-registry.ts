import {
  CLINICAL_NOTES_CSV_FILENAME,
  CLINICAL_NOTES_CSV_HEADERS,
} from "@/lib/export/clinical-notes";

// ===========================================================================
// THE EXPORT RESOURCE REGISTRY - TRUTH-01A
// ===========================================================================
//
// THE DEFECT THIS FILE EXISTS TO CLOSE. The studio data export was an IMPLICIT
// allowlist: whatever somebody remembered to add. Nothing anywhere was required
// to have an opinion about a table, so every migration that created one widened
// the gap in silence, and the product went on describing the result as a full
// export. The gap was not that anyone decided wrongly. It was that nothing
// forced a decision at all.
//
// So this registry is not another inventory. It is the ONE place a resource's
// export disposition is decided, and the guards beside it make a missing
// decision a BUILD FAILURE rather than a discovery someone makes years later
// while leaving.
//
// THREE DISPOSITIONS, AND EVERY RESOURCE HAS EXACTLY ONE:
//
//   exported   it is in the ZIP. The entry states the file, the emitted
//              headers, which of the table's columns reach that file, which do
//              NOT and why, which ROWS are in scope, and whether the row count
//              is verified against the database.
//
//   excluded   a decision, on the record, with the reason. Secrets, platform
//              records, machine-derived projections, tables no code writes, and
//              the two note tables the product deliberately withholds.
//
//   pending    studio-owned, NOT exported, and nobody is pretending otherwise.
//              Carries the ticket, a tier, and the exact reason. A pending
//              entry is the honest state of a gap; it is not permission to keep
//              the gap quiet, and the Data settings page renders it.
//
// WHAT THIS FILE GUARANTEES, AND WHAT IT DELIBERATELY DOES NOT. It does not
// freeze the payload. A slice is free to promote a resource or widen a file -
// that is how the export grows - and this registry is where that decision gets
// recorded. What is forbidden is an UNDECLARED change: a value that reaches a
// CSV with no entry here, or an entry here that no executed query satisfies.
// Four views of the payload must agree - the disposition declared below, the
// SELECT the request actually sent, the header row and cells written to the
// file, and the manifest that counts them - and the guards beside this file
// make a disagreement a TEST FAILURE rather than something a departing studio
// discovers years later. A payload-changing PR is legitimate; an unaccountable
// one is not.
//
// NO PAYLOAD SIZE IS STATED IN THIS HEADER, deliberately. Any count written
// into prose goes stale on the next promotion, and this header carried exactly
// that defect: it went on asserting an unchanged payload long after
// TRUTH-01B-1 had added files and columns to it. The entries below are the
// count.
//
// HISTORICAL, and true only of the slice that wrote it: TRUTH-01A introduced
// this mechanism and deliberately changed no payload, so the accountability
// could be reviewed on its own. TRUTH-01B-1 is the first slice to USE that
// mechanism to expand the payload. Read this paragraph as provenance, never as
// a claim about what the export carries today.
//
// SCHEMA AUTHORITY IS THE DATABASE, NOT THIS FILE. The guards below take the
// live resource and column lists as arguments; tests/db/export-resource-
// registry.db.test.ts supplies them by introspecting information_schema on the
// fully migrated LOCAL Supabase stack. Nothing here parses migration SQL: a
// migration can rename, drop, guard with IF EXISTS or act procedurally, and a
// text scan would confidently miss all four.

// ---------------------------------------------------------------------------
// THE CUSTOMER-RESOURCE UNIVERSE - the rule, written down so it is reviewable
// ---------------------------------------------------------------------------
//
// A resource needs a disposition when it is a BASE TABLE in schema `public`, or
// a bucket in Supabase Storage. Everything else is outside the universe:
//
//   * Other schemas (auth, storage, realtime, supabase_migrations,
//     supabase_functions, extensions, graphql, graphql_public, net, vault, and
//     the pg_* catalogs) are PROVISIONED BY THE PLATFORM, not by this
//     repository's migrations. Hone does not own their shape, cannot promise
//     their stability, and a studio does not own their contents. The one
//     exception is storage BUCKETS, which hold studio files and are therefore
//     enumerated as resources in their own right.
//   * Views and materialized views are excluded because they are projections of
//     base tables that already carry a disposition; exporting both would be
//     exporting the same fact twice.
//
// Bucket resources are namespaced `storage:<bucket id>` so a bucket can never
// silently collide with a table of the same name.
export const CUSTOMER_RESOURCE_SCHEMA = "public" as const;
export const STORAGE_RESOURCE_PREFIX = "storage:" as const;

/**
 * Schemas that are outside the customer-resource universe, and why.
 *
 * Held as data rather than prose so the DB guard can assert it queried exactly
 * `public` and a reviewer can see the whole rule at once.
 */
export const NON_CUSTOMER_SCHEMAS: Readonly<Record<string, string>> = {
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

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Whether a file's row count is checked against the database, and when it is
 * not, why not.
 *
 * `none` is a first-class member on purpose. Not every exported file has a
 * source-side count query, and the manifest used to list the ones that do not
 * beside the ones that do with nothing distinguishing the two. An unverified
 * count presented as a verified one is the same class of untruth as a partial
 * export presented as a complete one - so a file with no independent
 * source-count proof must be IDENTIFIED as unverified rather than sitting
 * silently beside verified counts.
 *
 * NO CARDINALITY IS STATED HERE, deliberately. The split moves whenever a
 * resource is promoted, and the previous revision of this comment was still
 * asserting TRUTH-01A's file counts after TRUTH-01B-1 had made them wrong.
 * Derive the live split from the registry; do not copy it into prose.
 */
export type SourceCountCheck =
  | { readonly kind: "studio_scoped" }
  | { readonly kind: "via_parent"; readonly parent: string; readonly reason: string }
  | { readonly kind: "none"; readonly reason: string };

/**
 * Why a column of an EXPORTED table does not reach its file.
 *
 * `pending_review` is the load-bearing member: it is how a genuine omission
 * stays visible instead of hiding inside a generic "excluded". Everything else
 * is a decision; `pending_review` is an admission.
 */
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
  /** Required by the guard for every reason whose meaning is not self-evident. */
  readonly note?: string;
};

/**
 * An included column that reaches the CSV under a DIFFERENT header name, or
 * under several.
 *
 * Without this, "included" and "emitted" could only be compared for columns
 * that happen to keep their own name, and the files that rename or flatten
 * would have had to be exempted wholesale - which is how an exemption becomes a
 * hole. Declaring the mapping makes the rename checkable instead.
 */
export type EmittedAs = {
  readonly headers: readonly string[];
  readonly note: string;
};

export type ExportedDisposition = {
  readonly kind: "exported";
  readonly file: string;
  /**
   * The EXACT header row emitted for this file. The exporter imports this; it
   * does not keep its own copy. Headers are not the same set as
   * `includedColumns`: several files carry joined labels (`client_name`) or
   * fields lifted from a related table (`block_*`, `probe_*` from
   * session_blocks), and several table columns are read and then dropped.
   */
  readonly csvHeaders: readonly string[];
  /** Columns OF THIS TABLE whose values actually reach the file. */
  readonly includedColumns: readonly string[];
  /** Every other column of this table, each with the reason it is absent. */
  readonly excludedColumns: readonly ExcludedColumn[];
  /**
   * Included columns whose value lands under a different header, keyed by
   * column name. Every included column NOT listed here must appear in
   * `csvHeaders` under its own name.
   */
  readonly emittedAs?: Readonly<Record<string, EmittedAs>>;
  /**
   * Headers that are NOT columns of this table: joined labels and fields lifted
   * from a related table. Keyed by header, valued with where it comes from.
   *
   * Declared so the emission contract can be checked in BOTH directions. A
   * header that is neither a column of this table, nor an `emittedAs` target,
   * nor declared here, is an unexplained column in a financial-grade artifact.
   */
  readonly derivedHeaders?: Readonly<Record<string, string>>;
  /** Which ROWS are in scope. Column accounting says nothing about this. */
  readonly rowScope: string;
  readonly sourceCountCheck: SourceCountCheck;
  /** One sentence, reused verbatim by the ZIP README and the settings page. */
  readonly description: string;
  /**
   * Set when the table cannot be SELECTed by any browser role (RLS on, no policy) and the owner-gated function is the only door.
   * The exporter calls `fn` after the owner check with the session actor, never a service client and never the raw table.
   */
  readonly rpcSource?: RpcSourceDeclaration;
};

export type RpcSourceDeclaration = {
  readonly fn: string;
  /** Ascending keyset column the function pages by (`p_after_id`). */
  readonly keyColumn: string;
  /** The columns the function returns, exactly, in the database's declared order. */
  readonly returns: readonly string[];
  /** Returned columns that deliberately do not reach the CSV, each with why. */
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
  /** 1 = studio-owned content. 2 = operational data needing a field review first. */
  readonly tier: 1 | 2;
  /**
   * Set when the resource must not be dumped raw even once it is exported:
   * provider identifiers, free-form audit payloads, security telemetry.
   * Customer recoverability is not the same thing as internal telemetry, and
   * TRUTH-01A records that distinction rather than pre-empting it.
   */
  readonly fieldReviewRequired?: boolean;
  readonly reason: string;
};

export type ResourceDisposition =
  | ExportedDisposition
  | ExcludedDisposition
  | PendingDisposition;

// ---------------------------------------------------------------------------
// THE REGISTRY
// ---------------------------------------------------------------------------

export const EXPORT_RESOURCE_REGISTRY: Readonly<Record<string, ResourceDisposition>> = {
  // -------------------------------------------------------------------------
  // EXPORTED - emitted in the archive today. These entries DEFINE the payload:
  // changing one may legitimately change what ships, provided the executed
  // SELECT, the emitted headers and cells, and the manifest all change with it.
  // -------------------------------------------------------------------------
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
      { column: "portrait_image_id", reason: "pending_review", note: "0231 identification-portrait pointer to one of the client's own treatment_images rows; it travels with the treatment-photo export decision, not as a bare id." },
      { column: "preferred_name", reason: "pending_review", note: "0258: the name the client goes by. Studio-owned client data that belongs in this file; adding a CSV column changes the export contract (0242 file map), so it is decided with the legal identity work, not as a side effect of the migration." },
      { column: "name_revision", reason: "internal_state", note: "0281: a counter that rises when the client's name changes, used only to detect a stale save; it is not a customer fact." },
      { column: "preferred_name_revision", reason: "internal_state", note: "0281: the same stale-save counter for the preferred name; not a customer fact." },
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
      block_areas: "session_block_areas for the block, joined into one label by blockAreasLabel",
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
    ],
    excludedColumns: [
      { column: "studio_id", reason: "tenant_key" },
    ],
    sourceCountCheck: { kind: "none", reason: "No source-side count query is issued for this file today, so its row count is recorded but NOT verified against the database. Adding the check is later work; declaring the gap here is what stops the manifest reading as though every file were verified." },
    rowScope: "Every sterile-supply row this studio holds, discarded stock included.",
    description:
      "Sterile-supply inspection log: item, manufacturer, amount, lot number, purchase/expiry/discarded dates, notes. Expiry status is derivable from the expiry_date column (a date on or before today is expired); the in-app Records list and the print view flag expired / expires-today / expires-soon items. A date_discarded value means the practitioner recorded that this stock was physically thrown away on that date: it is then no longer current inventory (it raises no expiry reminder and is not offered as a probe lot), but the record and every treatment that used it are kept in full. An empty date_discarded means no discard was recorded.",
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

  // -------------------------------------------------------------------------
  // EXCLUDED - a decision on the record, with the reason it was made.
  // -------------------------------------------------------------------------

  // derived
  // 0298. Per-owner view state of the Dashboard "Needs attention" list: which reminder an owner chose to hide, and when. It holds record
  // identifiers (client, appointment, session ids) and, for unpaid reminders, the dismissed outstanding amount; no names, free text or clinical
  // content. Every reminder it hides is recomputed from records that ARE exported, and it is rebuilt by simply not dismissing.
  // Excluded as a DECISION (Privacy: APPROVE_WITH_CONDITIONS, 5 Nov), not an omission: nothing in it is studio content a departing studio needs back,
  // and exporting it would hand one owner's view history to whoever receives the file.
  // MUST BE HANDLED by any client-erasure, offboarding or account-removal design (Privacy ET-2, ET-3), and listed before activation is proposed:
  //   - client and appointment ids sit inside item_key, and the table is append-only (a trigger refuses every UPDATE, and a DELETE unless the
  //     whole studio is already gone), so a client erasure or anonymisation cannot clear them without a governed override;
  //   - user_id has no foreign key to the account record, so a removed or deleted account leaves its rows behind (only that user could read
  //     them, and the studio cascade removes them with the studio).
  dashboard_attention_events: {
    kind: "excluded",
    category: "derived",
    reason:
      "An owner's own tidy-up of the Dashboard Needs attention list (dismiss and restore events). View state, not studio content: it holds record identifiers (client, appointment, session ids) and, for unpaid reminders, the dismissed outstanding amount; no names, free text or clinical content. Every reminder it hides is recomputed from records that ARE exported.",
  },

  // HON-130: transient autosaved note drafts. Author-private, never part of the clinical record, swept after retention.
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

  // security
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

  // platform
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
  platform_rollout_studios: {
    kind: "excluded",
    category: "platform",
    reason:
      "Hone operator pilot list (which studios a platform feature is piloted for). Hone's own release configuration, keyed by studio id only; it holds no studio-authored content.",
  },
  admin_action_events: {
    kind: "excluded",
    category: "platform",
    reason:
      "Hone operator (platform administrator) action log. Hone's own accountability record.",
  },

  // derived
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

  // dead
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

  // deliberate_privacy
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

  // -------------------------------------------------------------------------
  // PENDING - studio-owned and NOT exported today. Named, ticketed, and counted.
  // -------------------------------------------------------------------------

  // tier 1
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
      "Folded into electrolysis_entries.csv as a semicolon-joined block_areas label, which is lossy and cannot be parsed back into rows.",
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
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "Client-completed intake responses. Studio-owned clinical intake content with no representation in any exported file.",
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
  treatment_reading_change_events: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    fieldReviewRequired: true,
    reason:
      "Migration 0244 routine clinical reading correction diffs and actor snapshots. PENDING field review, NOT EXPORTED: old/new values are clinical data; this registry entry grants no new export authority or retention policy. Retired signed-record ledgers and native setup captures remain separate.",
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
  payment_refund_reviews: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "A refund Stripe reports on a card payment that Hone did not make (migration 0393): Stripe refund and event identifiers, amount, a closed reason and closed outcome code. No free text. NOT included in this CSV export yet: field review first, with payment_refunds and the same provider-identifier review.",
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

  // tier 2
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
      "Platform-owned, append-only list (0427) of Hone's own sending identities: its shared number and Messaging Service, who listed them and when. No studio_id and no client data. It keeps Hone's own number from ever becoming a studio sender and makes a STOP sent to it block every studio.",
  },
  sms_keyword_backfill_runs: {
    kind: "excluded",
    category: "platform",
    reason:
      "Platform-owned, append-only record (0423) of each run of the one-time keyed-hash backfill of sms_keyword_events: who ran it, when, the key id and a count. No studio_id, no phone number, no hash. It records the backfill; it is not an input to the send verdict.",
  },
  email_outbound_messages: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The outbound email delivery ledger, live since migration 0212 (DELIVERY-EVENTS-01), the email counterpart of sms_outbound_messages. One row per appointment email attempt, with its purpose, status, skip reason, normalised provider reason codes and timestamps. It holds no recipient address, subject or body. It is studio-scoped operational history, so PENDING rather than EXCLUDED. It is field-review-required for the same reason as sms_outbound_messages: provider_email_id is Hone's provider identifier for one message and means nothing to a customer, while the status history is something a studio would recognise (whether a reminder reached a client's mail server). No export surface ships in DELIVERY-EVENTS-01.",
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
    // Bound to the 0325 table: followup_id (primary key), studio_id, why_not_work, better_times, submitted_at, erased_at, erased_by_practitioner_id.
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
  studio_waitlist_admission_policy: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 1,
    reason:
      "How an owner wants their waitlist ranked and how many people they invite at a time, live since migration 0193 (WAIT-ADMIT-01). STANDING BUSINESS CONFIGURATION THE OWNER AUTHORED, which is the tier 1 class studio_availability_default (\"practice configuration it authored\") and studio_recurring_break_rules (\"the rule, not the derived occurrence, is the studio's fact\") already occupy. It is deliberately NOT grouped with studio_waitlist_admission_rounds despite the adjacent name: that table holds THIS ROUND's transient allowance — per-round workflow state — whereas this one holds the durable policy a studio sets once and keeps. Not provider telemetry, not credential material, not audit telemetry, so no field review is required; ranking_policy is the owner's own configuration document rather than a machine-derived payload, and updated_by_practitioner_id is ordinary attribution. Absence of a row means FIFO, so a studio that has configured nothing has nothing here to export. No export surface ships in WAIT-ADMIT-01.",
  },
  // -------------------------------------------------------------------------
  // STORAGE
  // -------------------------------------------------------------------------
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

  // 0375 client identification photo. Held, OFF by default; no export surface ships with it.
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
  client_id_photo_pending_object_deletions: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    reason:
      "Transient queue of storage objects awaiting deletion through the Storage API. Holds only paths already removed from the record; never studio content.",
  },

  // Existing finite-prefix owner decisions; pending entries grant no export authority.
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
  studio_sms_sender_owner_consents: {
    kind: "pending",
    ticket: "TRUTH-01B",
    tier: 2,
    fieldReviewRequired: true,
    reason:
      "The studio owner's consent to setting up the studio's sending number, live since migration 0429: which owner confirmed, when, the exact wording and version of each statement, the two choices, select/connect, and the texting name and HELP contact confirmed with it. Studio-owned evidence, so PENDING rather than EXCLUDED; field-review-required because owner_user_id is the Supabase auth user identifier. It holds no client data and never the owner's test number; the HELP contact may be the studio's own phone number. Revoked from every client role and the service role; written only by record_studio_sms_sender_owner_consent. No export surface ships yet.",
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
};

// ---------------------------------------------------------------------------
// Derived views of the registry. Everything downstream reads these, so nothing
// downstream keeps a second list.
// ---------------------------------------------------------------------------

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

/**
 * The exported disposition for a resource, or a throw.
 *
 * The exporter calls this instead of holding filenames and header arrays of its
 * own, so a file's NAME and its HEADER ROW exist in exactly one place. Renaming
 * a column in the registry renames it in the CSV; there is no second copy to
 * forget.
 */
export function exportSpec(resource: string): ExportedDisposition {
  const disposition = EXPORT_RESOURCE_REGISTRY[resource];
  if (!disposition || disposition.kind !== "exported") {
    throw new Error(
      `export registry: "${resource}" has no exported disposition, so it has no file or header row.`,
    );
  }
  return disposition;
}

/** The exact set of CSV files the ZIP must contain. Guard 3 compares against this. */
export function expectedCsvFiles(): ReadonlySet<string> {
  return new Set(exportedResources().map((e) => e.disposition.file));
}

/** The resources whose row count IS compared against a studio-scoped database count. */
export function studioScopedCountResources(): ReadonlyArray<string> {
  return exportedResources()
    .filter((e) => e.disposition.sourceCountCheck.kind === "studio_scoped")
    .map((e) => e.resource);
}

/** Columns of exported tables that are absent only because nobody has decided yet. */
export function pendingColumns(): ReadonlyArray<{ resource: string; column: string; note?: string }> {
  return exportedResources().flatMap((e) =>
    e.disposition.excludedColumns
      .filter((c) => c.reason === "pending_review")
      .map((c) => ({ resource: e.resource, column: c.column, note: c.note })),
  );
}

// ---------------------------------------------------------------------------
// GUARD 1 - resource exhaustiveness
// ---------------------------------------------------------------------------

export type CoverageAudit = {
  readonly ok: boolean;
  /** Live resources with no registry disposition. A new table lands here. */
  readonly unregistered: readonly string[];
  /** Registry entries naming something the live schema does not have. */
  readonly stale: readonly string[];
};

/**
 * Compare the live customer-resource universe against the registry, both ways.
 *
 * `unregistered` is the one that fails CI when somebody adds a table: it cannot
 * be satisfied by editing this file's prose, only by deciding the disposition.
 * `stale` catches the opposite drift - a renamed or dropped table leaving a
 * registry entry that describes nothing.
 */
export function auditResourceCoverage(
  liveResources: readonly string[],
): CoverageAudit {
  const live = new Set(liveResources);
  const registered = new Set(Object.keys(EXPORT_RESOURCE_REGISTRY));
  const unregistered = [...live].filter((r) => !registered.has(r)).sort();
  const stale = [...registered].filter((r) => !live.has(r)).sort();
  return { ok: unregistered.length === 0 && stale.length === 0, unregistered, stale };
}

// ---------------------------------------------------------------------------
// GUARD 2 - column exhaustiveness
// ---------------------------------------------------------------------------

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

/**
 * Reasons whose meaning is NOT self-evident from the label, and therefore
 * require a note. `tenant_key` and `delivery_mechanics` are self-describing;
 * `pending_review` in particular must say what the studio is missing, or the
 * admission degrades into a shrug.
 */
const REASONS_REQUIRING_NOTE: ReadonlySet<ColumnExclusionReason> = new Set([
  "security_material",
  "internal_state",
  "retired_capability",
  "pii_duplication",
  "pending_review",
]);

/**
 * For every EXPORTED table: included UNION excluded must equal the live column
 * set, and the two must be disjoint.
 *
 * This is the guard that catches a new column. Adding `numbing_notes` to
 * session_blocks or `contraindications` to clients without deciding where it
 * goes leaves it in neither list, and `unaccounted_column` fails. Nothing here
 * names a specific column: the mechanism is set arithmetic against the
 * database, so it keeps working for columns nobody has thought of yet.
 */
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

// ---------------------------------------------------------------------------
// GUARD 2b - THE EMISSION CONTRACT
// ---------------------------------------------------------------------------
//
// WHY GUARD 2 ALONE WAS NOT ENOUGH (Codex P1 on 25c066ab).
//
// Guard 2 is set arithmetic: included UNION excluded must equal the live column
// set. Nothing in it connects `includedColumns` to what the CSV actually
// carries. So a migration adds a column, somebody adds its NAME to
// includedColumns, Guard 2 goes green, and the studio is told it receives a
// field that reaches no file. That is the exact silent omission the registry
// exists to prevent, wearing the registry's own approval.
//
// This closes the declaration end of the chain in both directions:
//
//   every INCLUDED column resolves to at least one real header - itself, or the
//   headers its `emittedAs` entry names;
//   every EXCLUDED column is absent from the headers under its own name, so
//   "excluded" cannot describe a column the file is in fact emitting;
//   every HEADER is accounted for - an included column, an emittedAs target, or
//   a declared derivation.
//
// The value end of the chain - that the column is actually SELECTED and its
// value actually lands in the cell - is proved separately and against real
// rows, by tests/db/export-column-round-trip.db.test.ts. Declaration arithmetic
// cannot prove a value moved, and this function does not pretend to.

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

    // A rename may only be declared for a column that is actually included, and
    // it must land somewhere real.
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

    // THE P1 CHECK. Included means emitted.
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

    // The reverse: a column cannot be called excluded while the file emits it.
    for (const column of disposition.excludedColumns) {
      if (headers.has(column.column)) {
        problems.push({
          resource,
          kind: "excluded_but_emitted",
          detail: `"${column.column}" is declared excluded (${column.reason}) but appears in csvHeaders`,
        });
      }
    }

    // And no header may be unexplained.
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

    // A derivation must not quietly stand in for a real column of this table:
    // that would let a genuine column be marked excluded while its name is
    // filled from somewhere else.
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

// ---------------------------------------------------------------------------
// GUARD 2c - THE MIDDLE LINK: IS THE COLUMN ACTUALLY ASKED FOR?
// ---------------------------------------------------------------------------
//
// A column can be declared included, appear in csvHeaders, and STILL never
// reach the studio - because the exporter's explicit `.select()` list does not
// ask PostgREST for it. The cell would simply be empty, and every declaration
// check above would be satisfied.
//
// The caller supplies the column list the exporter actually requested, captured
// from the real `.select()` call rather than read out of the source. A regex
// over actions.ts would happily pass for a select string that is built and
// never used.
export type SelectedColumnAudit = {
  readonly ok: boolean;
  /** `resource.column` pairs declared included that the exporter never asks for. */
  readonly notSelected: readonly string[];
  /** Exported resources for which no SELECT was observed at all. */
  readonly notObserved: readonly string[];
};

/**
 * The refusal when the query that produces a file does not ask for a column the
 * registry says that file carries. Fails the export rather than shipping a CSV
 * with a silently blank column, which is indistinguishable from "the studio
 * recorded nothing there".
 */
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

/**
 * An rpc-sourced file is only as honest as the function behind it. Three comparisons, each in both directions:
 * every CSV header must be a returned column or a declared derived header; every returned column must reach the CSV or be listed in
 * `notEmitted`; and the function's LIVE return columns (supplied by the DB suite from pg_proc) must equal the declared `returns`.
 */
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
      // An rpc-sourced read has no select to read back; what it observed is the function's returned names, so an included column counts
      // as selected when every header it is emitted under was returned.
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

// ---------------------------------------------------------------------------
// GUARD 3a - EXPORTED FILENAMES MUST BE UNIQUE
// ---------------------------------------------------------------------------
//
// Codex P2 on 25c066ab. `expectedCsvFiles()` collapses to a Set and JSZip keeps
// one entry per path, so two resources declaring the same `file` would produce:
// the second writeCsv silently overwriting the first's rows AND its manifest
// count, while emission parity still sees the expected filename and passes.
// Every downstream check would agree, and one resource's data would simply be
// gone.
//
// Checked BEFORE any Set or archive operation can collapse them.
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

// ---------------------------------------------------------------------------
// GUARD 3 - emission parity
// ---------------------------------------------------------------------------

export type EmissionParity = {
  readonly ok: boolean;
  /** Declared exported, absent from the archive. */
  readonly missing: readonly string[];
  /** In the archive, declared nowhere. */
  readonly unregistered: readonly string[];
};

/**
 * The archive's CSV entries and the registry's exported file set must be equal,
 * in both directions.
 *
 * This REPLACES the older "was every written file counted" check. That one only
 * looked one way - a file written without a count failed, but a file the
 * registry promised and the archive never contained passed happily, and so did
 * a file nothing had declared. Two half-checks and two authorities became one
 * check and one authority.
 */
export function auditEmissionParity(
  emittedCsvFiles: readonly string[],
  /**
   * Files this run legitimately did not write, and which the manifest records
   * as omitted. Exactly one such omission exists: client_budget_context.csv
   * when migration 0183 is not applied. It is a PARAMETER rather than a
   * registry flag because it is a property of the RUN, not of the resource -
   * on a migrated database that file must be present, and a permanent
   * exemption would make its absence unfalsifiable.
   */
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

/**
 * The single refusal message for an emission-parity failure. The export withholds
 * the ZIP rather than shipping one whose contents nothing describes.
 */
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

// ---------------------------------------------------------------------------
// R2 - source-count coverage parity
// ---------------------------------------------------------------------------

export type CountCoverageAudit = {
  readonly ok: boolean;
  /** Declared studio_scoped, but the exporter runs no count for it. */
  readonly uncovered: readonly string[];
  /** The exporter counts it, but no registry entry declares a studio_scoped check. */
  readonly undeclared: readonly string[];
};

/**
 * The count checks the exporter actually performs must be exactly the ones the
 * registry declares `studio_scoped`.
 *
 * Without this, coverage drifts the quiet way: somebody adds a file, the
 * manifest lists it with a row count, and nothing anywhere says the count was
 * never compared to the database.
 */
export function auditSourceCountCoverage(
  checkedResources: readonly string[],
): CountCoverageAudit {
  const checked = new Set(checkedResources);
  const declared = new Set(studioScopedCountResources());
  const uncovered = [...declared].filter((r) => !checked.has(r)).sort();
  const undeclared = [...checked].filter((r) => !declared.has(r)).sort();
  return { ok: uncovered.length === 0 && undeclared.length === 0, uncovered, undeclared };
}
