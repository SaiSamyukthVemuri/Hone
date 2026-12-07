"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { CLIENT_NAME_MAX, CLIENT_NAME_TOO_LONG, parsePreferredName } from "@/lib/clients/identity";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { captureServerEvent } from "@/lib/analytics/server";
import {
  findPossibleDuplicateClient,
  type PossibleDuplicate,
} from "@/lib/clients/possible-duplicate";
import { dbErrorCode } from "@/lib/logging/error-class";

function nullableString(value: FormDataEntryValue | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function nullableInt(value: FormDataEntryValue | null): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : null;
}

export type ClientSaveResult = {
  ok: false;
  error: string;
  possibleDuplicates?: PossibleDuplicate[];
};

const ACTIVE_DUPLICATE_ERROR =
  "That email is already used by another active client. Use a different email or archive the duplicate client first.";
const ARCHIVED_DUPLICATE_ERROR =
  "That email belongs to an archived client. Unarchive that client or use a different email.";
const GENERIC_SAVE_ERROR = "Couldn't save the client. Please try again.";

function possibleDuplicatesMessage(duplicates: PossibleDuplicate[]): string {
  const describe = (d: PossibleDuplicate) =>
    `${d.archived ? "an archived client, " : ""}${d.clientName} (${
      d.reason === "phone" ? "same phone number" : "same name and date of birth"
    })`;
  if (duplicates.length === 1) {
    return `This may be the same person as ${describe(duplicates[0])}.`;
  }
  return `This may be the same person as one of ${duplicates.length} existing clients: ${duplicates
    .map(describe)
    .join("; ")}.`;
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

export async function createClientAction(
  formData: FormData,
): Promise<ClientSaveResult | undefined> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();

  const name = nullableString(formData.get("name"));
  if (!name) {
    return { ok: false, error: "Name is required." };
  }
  if (name.length > CLIENT_NAME_MAX) return { ok: false, error: CLIENT_NAME_TOO_LONG };

  const preferred = parsePreferredName(formData.get("preferred_name"));
  if (!preferred.ok) return { ok: false, error: preferred.error };

  const email = nullableString(formData.get("email"));

  const supabase = await createClient();

  if (email) {
    const normalized = email.trim().toLowerCase();
    if (normalized.length > 0) {
      const { data: dup, error: lookupErr } = await supabase
        .from("clients")
        .select("id, archived_at")
        .eq("studio_id", studio.id)
        .eq("normalized_email", normalized)
        .limit(1);
      if (lookupErr) {
        console.error(
          JSON.stringify({
            event: "client_create_duplicate_lookup_failed",
            code: dbErrorCode(lookupErr),
            timestamp: new Date().toISOString(),
          }),
        );
        return { ok: false, error: GENERIC_SAVE_ERROR };
      }
      if (dup && dup.length > 0) {
        const found = dup[0];
        return {
          ok: false,
          error: found.archived_at != null
            ? ARCHIVED_DUPLICATE_ERROR
            : ACTIVE_DUPLICATE_ERROR,
        };
      }
    }
  }

  const phone = nullableString(formData.get("phone"));
  const dateOfBirth = nullableString(formData.get("date_of_birth"));
  const duplicateCheck = await findPossibleDuplicateClient(supabase, studio.id, {
    name,
    phone,
    dateOfBirth,
  });
  if (duplicateCheck.kind === "unavailable") {
    console.error(
      JSON.stringify({
        event: "client_create_possible_duplicate_lookup_failed",
        code: duplicateCheck.code,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: GENERIC_SAVE_ERROR };
  }
  if (duplicateCheck.kind === "match") {
    const confirmed = new Set(formData.getAll("confirm_possible_duplicate"));
    const duplicates = duplicateCheck.duplicates;
    if (duplicates.some((d) => !confirmed.has(d.clientId))) {
      return {
        ok: false,
        error: possibleDuplicatesMessage(duplicates),
        possibleDuplicates: duplicates,
      };
    }
  }

  const { data, error } = await supabase
    .from("clients")
    .insert({
      studio_id: studio.id,
      name,
      preferred_name: preferred.value,
      pronouns: nullableString(formData.get("pronouns")),
      phone,
      email,
      address: nullableString(formData.get("address")),
      date_of_birth: dateOfBirth,
      fitzpatrick_type: nullableInt(formData.get("fitzpatrick_type")),
      allergies: nullableString(formData.get("allergies")),
      emergency_contact_name: nullableString(
        formData.get("emergency_contact_name"),
      ),
      emergency_contact_phone: nullableString(
        formData.get("emergency_contact_phone"),
      ),
      created_by: practitioner.id,
    })
    .select("id")
    .single();

  if (error || !data) {
    if (isClientDuplicateEmailDbError(error)) {
      if (email) {
        const normalized = email.trim().toLowerCase();
        const { data: winner } = await supabase
          .from("clients")
          .select("id, archived_at")
          .eq("studio_id", studio.id)
          .eq("normalized_email", normalized)
          .limit(1);
        if (winner && winner.length > 0 && winner[0].archived_at != null) {
          return { ok: false, error: ARCHIVED_DUPLICATE_ERROR };
        }
      }
      return { ok: false, error: ACTIVE_DUPLICATE_ERROR };
    }
    console.error(
      JSON.stringify({
        event: "client_create_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: GENERIC_SAVE_ERROR };
  }

  captureServerEvent({
    actor: { kind: "user", id: practitioner.id },
    event: "client_created",
    properties: { studio_id: studio.id },
  });

  revalidatePath("/clients");
  revalidatePath("/dashboard");
  redirect(`/clients/${data.id}`);
}
