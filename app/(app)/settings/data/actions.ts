"use server";

import { recordStudioExportAudit } from "@/lib/audit/governed-writes";

import JSZip from "jszip";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { rowsToCsv } from "@/lib/csv";
import { dbErrorCode } from "@/lib/logging/error-class";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";
import {
  buildClinicalNoteExportRows,
  type ClinicalNoteExportSource,
} from "@/lib/export/clinical-notes";
import {
  buildIntakeExportRows,
  buildIntakeQuestionnaireCatalogue,
  INTAKE_QUESTIONNAIRES_MANIFEST_KEY,
  type IntakeExportSource,
} from "@/lib/export/intake-forms";
import { fetchAllRows, EXPORT_PAGE_SIZE } from "@/lib/export/paginate";
import { padDecimalText } from "@/lib/export/decimal-text";
import { exportDeclineAnswersPage } from "@/lib/waitlist/followups-owner";
import {
  emptyExportRpcRead,
  fetchExportRpcRows,
  fetchExportRows,
  mapExportRows,
  rowsForResource,
  selectedColumnsByResource,
  type ExportRead,
} from "@/lib/export/provenance";
import {
  auditEmissionParity,
  auditExportedFilenames,
  auditSelectedColumns,
  auditSourceCountCoverage,
  duplicateFilenameError,
  emissionParityError,
  excludedResources,
  selectedColumnError,
  exportedResources,
  exportSpec,
  pendingResources,
  rpcSourceOf,
} from "@/lib/export/resource-registry";
import {
  decideBudgetExportRead,
  type BudgetExportReadResult,
} from "@/lib/budget/export-read";
import { mergeReactionIntoChips } from "@/lib/observation-chips";
import { isNativeMachineBlock } from "@/lib/machines/legacy-machine";
import {
  exportBlockAreaColumns,
  type BlockArea,
  type Laterality,
} from "@/lib/sessions/block-areas";

export type ExportResult =
  | { ok: true; filename: string; base64: string }
  | { ok: false; error: string };

function slugify(s: string): string {
  const cleaned = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "studio";
}

function todayStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

function exportReadFailure(error: unknown): string {
  console.error(
    JSON.stringify({
      event: "studio_export_read_failed",
      code: dbErrorCode(error),
      timestamp: new Date().toISOString(),
    }),
  );
  const text =
    typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message
      : "";
  if (/refusing to return a partial table/.test(text)) {
    return "Failed to load data for export: a table could not be read completely, so nothing was exported. Try again.";
  }
  return "Failed to load data for export. Nothing was exported. Try again, and contact support if it keeps happening.";
}

