"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { hash } from "node:crypto";
import { stableUuidV8 } from "@/lib/db/stable-uuid";
import { SUBMISSION_REQUIRED, SUBMISSION_CONFLICT } from "@/lib/actions/submission";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import {
  buildImportPlan,
  findImportDateErrors,
  parseImportText,
  toClientInsertFields,
  toMemoryInsertFields,
  validSourceType,
  type ExistingClient,
  type ImportDateError,
} from "@/lib/import/quick-import";
import {
  isImportOperator,
  IMPORT_OPERATOR_ASSISTED_DENIAL,
} from "@/lib/import/operator-assist";
import type { ImportSourceType } from "@/lib/types/database";

export type PreviewGroup = {
  fullName: string;
  action: "create" | "skip_duplicate" | "warning";
  duplicateReason: string | null;
  treatmentAreas: string[];
  memoryRowCount: number;
  warnings: string[];
};

export type PreviewSummary = {
  totalSourceRows: number;
  groupedClients: number;
  readyGroups: number;
  warningGroups: number;
  duplicateGroups: number;
  errorRows: number;
  memoriesToCreate: number;
  detectedFields: string[];
  ignoredColumns: string[];
  treatmentAreas: string[];
  capped: boolean;
  totalDataRows: number;
  groups: PreviewGroup[];
};

export type PreviewResult =
  | { ok: true; preview: PreviewSummary }
  | ImportFailure;

export type ImportFailure = { ok: false; error: string; dateErrors?: ImportDateError[] };

export type ConfirmSummary = {
  batchId: string;
  clientsCreated: number;
  memoriesCreated: number;
  duplicatesSkipped: number;
  groupedClients: number;
  warningGroups: number;
  rowsNotImported: number;
  createdClients: { id: string; name: string }[];
};

export type ConfirmResult =
  | { ok: true; summary: ConfirmSummary }
  | ImportFailure;

type OwnerContext = {
  studioId: string;
  practitionerId: string;
  userId: string;
};

async function ownerContext(): Promise<
  { ctx: OwnerContext } | { error: string }
> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active || practitioner.role !== "owner") {
    return { error: "Only studio owners can import." };
  }
  if (!(await isImportOperator())) {
    return { error: IMPORT_OPERATOR_ASSISTED_DENIAL };
  }
  return {
    ctx: {
      studioId: studio.id,
      practitionerId: practitioner.id,
      userId: practitioner.user_id ?? "",
    },
  };
}

async function loadExistingClients(
  studioId: string,
): Promise<ExistingClient[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("clients")
    .select("id, name, email, phone, date_of_birth")
    .eq("studio_id", studioId);
  if (error) throw new Error("Could not load existing clients for the import.");
  return (data ?? []) as ExistingClient[];
}

function toPreview(plan: ReturnType<typeof buildImportPlan>): PreviewSummary {
  return {
    totalSourceRows: plan.totalSourceRows,
    groupedClients: plan.groupedClients,
    readyGroups: plan.readyGroups,
    warningGroups: plan.warningGroups,
    duplicateGroups: plan.duplicateGroups,
    errorRows: plan.errorRows,
    memoriesToCreate: plan.memoriesToCreate,
    detectedFields: plan.detectedFields,
    ignoredColumns: plan.ignoredColumns,
    treatmentAreas: plan.treatmentAreas,
    capped: plan.capped,
    totalDataRows: plan.totalDataRows,
    groups: plan.groups.map((g) => ({
      fullName: g.fullName,
      action: g.action,
      duplicateReason: g.duplicateOf?.reason ?? null,
      treatmentAreas: g.treatmentAreas,
      memoryRowCount: g.memoryRowCount,
      warnings: g.warnings,
    })),
  };
}

function dateFailure(rows: ReturnType<typeof parseImportText>["rows"]): ImportFailure | null {
  const dateErrors = findImportDateErrors(rows);
  return dateErrors.length > 0
    ? { ok: false, error: "Correct the dates listed below, then preview again. Use YYYY-MM-DD.", dateErrors }
    : null;
}

