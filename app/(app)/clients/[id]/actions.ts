"use server";

import { recordClientArchiveAudit } from "@/lib/audit/governed-writes";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import {
  CHANGED_BY_SOMEONE_ELSE_ERROR,
  NOT_SAVED_ERROR,
  STALE_FORM_ERROR,
  describeConflicts,
  parseBaseline,
  planProfileUpdate,
  type ProfileConflict,
} from "@/lib/clients/profile-baseline";
import { CLIENT_NAME_MAX, CLIENT_NAME_TOO_LONG } from "@/lib/clients/identity";
import { isStaffRole } from "@/lib/clients/directory-rules";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { safeLog } from "@/lib/logging/safe-log";
import {
  findPossibleDuplicateClient,
  type PossibleDuplicate,
} from "@/lib/clients/possible-duplicate";
import { dbErrorCode } from "@/lib/logging/error-class";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";

async function assertClientVisible(
  studioId: string,
  clientId: string,
): Promise<void> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("clients")
    .select("id")
    .eq("id", clientId)
    .eq("studio_id", studioId)
    .maybeSingle();
  if (error) throw new Error(`Failed to load client: ${dbErrorCode(error)}`);
  if (!data) throw new Error("Client not found.");
}

async function isClientVisible(
  studioId: string,
  clientId: string,
): Promise<boolean> {
  return (await visibleClientId(studioId, clientId)) !== null;
}

async function visibleClientId(
  studioId: string,
  clientId: string,
): Promise<string | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("clients")
    .select("id")
    .eq("id", clientId)
    .eq("studio_id", studioId)
    .maybeSingle();
  if (error) {
    safeLog.error(
      JSON.stringify({
        event: "client_visible_lookup_failed",
        timestamp: new Date().toISOString(),
      }),
    );
    return null;
  }
  return data ? String((data as { id: unknown }).id) : null;
}

