"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { dbErrorCode } from "@/lib/logging/error-class";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import {
  buildImportPlan,
  clientIdentityKey,
  findImportDateErrors,
  normalizeEmail,
  normalizeName,
  normalizePhone,
  parseImportText,
  toClientInsertFields,
  toMemoryInsertFields,
  validSourceType,
  type ExistingClient,
  type ImportDateError,
  type PlannedGroup,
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

function sourceIdentityFailure(groups: PlannedGroup[]): ImportFailure | null {
  const conflict = groups.find(({ group }) => group.warnings.length > 0);
  if (!conflict) return null;
  const { rows } = conflict.group;
  const numbers = rows.slice(0, 8).map((row) => row.rowNumber).join(", ");
  const more = rows.length > 8 ? ` and ${rows.length - 8} more` : "";
  return {
    ok: false,
    error: `Data rows ${numbers}${more} share contact details but have different names or birth dates. Check who each visit belongs to. If they are different people, keep both in the file. Choose a person who is not yet in Hone, clear every shared email and phone on all of their rows, and make their other details the same on each row. Then preview again. Nothing was imported.`,
  };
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
  const conflict = sourceIdentityFailure(plan.groups);
  if (conflict) return conflict;
  return { ok: true, preview: toPreview(plan) };
}

function clientSignature(c: {
  email: string | null;
  phone: string | null;
  name: string;
  date_of_birth: string | null;
}): string {
  return clientIdentityKey({
    email: normalizeEmail(c.email),
    phone: normalizePhone(c.phone),
    name: normalizeName(c.name),
    dateOfBirth: c.date_of_birth,
  });
}

export async function confirmImportAction(
  text: string,
  sourceTypeRaw: string,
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
  const supabase = await createClient();
  const existing = await loadExistingClients(ctx.studioId);
  const plan = buildImportPlan(parsed, existing);
  const conflict = sourceIdentityFailure(plan.groups);
  if (conflict) return conflict;

  const toCreate = plan.groups.filter((g) => g.action !== "skip_duplicate");
  const duplicatesSkipped = plan.duplicateGroups;

  if (toCreate.length === 0) {
    return {
      ok: false,
      error:
        duplicatesSkipped > 0
          ? "Every row matched an existing client, so nothing was imported."
          : "There were no importable rows.",
    };
  }

  const { data: batch, error: batchErr } = await supabase
    .from("import_batches")
    .insert({
      studio_id: ctx.studioId,
      source_type: sourceType,
      source_label: "CSV/TSV import",
      row_count: parsed.rows.length,
      created_by: ctx.userId || null,
    })
    .select("id")
    .single();
  if (batchErr || !batch) {
    return { ok: false, error: "Could not start the import. Please try again." };
  }
  const batchId = batch.id as string;

  const softVoidBatch = async (reason: string): Promise<boolean> => {
    const { error } = await supabase
      .from("import_batches")
      .update({
        voided_at: new Date().toISOString(),
        voided_by: ctx.userId || null,
        void_reason: reason,
      })
      .eq("id", batchId);
    return !error;
  };

  const clientInserts = toCreate.map((g) => ({
    ...toClientInsertFields(g.group),
    studio_id: ctx.studioId,
    created_by: ctx.practitionerId,
  }));
  const { data: createdClients, error: clientErr } = await supabase
    .from("clients")
    .insert(clientInserts)
    .select("id, name, email, phone, date_of_birth");
  if (clientErr || !createdClients) {
    await softVoidBatch("Client creation failed during import.");
    const isDuplicate = clientErr?.code === "23505";
    return {
      ok: false,
      error: isDuplicate
        ? "An email in your paste already matches an existing client. Remove duplicate emails and try again, nothing was imported."
        : "No clients were imported because of a database error. Nothing was imported.",
    };
  }

  const idBySignature = new Map<string, string>();
  for (const c of createdClients as ExistingClient[]) {
    idBySignature.set(clientSignature(c), c.id);
  }

  const memoryInserts: Record<string, unknown>[] = [];
  for (const g of toCreate as PlannedGroup[]) {
    const clientId = idBySignature.get(g.group.key);
    if (!clientId) continue;
    for (const row of g.group.rows) {
      const mem = toMemoryInsertFields(row, sourceType);
      if (!mem) continue;
      memoryInserts.push({
        ...mem,
        studio_id: ctx.studioId,
        client_id: clientId,
        import_batch_id: batchId,
        imported_by: ctx.userId || null,
      });
    }
  }

  if (memoryInserts.length > 0) {
    let memErr = (
      await supabase.from("imported_treatment_memories").insert(memoryInserts)
    ).error;
    if (memErr) {
      memErr = (
        await supabase.from("imported_treatment_memories").insert(memoryInserts)
      ).error;
    }
    if (memErr) {
      const voided = await softVoidBatch(
        "Imported memory creation failed during import.",
      );
      return {
        ok: false,
        error: `${createdClients.length} client(s) were created, but their imported treatment history could not be saved${voided ? " (the import was voided)" : ""}. Re-importing will skip these clients, so their history must be added separately: please contact support if this persists.`,
      };
    }
  }

  const { data: completedRows, error: completeErr } = await supabase
    .from("import_batches")
    .update({ completed_at: new Date().toISOString() })
    .eq("id", batchId)
    .select("id");
  const completionFailed = Boolean(completeErr) || (completedRows?.length ?? 0) === 0;

  revalidatePath("/clients");

  if (completionFailed) {
    console.error(
      JSON.stringify({
        event: "import_batch_completion_mark_failed",
        code: completeErr ? dbErrorCode(completeErr) : "no_rows",
        studioId: ctx.studioId,
        batchId,
        timestamp: new Date().toISOString(),
      }),
    );
    return {
      ok: false,
      error: `${createdClients.length} client(s) and their treatment history were imported, but the import could not be marked complete. Do not run it again; tell Hone support.`,
    };
  }

  return {
    ok: true,
    summary: {
      batchId,
      clientsCreated: createdClients.length,
      memoriesCreated: memoryInserts.length,
      duplicatesSkipped,
      groupedClients: plan.groupedClients,
      warningGroups: plan.warningGroups,
      rowsNotImported: plan.errorRows,
      createdClients: (createdClients as { id: string; name: string }[])
        .slice(0, 100)
        .map((c) => ({ id: c.id, name: c.name })),
    },
  };
}
