export const SESSION_COLUMNS_WITHOUT_PRICE = [
  "id",
  "studio_id",
  "client_id",
  "practitioner_id",
  "performed_by_practitioner_id",
  "modality",
  "started_at",
  "started_at_original",
  "ended_at",
  "session_notes",
  "created_at",
  "record_status",
  "record_origin",
  "legacy_classification",
  "finalized_at",
  "finalized_by",
  "record_version",
  "current_snapshot_id",
  "deleted_at",
  "deleted_by",
  "delete_reason",
  "treatment_plan_id",
  "appointment_id",
  "next_session_note",
  "aftercare_and_risks_explained_at",
  "aftercare_and_risks_explained_by",
  "chart_completed_at",
  "chart_completed_by",
  "chart_completion_tracked",
].join(", ");

export const SERVICE_COLUMNS_WITHOUT_PRICE = [
  "id",
  "studio_id",
  "name",
  "description",
  "default_duration_minutes",
  "active",
  "modality",
  "sort_order",
  "staff_booking",
  "pre_care_instructions",
  "calendar_color",
  "created_at",
  "updated_at",
].join(", ");

export type ProfileReadOptions = {
  includePrices?: boolean;
};

export function serviceSelect(options: ProfileReadOptions): string {
  return options.includePrices === false ? SERVICE_COLUMNS_WITHOUT_PRICE : "*";
}