function nullableString(value: FormDataEntryValue | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function dollarsToCents(value: FormDataEntryValue | null): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

export type ClientSavedResult = { ok: true; redirectTo: string };

export type ClientSaveResult = {
  ok: false;
  error: string;
  possibleDuplicates?: PossibleDuplicate[];
  conflicts?: ProfileConflict[];
};

async function checkDuplicateEmail(
  supabase: Awaited<ReturnType<typeof createClient>>,
  studioId: string,
  emailRaw: string | null,
  excludeClientId: string | null,
): Promise<
  | { kind: "ok" }
  | { kind: "active_duplicate" }
  | { kind: "archived_duplicate" }
  | { kind: "lookup_failed" }
> {
  if (!emailRaw) return { kind: "ok" };
  const normalized = emailRaw.trim().toLowerCase();
  if (normalized.length === 0) return { kind: "ok" };
  let query = supabase
    .from("clients")
    .select("id, archived_at")
    .eq("studio_id", studioId)
    .eq("normalized_email", normalized);
  if (excludeClientId) {
    query = query.neq("id", excludeClientId);
  }
  const { data, error } = await query.limit(1);
  if (error) {
    safeLog.error(
      JSON.stringify({
        event: "client_duplicate_email_lookup_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return { kind: "lookup_failed" };
  }
  if (!data || data.length === 0) return { kind: "ok" };
  return data[0].archived_at != null
    ? { kind: "archived_duplicate" }
    : { kind: "active_duplicate" };
}

const ACTIVE_DUPLICATE_ERROR =
  "That email is already used by another active client. Use a different email or archive the duplicate client first.";
const ARCHIVED_DUPLICATE_ERROR =
  "That email belongs to an archived client. Unarchive that client or use a different email.";
const GENERIC_SAVE_ERROR = "Couldn't save the client. Please try again.";

function editDuplicatesMessage(duplicates: PossibleDuplicate[]): string {
  const describe = (d: PossibleDuplicate) =>
    `${d.archived ? "an archived client, " : ""}${d.clientName} (${
      d.reason === "phone" ? "same phone number" : "same name and date of birth"
    })`;
  const who =
    duplicates.length === 1
      ? describe(duplicates[0])
      : `one of ${duplicates.length} existing clients: ${duplicates.map(describe).join("; ")}`;
  return `With this change, this client may be the same person as ${who}. Nothing was saved.`;
}

function duplicateErrorFromCheck(
  outcome:
    | { kind: "active_duplicate" }
    | { kind: "archived_duplicate" },
): ClientSaveResult {
  if (outcome.kind === "archived_duplicate") {
    return { ok: false, error: ARCHIVED_DUPLICATE_ERROR };
  }
  return { ok: false, error: ACTIVE_DUPLICATE_ERROR };
}

function isClientDuplicateEmailDbError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.code !== "23505") return false;
  const msg = (error.message ?? "").toLowerCase();
  return (
    msg.includes("clients_studio_normalized_email_uniq") ||
    msg.includes("normalized_email")
  );
}

export async function updateClientAction(
  formData: FormData,
): Promise<ClientSaveResult | ClientSavedResult | void> {
  const savedInline = formData.get("saved_inline") === "1";
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!isStaffRole(practitioner.role)) return { ok: false, error: GENERIC_SAVE_ERROR };

  const clientId = formData.get("client_id");
  if (typeof clientId !== "string" || !clientId) {
    return { ok: false, error: "Missing client id." };
  }

  const baseline = parseBaseline(formData.get("baseline"));
  if (!baseline) return { ok: false, error: STALE_FORM_ERROR };

  const plan = planProfileUpdate(formData, baseline);
  if (!plan.ok) return { ok: false, error: plan.error };

  const storedClientId = await visibleClientId(studio.id, clientId);
  if (!storedClientId) return { ok: false, error: "Client not found." };

  if (Object.keys(plan.patch).length === 0) {
    if (savedInline) return { ok: true, redirectTo: `/clients/${storedClientId}` };
    revalidatePath(`/clients/${clientId}`);
    redirect(`/clients/${clientId}`);
  }

  const supabase = await createClient();

  const emailChanged = "email" in plan.patch;
  const email = emailChanged ? ((plan.patch.email as string | null) ?? null) : null;
  if (emailChanged) {
    const dupCheck = await checkDuplicateEmail(supabase, studio.id, email, clientId);
    if (dupCheck.kind === "active_duplicate" || dupCheck.kind === "archived_duplicate") {
      return duplicateErrorFromCheck(dupCheck);
    }
    if (dupCheck.kind === "lookup_failed") {
      return { ok: false, error: GENERIC_SAVE_ERROR };
    }
  }

  const identityChanged = "name" in plan.patch || "phone" in plan.patch || "date_of_birth" in plan.patch;
  if (typeof plan.patch.name === "string" && plan.patch.name.length > CLIENT_NAME_MAX) {
    return { ok: false, error: CLIENT_NAME_TOO_LONG };
  }
  if (identityChanged) {
    const check = await findPossibleDuplicateClient(supabase, studio.id, {
      name: typeof plan.patch.name === "string" ? plan.patch.name : (baseline.name as string | null) ?? "",
      phone: "phone" in plan.patch ? ((plan.patch.phone as string | null) ?? null) : ((baseline.phone as string | null) ?? null),
      dateOfBirth:
        "date_of_birth" in plan.patch
          ? ((plan.patch.date_of_birth as string | null) ?? null)
          : ((baseline.date_of_birth as string | null) ?? null),
    });
    if (check.kind === "unavailable") {
      safeLog.error(
        JSON.stringify({
          event: "client_update_possible_duplicate_lookup_failed",
          code: check.code,
          timestamp: new Date().toISOString(),
        }),
      );
      return { ok: false, error: GENERIC_SAVE_ERROR };
    }
    if (check.kind === "match") {
      const duplicates = check.duplicates.filter((d) => d.clientId !== clientId);
      const confirmed = new Set(formData.getAll("confirm_possible_duplicate"));
      if (duplicates.length > 0 && duplicates.some((d) => !confirmed.has(d.clientId))) {
        return {
          ok: false,
          error: editDuplicatesMessage(duplicates),
          possibleDuplicates: duplicates,
        };
      }
    }
  }

  const p = plan.patch;
  const expected: Record<string, unknown> = {};
  for (const { key, value } of plan.conditions) expected[key] = value;
  const { data: changedId, error } = await supabase.rpc("update_client_profile_if_unchanged", {
    p_studio_id: studio.id,
    p_client_id: clientId,
    p_patch: {
      name: p.name,
      preferred_name: p.preferred_name,
      pronouns: p.pronouns,
      date_of_birth: p.date_of_birth,
      phone: p.phone,
      email: p.email,
      address: p.address,
      fitzpatrick_type: p.fitzpatrick_type,
      allergies: p.allergies,
      emergency_contact_name: p.emergency_contact_name,
      emergency_contact_phone: p.emergency_contact_phone,
    },
    p_expected: expected,
  });

  if (error) {
    if (isClientDuplicateEmailDbError(error)) {
      const recheck = await checkDuplicateEmail(supabase, studio.id, email, clientId);
      if (recheck.kind === "archived_duplicate") {
        return { ok: false, error: ARCHIVED_DUPLICATE_ERROR };
      }
      return { ok: false, error: ACTIVE_DUPLICATE_ERROR };
    }
    safeLog.error(
      JSON.stringify({
        event: "client_update_failed",
        clientId,
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: GENERIC_SAVE_ERROR };
  }

  if (!changedId) {
    const { data: stored, error: readError } = await supabase
      .from("clients")
      .select(plan.conditions.map((c) => c.key).join(","))
      .eq("id", clientId)
      .eq("studio_id", studio.id)
      .maybeSingle();
    if (readError) return { ok: false, error: NOT_SAVED_ERROR };
    if (!stored) return { ok: false, error: "Client not found." };
    const conflicts = describeConflicts(plan, stored as unknown as Record<string, unknown>);
    if (conflicts.length === 0) return { ok: false, error: NOT_SAVED_ERROR };
    return { ok: false, error: CHANGED_BY_SOMEONE_ELSE_ERROR, conflicts };
  }

  if (savedInline) revalidatePath("/clients");
  if (savedInline) return { ok: true, redirectTo: `/clients/${typeof changedId === "string" ? changedId : storedClientId}` };
  revalidatePath(`/clients/${clientId}`);
  revalidatePath("/clients");
  redirect(`/clients/${clientId}`);
}

export async function archiveClientAction(formData: FormData): Promise<void> {
  const clientId = formData.get("client_id");
  if (typeof clientId !== "string" || !clientId) {
    throw new Error("Missing client id.");
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  await assertClientVisible(studio.id, clientId);

  const supabase = await createClient();
  const nowIso = new Date().toISOString();
  const { error } = await supabase
    .from("clients")
    .update({
      archived_at: nowIso,
      archived_by: practitioner.id,
    })
    .eq("id", clientId)
    .eq("studio_id", studio.id)
    .is("archived_at", null);
  if (error) {
    throw new Error(`Failed to archive client: ${dbErrorCode(error)}`);
  }

  const { error: auditErr } = await recordClientArchiveAudit({
    expectedStudioId: studio.id, clientId, change: "archive", archivedAt: nowIso,
  });
  if (auditErr) {
    safeLog.error(
      JSON.stringify({
        event: "client_archive_audit_failed",
        clientId,
        code: dbErrorCode(auditErr, ["audit_write_unavailable"]),
        timestamp: new Date().toISOString(),
      }),
    );
  }

  revalidatePath(`/clients/${clientId}`);
  revalidatePath("/clients");
  redirect("/clients");
}

export async function unarchiveClientAction(formData: FormData): Promise<ActionResult> {
  const clientId = formData.get("client_id");
  if (typeof clientId !== "string" || !clientId) {
    return actionFailed("That client could not be found. Reload the page and try again.");
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  try {
    await assertClientVisible(studio.id, clientId);
  } catch {
    return actionFailed("That client could not be found. Reload the page and try again.");
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("clients")
    .update({
      archived_at: null,
      archived_by: null,
    })
    .eq("id", clientId)
    .eq("studio_id", studio.id)
    .not("archived_at", "is", null);
  if (error) {
    return actionFailed(userFacingDbFailure("unarchive the client", error, "unarchive_client_failed"));
  }

  const { error: auditErr } = await recordClientArchiveAudit({
    expectedStudioId: studio.id, clientId, change: "unarchive",
  });
  if (auditErr) {
    safeLog.error(
      JSON.stringify({
        event: "client_unarchive_audit_failed",
        clientId,
        code: dbErrorCode(auditErr, ["audit_write_unavailable"]),
        timestamp: new Date().toISOString(),
      }),
    );
  }

  revalidatePath(`/clients/${clientId}`);
  revalidatePath("/clients");
  redirect(`/clients/${clientId}`);
}

const CLIENT_NOT_FOUND = "That client could not be found. Reload the page and try again.";

export async function pauseClientAction(formData: FormData): Promise<ActionResult> {
  const clientId = formData.get("client_id");
  if (typeof clientId !== "string" || !clientId) return actionFailed(CLIENT_NOT_FOUND);

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  try {
    await assertClientVisible(studio.id, clientId);
  } catch {
    return actionFailed(CLIENT_NOT_FOUND);
  }

  const supabase = await createClient();
  const nowIso = new Date().toISOString();
  const { error } = await supabase
    .from("clients")
    .update({
      paused_at: nowIso,
      paused_by: practitioner.id,
    })
    .eq("id", clientId)
    .eq("studio_id", studio.id)
    .is("paused_at", null)
    .is("archived_at", null);
  if (error) return actionFailed(userFacingDbFailure("pause the client", error, "pause_client_failed"));

  revalidatePath(`/clients/${clientId}`);
  revalidatePath("/clients");
  redirect(`/clients/${clientId}`);
}

export async function resumeClientAction(formData: FormData): Promise<ActionResult> {
  const clientId = formData.get("client_id");
  if (typeof clientId !== "string" || !clientId) return actionFailed(CLIENT_NOT_FOUND);

  const { studio } = await getCurrentPractitionerWithStudio();
  try {
    await assertClientVisible(studio.id, clientId);
  } catch {
    return actionFailed(CLIENT_NOT_FOUND);
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("clients")
    .update({
      paused_at: null,
      paused_by: null,
    })
    .eq("id", clientId)
    .eq("studio_id", studio.id)
    .not("paused_at", "is", null);
  if (error) return actionFailed(userFacingDbFailure("resume the client", error, "resume_client_failed"));

  revalidatePath(`/clients/${clientId}`);
  revalidatePath("/clients");
  redirect(`/clients/${clientId}`);
}

export async function addClientPricingAction(formData: FormData): Promise<ActionResult> {
  const clientId = formData.get("client_id");
  if (typeof clientId !== "string" || !clientId)
    return actionFailed("That client could not be found. Reload the page and try again.");

  const serviceName = nullableString(formData.get("service_name"));
  if (!serviceName) return actionFailed("Enter the service name, then add the price again.");

  const priceCents = dollarsToCents(formData.get("price"));
  if (priceCents == null) return actionFailed("Enter the price as a number that is zero or more, for example 85 or 85.50.");

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return actionFailed("Only the studio owner can change prices.");
  await assertClientVisible(studio.id, clientId);

  const supabase = await createClient();
  const { error } = await supabase.from("client_pricing").insert({
    studio_id: studio.id,
    client_id: clientId,
    service_name: serviceName,
    price_cents: priceCents,
    notes: nullableString(formData.get("notes")),
  });

  if (error) return actionFailed(userFacingDbFailure("add the price", error, "add_client_pricing_failed"));
  revalidatePath(`/clients/${clientId}`);
  return ACTION_OK;
}

export async function deleteClientPricingAction(formData: FormData): Promise<void> {
  const id = formData.get("id");
  const clientId = formData.get("client_id");
  if (typeof id !== "string" || !id) throw new Error("Missing pricing id.");
  if (typeof clientId !== "string" || !clientId)
    throw new Error("Missing client id.");

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") throw new Error("Only the studio owner can change prices.");
  await assertClientVisible(studio.id, clientId);

  const supabase = await createClient();
  const { error } = await supabase
    .from("client_pricing")
    .delete()
    .eq("id", id)
    .eq("studio_id", studio.id)
    .eq("client_id", clientId);
  if (error) throw new Error(`Failed to delete pricing: ${dbErrorCode(error)}`);
  revalidatePath(`/clients/${clientId}`);
}

export async function addClientTagAction(formData: FormData): Promise<ActionResult> {
  const clientId = formData.get("client_id");
  const label = nullableString(formData.get("label"));
  if (typeof clientId !== "string" || !clientId) {
    return actionFailed("That client could not be found. Reload the page and try again.");
  }
  if (!label) return actionFailed("Enter a tag, then add it again.");
  if (label.length > 60) return actionFailed("Shorten the tag to 60 characters or fewer, then add it again.");

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  await assertClientVisible(studio.id, clientId);

  const supabase = await createClient();
  const { error } = await supabase.from("client_tags").insert({
    studio_id: studio.id,
    client_id: clientId,
    label,
    created_by: practitioner.id,
  });
  if (error) return actionFailed(userFacingDbFailure("add the tag", error, "add_client_tag_failed"));
  revalidatePath(`/clients/${clientId}`);
  return ACTION_OK;
}

export async function removeClientTagAction(formData: FormData): Promise<ActionResult> {
  const tagId = formData.get("tag_id");
  const clientId = formData.get("client_id");
  if (typeof tagId !== "string" || !tagId) return actionFailed("That tag could not be found. Reload the page and try again.");
  if (typeof clientId !== "string" || !clientId) {
    return actionFailed("That client could not be found. Reload the page and try again.");
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  await assertClientVisible(studio.id, clientId);

  const supabase = await createClient();
  const { error } = await supabase
    .from("client_tags")
    .update({
      deleted_at: new Date().toISOString(),
      deleted_by: practitioner.id,
    })
    .eq("id", tagId)
    .eq("studio_id", studio.id)
    .eq("client_id", clientId)
    .is("deleted_at", null);
  if (error) return actionFailed(userFacingDbFailure("remove the tag", error, "remove_client_tag_failed"));
  revalidatePath(`/clients/${clientId}`);
  return ACTION_OK;
}