export async function exportStudioDataAction(): Promise<ExportResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot export data." };
  }
  if (practitioner.role !== "owner") {
    return { ok: false, error: "You do not have permission to export data." };
  }

  const supabase = await createClient();

  const [
    clientsRes,
    sessionsRes,
    electRes,
    laserRes,
    practitionersRes,
    pricingRes,
    blocksRes,
    appointmentsRes,
    treatmentPlansRes,
    treatmentPlanStagesRes,
    servicesRes,
    allPractitionersRes,
    sterileItemsRes,
    disinfectantsRes,
    exposureIncidentsRes,
    auditEventsRes,
    clinicalNotesRes,
    consentSignaturesRes,
    probeLotsRes,
    treatmentSetupReadingsRes,
    servicePractitionersRes,
    treatmentGoalsRes,
    budgetContextRes,
    intakeFormsRes,
  ] = await Promise.all([
    fetchExportRows("clients", (from, to) =>
      supabase
        .from("clients")
        .select(
          "id, name, pronouns, date_of_birth, fitzpatrick_type, allergies, skin_notes, emergency_contact_name, emergency_contact_phone, email, phone, created_at, address, contraindications, photo_consent, sms_consent_at, sms_consent_source, sms_opted_out_at, sms_opt_out_source, archived_at",
        )
        .eq("studio_id", studio.id)
        .order("name", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("sessions", (from, to) =>
      supabase
        .from("sessions")
        .select(
          "id, client_id, practitioner_id, performed_by_practitioner_id, modality, started_at, ended_at, price_paid_cents, session_notes, created_at, appointment_id, treatment_plan_id, started_at_original, next_session_note, aftercare_and_risks_explained_at, record_origin, legacy_classification",
        )
        .eq("studio_id", studio.id)
        .is("deleted_at", null)
        .order("started_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("electrolysis_entries", (from, to) =>
      supabase
        .from("electrolysis_entries")
        .select(
          "id, session_id, area, areas, probe_size, probe_lot_id, mode, intensity, duration_seconds, pulse_count, pulse_delay_seconds, comments, observation_chips, created_at, block_id, energy_level, apilus_modality, machine_frequency, minutes_performed, probe_type, hairs_treated, galvanic_ma, galvanic_duration_seconds, galvanic_intensity_percent, thermolysis_intensity_percent, thermolysis_duration_seconds, units_of_lye, deleted_at",
        )
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("laser_entries", (from, to) =>
      supabase
        .from("laser_entries")
        .select(
          "id, session_id, zone, session_number, equipment_params, observation_notes, created_at, ejection_results, deleted_at",
        )
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("practitioners", (from, to) =>
      supabase
        .from("practitioners")
        .select(
          "id, display_name, email, role, active, created_at, color, default_machine_frequency",
        )
        .eq("studio_id", studio.id)
        .order("display_name", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("client_pricing", (from, to) =>
      supabase
        .from("client_pricing")
        .select(
          "id, client_id, service_name, price_cents, notes, effective_from",
        )
        .eq("studio_id", studio.id)
        .order("effective_from", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllRows((from, to) =>
      supabase
        .from("session_blocks")
        .select(
          "id, primary_area, side, custom_area_detail, probe_key, probe_brand, probe_material, probe_piece_type, probe_shank, probe_size_value, probe_length, probe_label, reaction_type, machine_profile_id, studio_machine_id, machine_mode_key",
        )
        .eq("studio_id", studio.id)
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("appointments", (from, to) =>
      supabase
        .from("appointments")
        .select(
          "id, client_id, practitioner_id, service_id, starts_at, ends_at, duration_minutes, status, notes, cancellation_reason, cancelled_at, cancelled_by, created_at, updated_at, referral_source, rescheduled_from_appointment_id, rescheduled_to_appointment_id, cancellation_kind, booked_outside_availability",
        )
        .eq("studio_id", studio.id)
        .order("starts_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("treatment_plans", (from, to) =>
      supabase
        .from("treatment_plans")
        .select(
          "id, client_id, name, primary_area, treatment_areas, estimated_timeline_months_min, estimated_timeline_months_max, status, suggested_visit_count, treatment_goal_minutes_override, budget_notes, practitioner_notes, created_by_practitioner_id, closed_by_practitioner_id, created_at, closed_at",
        )
        .eq("studio_id", studio.id)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("treatment_plan_stages", (from, to) =>
      supabase
        .from("treatment_plan_stages")
        .select(
          "id, plan_id, sort_order, name, how_often_unit, visit_length_minutes, stage_length_value, stage_length_unit, notes, created_at, updated_at",
        )
        .eq("studio_id", studio.id)
        .order("plan_id", { ascending: true })
        .order("sort_order", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("services", (from, to) =>
      supabase
        .from("services")
        .select(
          "id, name, description, default_duration_minutes, price_cents, active, modality, sort_order, pre_care_instructions, calendar_color, created_at, updated_at",
        )
        .eq("studio_id", studio.id)
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllRows((from, to) =>
      supabase
        .from("practitioners")
        .select("id, display_name")
        .eq("studio_id", studio.id)
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("record_keeping_sterile_items", (from, to) =>
      supabase
        .from("record_keeping_sterile_items")
        .select(
          "id, date_purchased, item_description, manufacturer_name, amount_purchased, lot_number, expiry_date, date_discarded, notes, created_by_practitioner_id, created_at, updated_at, probe_key, used_up_on, used_up_by_practitioner_id",
        )
        .eq("studio_id", studio.id)
        .order("date_purchased", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("record_keeping_disinfectants", (from, to) =>
      supabase
        .from("record_keeping_disinfectants")
        .select(
          "id, date_prepared, disinfectant_name, concentration, date_discarded, discard_due_date, operator_practitioner_id, operator_name, notes, created_by_practitioner_id, created_at, updated_at",
        )
        .eq("studio_id", studio.id)
        .order("date_prepared", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("record_keeping_exposure_incidents", (from, to) =>
      supabase
        .from("record_keeping_exposure_incidents")
        .select(
          "id, incident_date, exposed_person_full_name, exposed_person_address, exposed_person_phone, exposure_details, action_taken, staff_involved_name, notes, created_by_practitioner_id, created_at, updated_at",
        )
        .eq("studio_id", studio.id)
        .order("incident_date", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("record_keeping_audit_events", (from, to) =>
      supabase
        .from("record_keeping_audit_events")
        .select(
          "id, record_type, record_id, action, changed_fields, actor_practitioner_id, actor_display_name, created_at",
        )
        .eq("studio_id", studio.id)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("client_clinical_notes", (from, to) =>
      supabase
        .from("client_clinical_notes")
        .select(
          "id, client_id, practitioner_id, kind, body, areas, occurred_at, supersedes_note_id, created_at",
        )
        .eq("studio_id", studio.id)
        .order("occurred_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("client_consent_signatures", (from, to) =>
      supabase
        .from("client_consent_signatures")
        .select(
          "id, client_id, template_id, template_title_snapshot, template_body_snapshot, template_version, template_hash, signature_name, signed_at, response, response_label_snapshot, created_at",
        )
        .eq("studio_id", studio.id)
        .order("signed_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("probe_lots", (from, to) =>
      supabase
        .from("probe_lots")
        .select(
          "id, probe_size, lot_number, expiry_date, active, notes, created_at",
        )
        .eq("studio_id", studio.id)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("treatment_setup_readings", (from, to) =>
      supabase
        .from("treatment_setup_readings")
        .select(
          "id, session_block_id, studio_machine_id, machine_profile_id, machine_profile_version, mode_key, group_key, channels, stage_key, field_key, value_numeric::text, value_text, absence_reason, native_unit, decimals, observation_source, revision, recorded_by_practitioner_id, recorded_at, capture_id",
        )
        .eq("studio_id", studio.id)
        .order("recorded_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("service_practitioners", (from, to) =>
      supabase
        .from("service_practitioners")
        .select("id, service_id, practitioner_id, created_at")
        .eq("studio_id", studio.id)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows("treatment_goals", (from, to) =>
      supabase
        .from("treatment_goals")
        .select(
          "id, client_id, estimated_total_minutes, notes, status, created_at, updated_at",
        )
        .eq("studio_id", studio.id)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchExportRows(
      "client_budget_context",
      (from, to) =>
        supabase
          .from("client_budget_context")
          .select(
            "client_id, budget_level, budget_notes, updated_by_practitioner_id, created_at, updated_at",
          )
          .eq("studio_id", studio.id)
          .order("client_id", { ascending: true })
          .range(from, to),
      { rowKey: (row) => row.client_id },
    ),
    fetchExportRows("client_intake_forms", (from, to) =>
      supabase
        .from("client_intake_forms")
        .select(
          "id, client_id, status, current_step, questionnaire_snapshot, responses, started_at, submitted_at, reviewed_at, practitioner_notes, requested_at, revision, created_at, updated_at",
        )
        .eq("studio_id", studio.id)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    ),
  ]);

  for (const r of [
    clientsRes,
    sessionsRes,
    electRes,
    laserRes,
    practitionersRes,
    pricingRes,
    blocksRes,
    appointmentsRes,
    treatmentPlansRes,
    treatmentPlanStagesRes,
    servicesRes,
    allPractitionersRes,
    sterileItemsRes,
    disinfectantsRes,
    exposureIncidentsRes,
    auditEventsRes,
    clinicalNotesRes,
    consentSignaturesRes,
    probeLotsRes,
    treatmentSetupReadingsRes,
    servicePractitionersRes,
    treatmentGoalsRes,
    intakeFormsRes,
  ]) {
    if (r.error) {
      return { ok: false, error: exportReadFailure(r.error) };
    }
  }

  const actorUserId = practitioner.user_id;
  if (!actorUserId) return { ok: false, error: "You do not have permission to export data." };
  const declineAnswersSpec = rpcSourceOf("waitlist_decline_answers");
  if (!declineAnswersSpec) return { ok: false, error: "Export aborted: the decline answers export is not declared. No partial export was produced." };
  let declineAnswersRes = await fetchExportRpcRows<Record<string, unknown>>("waitlist_decline_answers", declineAnswersSpec, (after, limit) =>
    exportDeclineAnswersPage(studio.id, actorUserId, after, limit),
  );
  const declineAnswersCode = (declineAnswersRes.error as { code?: string } | null)?.code;
  let declineAnswersUnavailable = false;
  if (declineAnswersRes.error && (declineAnswersCode === "PGRST202" || declineAnswersCode === "42883")) {
    console.warn(
      JSON.stringify({ event: "studio_export_decline_answers_function_missing", code: declineAnswersCode, timestamp: new Date().toISOString() }),
    );
    declineAnswersRes = emptyExportRpcRead<Record<string, unknown>>("waitlist_decline_answers", declineAnswersSpec);
    declineAnswersUnavailable = true;
  }
  if (declineAnswersRes.error) {
    return { ok: false, error: exportReadFailure(declineAnswersRes.error) };
  }

  const exportReads: ReadonlyArray<ExportRead<unknown>> = [
    declineAnswersRes,
    clientsRes,
    sessionsRes,
    electRes,
    laserRes,
    practitionersRes,
    pricingRes,
    appointmentsRes,
    treatmentPlansRes,
    treatmentPlanStagesRes,
    sterileItemsRes,
    disinfectantsRes,
    exposureIncidentsRes,
    auditEventsRes,
    clinicalNotesRes,
    servicesRes,
    consentSignaturesRes,
    probeLotsRes,
    treatmentSetupReadingsRes,
    servicePractitionersRes,
    treatmentGoalsRes,
    budgetContextRes,
    intakeFormsRes,
  ];
  const selected = auditSelectedColumns(selectedColumnsByResource(exportReads));
  if (!selected.ok) {
    return { ok: false, error: selectedColumnError(selected) };
  }

  const budgetDecision = decideBudgetExportRead(
    budgetContextRes as BudgetExportReadResult,
  );
  if (budgetDecision.kind === "fail") {
    return {
      ok: false,
      error: exportReadFailure((budgetContextRes as BudgetExportReadResult).error),
    };
  }
  const budgetContextExported = budgetDecision.kind === "export";

  const activeSessionIds = new Set(
    ((sessionsRes.data ?? []) as { id: string }[]).map((s) => s.id),
  );
  const filteredElectrolysis = mapExportRows(electRes, (rows) =>
    (rows as { session_id: string }[]).filter((e) =>
      activeSessionIds.has(e.session_id),
    ),
  );
  const filteredLaser = mapExportRows(laserRes, (rows) =>
    (rows as { session_id: string }[]).filter((e) =>
      activeSessionIds.has(e.session_id),
    ),
  );

  type LaserRow = {
    id: string;
    session_id: string;
    zone: string;
    session_number: number | null;
    equipment_params: Record<string, unknown> | null;
    observation_notes: string | null;
    created_at: string;
    ejection_results: string | null;
    deleted_at: string | null;
  };
  const laserRows = mapExportRows(filteredLaser, (rows) =>
    (rows as unknown as LaserRow[]).map((e) => {
      const params = (e.equipment_params ?? {}) as Record<string, unknown>;
      return {
        id: e.id,
        session_id: e.session_id,
        zone: e.zone,
        treatment_number: e.session_number,
        fluence: typeof params.fluence === "string" ? params.fluence : null,
        pulse_width:
          typeof params.pulse_width === "string" ? params.pulse_width : null,
        spot_size:
          typeof params.spot_size === "string" ? params.spot_size : null,
        observation_notes: e.observation_notes,
        created_at: e.created_at,
        ejection_results: e.ejection_results,
        deleted_at: e.deleted_at,
      };
    }),
  );

  const zip = new JSZip();

  const filenames = auditExportedFilenames();
  if (!filenames.ok) {
    return { ok: false, error: duplicateFilenameError(filenames) };
  }

  const manifestCounts: Record<string, number> = {};
  const writeCsv = (
    resource: string,
    read: ExportRead<Record<string, unknown>>,
  ): void => {
    const rows = rowsForResource(resource, read);
    const spec = exportSpec(resource);
    manifestCounts[spec.file] = rows.length;
    zip.file(spec.file, rowsToCsv(spec.csvHeaders, rows));
  };

  writeCsv("clients", clientsRes);

  if (!declineAnswersUnavailable) writeCsv("waitlist_decline_answers", declineAnswersRes);

  writeCsv("sessions", sessionsRes);

  type BlockExportRow = {
    id: string;
    primary_area: string | null;
    side: string | null;
    custom_area_detail: string | null;
    probe_key: string | null;
    probe_brand: string | null;
    probe_material: string | null;
    probe_piece_type: string | null;
    probe_shank: string | null;
    probe_size_value: string | null;
    probe_length: string | null;
    probe_label: string | null;
    reaction_type: string | null;
    machine_profile_id: string | null;
    studio_machine_id: string | null;
    machine_mode_key: string | null;
  };
  const blocksById = new Map<string, BlockExportRow>();
  for (const b of (blocksRes.data ?? []) as BlockExportRow[]) {
    blocksById.set(b.id, b);
  }

  const areaRowsRes = await fetchAllRows<{
    id: string;
    session_block_id: string;
    area: string;
    laterality: Laterality;
    display_order: number;
  }>(
    (from, to) =>
      supabase
        .from("session_block_areas")
        .select("id, session_block_id, area, laterality, display_order")
        .eq("studio_id", studio.id)
        .order("display_order", { ascending: true })
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    { rowKey: (row) => row.id },
  );
  if (areaRowsRes.error) {
    return {
      ok: false,
      error:
        "Could not read the treatment areas recorded against your session blocks, " +
        "so the export was not produced. Nothing partial was written. Please try again.",
    };
  }

  const areasByBlock = new Map<string, BlockArea[]>();
  for (const r of (areaRowsRes.data ?? []) as Array<{
    session_block_id: string;
    area: string;
    laterality: Laterality;
  }>) {
    const list = areasByBlock.get(r.session_block_id) ?? [];
    list.push({ area: r.area, laterality: r.laterality });
    areasByBlock.set(r.session_block_id, list);
  }

  type ElectRow = {
    id: string;
    session_id: string;
    area: string | null;
    areas: string[] | null;
    block_id: string | null;
    [k: string]: unknown;
  };
  const electRows = mapExportRows(filteredElectrolysis, (rows) =>
    (rows as unknown as ElectRow[]).map((e) => {
      const b = e.block_id ? blocksById.get(e.block_id) : undefined;
      const blockAreas = b
        ? exportBlockAreaColumns(areasByBlock.get(b.id) ?? null, { primary_area: b.primary_area, side: b.side })
        : { block_areas: null, block_areas_label: null };
      return {
        ...e,
        pulse_count: isNativeMachineBlock(b) ? null : e.pulse_count,
        areas: Array.isArray(e.areas) ? e.areas.join("; ") : "",
        observation_chips: mergeReactionIntoChips(
          e.observation_chips,
          b?.reaction_type ?? null,
        ).join("; "),
        block_primary_area: b?.primary_area ?? null,
        block_side: b?.side ?? null,
        block_areas: blockAreas.block_areas,
        block_custom_area_detail: b?.custom_area_detail ?? null,
        probe_key: b?.probe_key ?? null,
        probe_brand: b?.probe_brand ?? null,
        probe_material: b?.probe_material ?? null,
        probe_piece_type: b?.probe_piece_type ?? null,
        probe_shank: b?.probe_shank ?? null,
        probe_size_value: b?.probe_size_value ?? null,
        probe_length: b?.probe_length ?? null,
        probe_label: b?.probe_label ?? null,
        block_areas_label: blockAreas.block_areas_label,
      };
    }),
  );

  writeCsv("electrolysis_entries", electRows);

  writeCsv("laser_entries", laserRows);

  writeCsv("practitioners", practitionersRes);

  writeCsv("client_pricing", pricingRes);

  const clientNameById = new Map<string, string>();
  for (const c of (clientsRes.data ?? []) as { id: string; name: string }[]) {
    clientNameById.set(c.id, c.name);
  }
  const practitionerNameById = new Map<string, string>();
  for (const p of (allPractitionersRes.data ?? []) as {
    id: string;
    display_name: string;
  }[]) {
    practitionerNameById.set(p.id, p.display_name);
  }
  const serviceNameById = new Map<string, string>();
  for (const s of (servicesRes.data ?? []) as { id: string; name: string }[]) {
    serviceNameById.set(s.id, s.name);
  }

  type AppointmentExportRow = {
    id: string;
    client_id: string | null;
    practitioner_id: string | null;
    service_id: string | null;
    [k: string]: unknown;
  };
  const appointmentRows = mapExportRows(appointmentsRes, (rows) =>
    (rows as AppointmentExportRow[]).map((a) => ({
      ...a,
      client_name: a.client_id ? clientNameById.get(a.client_id) ?? null : null,
      practitioner_name: a.practitioner_id
        ? practitionerNameById.get(a.practitioner_id) ?? null
        : null,
      service_name: a.service_id
        ? serviceNameById.get(a.service_id) ?? null
        : null,
    })),
  );

  writeCsv("appointments", appointmentRows);

  type PlanExportRow = {
    id: string;
    client_id: string | null;
    name: string;
    [k: string]: unknown;
  };
  const plansById = new Map<string, PlanExportRow>();
  for (const p of (treatmentPlansRes.data ?? []) as PlanExportRow[]) {
    plansById.set(p.id, p);
  }

  const treatmentPlanRows = mapExportRows(treatmentPlansRes, (rows) =>
    (rows as PlanExportRow[]).map((p) => {
      const rawAreas = (p as PlanExportRow & {
        treatment_areas?: string[] | null;
      }).treatment_areas;
      const treatment_areas_joined =
        Array.isArray(rawAreas) && rawAreas.length > 0
          ? rawAreas.join(" | ")
          : null;
      return {
        ...p,
        client_name: p.client_id ? clientNameById.get(p.client_id) ?? null : null,
        treatment_areas: treatment_areas_joined,
      };
    }),
  );

  writeCsv("treatment_plans", treatmentPlanRows);

  type StageExportRow = {
    id: string;
    plan_id: string;
    [k: string]: unknown;
  };
  const treatmentPlanStageRows = mapExportRows(treatmentPlanStagesRes, (rows) =>
    (rows as StageExportRow[]).map((st) => {
      const plan = plansById.get(st.plan_id);
      const planClientId = plan?.client_id ?? null;
      return {
        ...st,
        plan_name: plan?.name ?? null,
        client_id: planClientId,
        client_name: planClientId
          ? clientNameById.get(planClientId) ?? null
          : null,
      };
    }),
  );

  writeCsv("treatment_plan_stages", treatmentPlanStageRows);

  writeCsv("record_keeping_sterile_items", sterileItemsRes);

  writeCsv("record_keeping_disinfectants", disinfectantsRes);

  writeCsv("record_keeping_exposure_incidents", exposureIncidentsRes);

  writeCsv("record_keeping_audit_events", auditEventsRes);

  writeCsv("services", servicesRes);

  writeCsv("client_consent_signatures", consentSignaturesRes);

  const intakeSources = (intakeFormsRes.data ?? []) as unknown as IntakeExportSource[];
  writeCsv(
    "client_intake_forms",
    mapExportRows(intakeFormsRes, (rows) =>
      buildIntakeExportRows(rows as unknown as IntakeExportSource[]),
    ),
  );

  writeCsv("probe_lots", probeLotsRes);

  const unspecifiedMachines = await supabase.from("studio_machines").select("id").eq("studio_id", studio.id).eq("is_unspecified", true);
  if (unspecifiedMachines.error) return { ok: false, error: userFacingDbFailure("export your data", unspecifiedMachines.error, "studio_export_read_failed") };
  const unspecifiedMachineIds = new Set((unspecifiedMachines.data ?? []).map((m) => m.id as string));
  writeCsv(
    "treatment_setup_readings",
    mapExportRows(treatmentSetupReadingsRes, (rows) =>
      (rows as unknown as Array<Record<string, unknown>>).map((r) => ({
        ...r,
        studio_machine_id: unspecifiedMachineIds.has(r.studio_machine_id as string) ? null : r.studio_machine_id,
        value_numeric: padDecimalText(r.value_numeric as string | null, r.decimals as number | null),
      })),
    ),
  );

  writeCsv("service_practitioners", servicePractitionersRes);

  writeCsv("treatment_goals", treatmentGoalsRes);

  writeCsv(
    "client_clinical_notes",
    mapExportRows(clinicalNotesRes, (rows) =>
      buildClinicalNoteExportRows(rows as ClinicalNoteExportSource[], {
        clientNameById,
        practitionerNameById,
      }),
    ),
  );

  if (budgetDecision.kind === "export") {
    const budgetContextRows = mapExportRows(budgetContextRes, (rows) =>
      (rows as typeof budgetDecision.rows).map((row) => ({
        ...row,
        client_name:
          typeof row.client_id === "string"
            ? clientNameById.get(row.client_id) ?? null
            : null,
      })),
    );
    writeCsv("client_budget_context", budgetContextRows);
  }

  const [clientsCount, sessionsCount, appointmentsCount, notesCount, readingsCount, intakeCount] =
    await Promise.all([
      supabase
        .from("clients")
        .select("id", { count: "exact", head: true })
        .eq("studio_id", studio.id),
      supabase
        .from("sessions")
        .select("id", { count: "exact", head: true })
        .eq("studio_id", studio.id)
        .is("deleted_at", null),
      supabase
        .from("appointments")
        .select("id", { count: "exact", head: true })
        .eq("studio_id", studio.id),
      supabase
        .from("client_clinical_notes")
        .select("id", { count: "exact", head: true })
        .eq("studio_id", studio.id),
      supabase
        .from("treatment_setup_readings")
        .select("id", { count: "exact", head: true })
        .eq("studio_id", studio.id),
      (async () => {
        try {
          const result = await supabase.from("client_intake_forms")
            .select("id", { count: "exact", head: true })
            .eq("studio_id", studio.id)
            .is("deleted_at", null);
          return result.error ? null : result.count;
        } catch {
          return null;
        }
      })(),
    ]);

  const intakeWritten = manifestCounts[exportSpec("client_intake_forms").file];
  if (intakeCount == null || intakeCount !== intakeWritten || intakeSources.length !== intakeWritten ||
      new Set(intakeSources.map(row => row.id)).size !== intakeWritten) {
    return {
      ok: false,
      error: "We couldn’t verify the intake form count. No export was created. Try again when intake changes have finished.",
    };
  }

  const countChecks: Array<{
    table: string;
    fetched: number;
    expected: number | null;
    error?: string;
  }> = [
    { table: "client_intake_forms", fetched: intakeWritten, expected: intakeCount },
    {
      table: "clients",
      fetched: (clientsRes.data ?? []).length,
      expected: clientsCount.error ? null : clientsCount.count,
      error: clientsCount.error ? dbErrorCode(clientsCount.error) : undefined,
    },
    {
      table: "sessions",
      fetched: (sessionsRes.data ?? []).length,
      expected: sessionsCount.error ? null : sessionsCount.count,
      error: sessionsCount.error ? dbErrorCode(sessionsCount.error) : undefined,
    },
    {
      table: "appointments",
      fetched: (appointmentsRes.data ?? []).length,
      expected: appointmentsCount.error ? null : appointmentsCount.count,
      error: appointmentsCount.error ? dbErrorCode(appointmentsCount.error) : undefined,
    },
    {
      table: "client_clinical_notes",
      fetched: (clinicalNotesRes.data ?? []).length,
      expected: notesCount.error ? null : notesCount.count,
      error: notesCount.error ? dbErrorCode(notesCount.error) : undefined,
    },
    {
      table: "treatment_setup_readings",
      fetched: (treatmentSetupReadingsRes.data ?? []).length,
      expected: readingsCount.error ? null : readingsCount.count,
      error: readingsCount.error ? dbErrorCode(readingsCount.error) : undefined,
    },
  ];

  const coverage = auditSourceCountCoverage(countChecks.map((c) => c.table));
  if (!coverage.ok) {
    return {
      ok: false,
      error:
        "Export aborted: the source-count checks performed do not match the export " +
        "registry's declared coverage" +
        (coverage.uncovered.length > 0
          ? `; declared but not checked: ${coverage.uncovered.join(", ")}`
          : "") +
        (coverage.undeclared.length > 0
          ? `; checked but not declared: ${coverage.undeclared.join(", ")}`
          : "") +
        ". No partial export was produced.",
    };
  }

  const countMismatch = countChecks.find(
    (c) => c.expected !== null && c.expected !== c.fetched,
  );
  if (countMismatch) {
    return {
      ok: false,
      error:
        `Export aborted: ${countMismatch.table} returned ${countMismatch.fetched} rows ` +
        `but the studio holds ${countMismatch.expected}. No partial export was produced. ` +
        `Please try again.`,
    };
  }

  const generatedAt = new Date().toISOString();

  const writtenCsvNames = Object.entries(zip.files)
    .filter(([name, entry]) => name.endsWith(".csv") && !entry.dir)
    .map(([name]) => name);
  const toleratedOmissions = [
    ...(budgetContextExported ? [] : [exportSpec("client_budget_context").file]),
    ...(declineAnswersUnavailable ? [exportSpec("waitlist_decline_answers").file] : []),
  ];
  const parity = auditEmissionParity(writtenCsvNames, toleratedOmissions);
  if (!parity.ok) {
    return { ok: false, error: emissionParityError(parity) };
  }

  const manifest = {
    export_format: "hone.studio-export",
    export_format_version: 1,
    generated_at: generatedAt,
    studio_id: studio.id,
    studio_name: studio.name,
    page_size: EXPORT_PAGE_SIZE,
    files: manifestCounts,
    source_count_checks: exportedResources().map(({ resource, disposition }) => {
      const performed = countChecks.find((c) => c.table === resource);
      const exportedRows = manifestCounts[disposition.file] ?? null;
      if (!performed) {
        const check = disposition.sourceCountCheck;
        return {
          table: resource,
          file: disposition.file,
          exported_rows: exportedRows,
          studio_row_count: null,
          status: check.kind === "via_parent" ? "follows_parent" : "not_checked",
          not_checked_reason: check.kind === "none" ? check.reason : undefined,
          follows_parent: check.kind === "via_parent" ? check.parent : undefined,
          follows_parent_reason: check.kind === "via_parent" ? check.reason : undefined,
        };
      }
      return {
        table: resource,
        file: disposition.file,
        exported_rows: performed.fetched,
        studio_row_count: performed.expected,
        status:
          performed.expected === null
            ? "unavailable"
            : performed.expected === performed.fetched
              ? "matched"
              : "mismatched",
        ...(performed.expected === null
          ? {
              unavailable_reason:
                performed.error ??
                "The source count query did not return a count; completeness was NOT verified against the database for this table.",
            }
          : {}),
      };
    }),
    source_count_not_available: {
      tables: exportedResources()
        .filter(({ disposition }) => disposition.sourceCountCheck.kind !== "studio_scoped")
        .map(({ resource }) => resource),
      reason:
        "These files carry no studio-scoped source count. See each entry's status in " +
        "source_count_checks: `follows_parent` means the table has no studio_id and its " +
        "completeness follows its parent's check; `not_checked` means no count query is " +
        "issued for it today and its row count is therefore recorded but unverified.",
    },
    [INTAKE_QUESTIONNAIRES_MANIFEST_KEY]: buildIntakeQuestionnaireCatalogue(intakeSources),
    not_exported: pendingResources().map(({ resource, disposition }) => ({
      resource,
      tier: disposition.tier,
      reason: disposition.reason,
    })),
    ...(declineAnswersUnavailable
      ? {
          not_available_yet: [
            {
              file: exportSpec("waitlist_decline_answers").file,
              status: "not available yet",
              reason:
                "Saved decline answers could not be read because the database function that returns them is not installed yet. " +
                "The file is NOT in this archive. It does NOT mean this studio has no saved answers.",
            },
          ],
        }
      : {}),
    ...(budgetContextExported
      ? {}
      : {
          omitted_files: {
            files: [exportSpec("client_budget_context").file],
            reason:
              "The client_budget_context table does not exist in this database, which " +
              "means migration 0183 has not been applied yet. This is the ONLY read " +
              "failure the export tolerates: any other failure on this source (permission, " +
              "network, a failed pagination page, a partial-read refusal) fails the whole " +
              "export instead of producing this ZIP. The file was OMITTED rather than " +
              "written empty, because an empty file would falsely assert that this studio " +
              "holds no budget context. No other file is affected.",
          },
        }),
    completeness_contract: [
      "Every supported source is read with pagination to exhaustion; a failed page fails the whole export rather than producing a partial file.",
      "`files` records the number of rows actually exported to each CSV.",
      "`source_count_checks` covers EVERY file above and states, per file, whether its row count was compared against the database (`matched`), could not be (`unavailable`), follows its parent table's check (`follows_parent`), or is simply not checked today (`not_checked`).",
      "`not_exported` lists the studio-owned resources this export does NOT contain. It is generated from the same registry that decides what the export writes, so this archive can be read on its own without trusting a web page to be current.",
      "The intake check compares non-deleted forms for this studio with an exact count after reading the rows. Any difference stops the export. Changes that leave the count unchanged can still occur between reads.",
      "This export is NOT point-in-time transactionally consistent: each table is read independently, so rows written during the export may appear in some files and not others.",
      "It is therefore not a transactional database backup and does not replace Hone's or our infrastructure provider's disaster-recovery backups.",
    ],
  };
  zip.file("manifest.json", JSON.stringify(manifest, null, 2));

  const includedLines = exportedResources()
    .filter(({ disposition }) => disposition.file in manifestCounts)
    .map(({ disposition }) => `- ${disposition.file}: ${disposition.description}`)
    .join("\n")
    .concat(
      declineAnswersUnavailable
        ? `\n- ${exportSpec("waitlist_decline_answers").file}: NOT AVAILABLE YET. Saved decline answers could not be read, so the file is not in this archive. It does NOT mean this studio has no saved answers.`
        : "",
    );
  const notExportedLines = pendingResources()
    .map(({ resource, disposition }) => `- ${resource}: ${disposition.reason}`)
    .join("\n");
  const withheldLines = excludedResources()
    .map(({ resource, disposition }) => `- ${resource} (${disposition.category}): ${disposition.reason}`)
    .join("\n");

  const readme = `Hone Data Export
Generated: ${generatedAt}
Studio: ${studio.name}

This is a portable copy of the Hone studio records listed under FILES INCLUDED
below, and only those. Every listed source is exported in full: reads are
paginated, and the export refuses rather than hand over a partial file.

IT IS NOT EVERYTHING HONE HOLDS FOR YOUR STUDIO. The NOT INCLUDED section below
lists, by name, every studio-owned record type this export does not yet carry.
That list is generated from the same source that decides what gets written here,
so it cannot quietly fall behind. It is the ONLY list of omissions in this file,
deliberately: a hand-written summary beside it is a second authority that goes
stale the moment a record type is promoted, and this paragraph previously did
exactly that - it still named signed consents and the service menu as missing
after both had become files in this archive.

WHAT THIS IS NOT: it is not a transactional database backup and it is NOT
point-in-time consistent. Each table is read independently, so records written
while the export runs may appear in some files and not others. It does not
replace Hone's or our infrastructure provider's disaster-recovery backups.

FILES INCLUDED
- manifest.json: Export format/version, generation time, studio, the number of rows actually exported to each CSV, the per-file source-count status, every intake questionnaire that client_intake_forms.csv refers to (under intake_questionnaires), and the machine-readable list of what is NOT included. It records what was exported; it is not by itself proof that the export matches the database at any single instant.
${includedLines}

NOT INCLUDED - studio-owned records this export does not yet carry
${notExportedLines}

DELIBERATELY WITHHELD - not studio content, or unsafe to hand over
${withheldLines}

IMPORTANT: SENSITIVE DATA: This ZIP includes record-keeping / inspection data,
including an exposure-incident log with personal information about exposed
individuals. Store, transmit, and dispose of this export securely, and only
share it with parties who are authorized to receive it (e.g. an inspector). Only
a studio owner can generate this export.

Your data is yours. This export can be opened in Excel, Numbers, Google Sheets,
or any spreadsheet tool. If you are leaving Hone, read the NOT INCLUDED list
first and contact hello@hone.care for the records it names.

Hone
hone.care
hello@hone.care
`;

  zip.file("README.txt", readme);

  const bytes = await zip.generateAsync({ type: "uint8array" });
  const base64 = Buffer.from(bytes).toString("base64");
  const filename = `hone-export-${slugify(studio.name)}-${todayStamp()}.zip`;

  const { error: auditError } = await recordStudioExportAudit({
    expectedStudioId: studio.id,
    filename,
    files: [...writtenCsvNames, "manifest.json", "README.txt"],
    rowCounts: Object.fromEntries(
      exportedResources()
        .filter(({ disposition }) => disposition.file in manifestCounts)
        .map(({ resource, disposition }) => [resource, manifestCounts[disposition.file]]),
    ),
  });
  if (auditError) {
    return {
      ok: false,
      error: "Could not record the export audit entry. Try again.",
    };
  }

  return { ok: true, filename, base64 };
}