export async function previewImportAction(text: string): Promise<PreviewResult> {
  const gate = await ownerContext();
  if ("error" in gate) return { ok: false, error: gate.error };

  if (typeof text !== "string" || text.trim().length === 0) {
    return { ok: false, error: "Paste CSV or TSV rows first." };
  }
  const parsed = parseImportText(text);
  if (parsed.rows.length === 0) {
    return { ok: false, error: "No data rows found below the header." };
  }
  const invalidDates = dateFailure(parsed.rows);
  if (invalidDates) return invalidDates;
  const existing = await loadExistingClients(gate.ctx.studioId);
  const plan = buildImportPlan(parsed, existing);
  return { ok: true, preview: toPreview(plan) };
}

export async function confirmImportAction(
  text: string,
  sourceTypeRaw: string,
  requestId?: string,
): Promise<ConfirmResult> {
  const gate = await ownerContext();
  if ("error" in gate) return { ok: false, error: gate.error };
  const { ctx } = gate;
  const sourceType: ImportSourceType = validSourceType(sourceTypeRaw);

  if (typeof text !== "string" || text.trim().length === 0) {
    return { ok: false, error: "Paste CSV or TSV rows first." };
  }

  const parsed = parseImportText(text);
  if (parsed.rows.length === 0) {
    return { ok: false, error: "No data rows found below the header." };
  }
  const invalidDates = dateFailure(parsed.rows);
  if (invalidDates) return invalidDates;
  if (typeof requestId !== "string" || !requestId.trim() || !ctx.userId) return SUBMISSION_REQUIRED;
  const batchId = stableUuidV8("quick-import", ctx.studioId, ctx.userId, requestId);
  const digest = hash("sha256", JSON.stringify([sourceType, text]));
  const supabase = await createClient();
  const existing = await loadExistingClients(ctx.studioId);
  const plan = buildImportPlan(parsed, existing);
  const clientId = (position: number) => stableUuidV8("quick-import-client", batchId, String(position));
  const clients = plan.groups.flatMap(({ action, group }, position) =>
    action === "skip_duplicate" ? [] : [{ ...toClientInsertFields(group), id: clientId(position), position }],
  );
  const memories = clients.flatMap(({ id, position }) =>
    plan.groups[position].group.rows.flatMap(row => {
      const memory = toMemoryInsertFields(row, sourceType);
      return memory ? [{ ...memory, client_id: id }] : [];
    }),
  );

  // Constraint: After a lost commit response the same clients may all look like duplicates.
  const { data, error } = await supabase.rpc("commit_quick_import_once", {
    p_studio: ctx.studioId, p_practitioner: ctx.practitionerId, p_batch: batchId,
    p_digest: digest, p_source: sourceType, p_rows: parsed.rows.length,
    p_warnings: plan.warningGroups, p_clients: clients, p_memories: memories,
  });
  if (error?.code === "HN409") return SUBMISSION_CONFLICT;
  if (error?.code === "23505") {
    return { ok: false, error: "A client already exists. Preview again to check for duplicates." };
  }
  if (!error && data?.empty === true) {
    return { ok: false, error: plan.duplicateGroups > 0
      ? "Every row matched an existing client, so nothing was imported."
      : "There were no importable rows." };
  }
  const receipt = data as { positions: number[]; memories: number; warnings: number } | null;
  if (error || !receipt || !Array.isArray(receipt.positions) || !receipt.positions.length ||
      !receipt.positions.every(index => Number.isInteger(index) && plan.groups[index]) ||
      !Number.isInteger(receipt.memories) || !Number.isInteger(receipt.warnings)) {
    return { ok: false, error: "We couldn’t confirm the import. Retry here with the same details." };
  }
  revalidatePath("/clients");
  return {
    ok: true,
    summary: {
      batchId,
      clientsCreated: receipt.positions.length,
      memoriesCreated: receipt.memories,
      duplicatesSkipped: plan.groupedClients - receipt.positions.length,
      groupedClients: plan.groupedClients,
      warningGroups: receipt.warnings,
      rowsNotImported: plan.errorRows,
      createdClients: receipt.positions.slice(0, 100).map(position => ({
        id: clientId(position), name: plan.groups[position].fullName,
      })),
    },
  };
}
