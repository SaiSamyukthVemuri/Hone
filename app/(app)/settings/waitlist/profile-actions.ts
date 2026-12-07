"use server";

import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import { revalidatePath } from "next/cache";

import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { studioLocalDateInstant } from "@/lib/waitlist/studio-local-date";
import { isAvailabilityPreference } from "@/lib/waitlist/join-profile";
import { failureCode } from "@/lib/logging/error-class";

export type WaitlistProfileActionResult = { ok: true } | { ok: false; message: string };

const AUTHORITY_REFUSALS: Readonly<Record<string, string>> = {
  not_owner: "Only the studio owner can change the waitlist.",
  not_a_member: "Only the studio owner can change the waitlist.",
};

async function resolveOwner(): Promise<
  | { ok: true; studioId: string; actorUserId: string; timezone: string | null }
  | { ok: false; message: string }
> {
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") {
      return { ok: false, message: "Only the studio owner can change the waitlist." };
    }
    const actorUserId = practitioner.user_id;
    if (!actorUserId) {
      return { ok: false, message: "Only the studio owner can change the waitlist." };
    }
    const timezone =
      typeof (studio as { timezone?: unknown }).timezone === "string"
        ? (studio as { timezone: string }).timezone
        : null;
    return { ok: true, studioId: studio.id, actorUserId, timezone };
  } catch {
    return { ok: false, message: "We couldn't confirm your studio just now. Please try again." };
  }
}

function logRefusal(event: string, studioId: string, outcome: string): void {
  console.error(
    JSON.stringify({ event, studioId, outcome, timestamp: new Date().toISOString() }),
  );
}

function refusalMessage(
  data: unknown,
  refusals: Readonly<Record<string, string>>,
  generic: string,
): string {
  const known = typeof data === "string" ? refusals[data] : undefined;
  return known ?? generic;
}

function firstResultCode(data: unknown): string | null {
  if (!Array.isArray(data) || data.length === 0) return null;
  const row = data[0] as { result?: unknown };
  return typeof row?.result === "string" ? row.result : null;
}

function requiredText(formData: FormData, field: string): string | null {
  const raw = formData.get(field);
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function optionalText(formData: FormData, field: string): string | null {
  return requiredText(formData, field);
}

const AVAILABILITY_SUCCESS = new Set(["stated", "changed", "confirmed"]);

const AVAILABILITY_REFUSALS: Readonly<Record<string, string>> = {
  entry_not_found: "That person is no longer on this studio's waitlist.",
  entry_closed: "Availability can only be recorded while someone is still on the waitlist.",
  ...AUTHORITY_REFUSALS,
};

export async function setWaitlistAvailabilityAction(
  formData: FormData,
): Promise<WaitlistProfileActionResult> {
  const owner = await resolveOwner();
  if (!owner.ok) return owner;

  const entryId = requiredText(formData, "entry_id");
  if (!entryId) return { ok: false, message: "Missing waitlist entry." };

  const preference = requiredText(formData, "preference");
  if (!preference || !isAvailabilityPreference(preference)) {
    return { ok: false, message: "Choose weekdays, weekends, or both." };
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("set_waitlist_entry_availability", {
    p_studio_id: owner.studioId,
    p_entry_id: entryId,
    p_actor_user_id: owner.actorUserId,
    p_preference: preference,
  });

  if (error || typeof data !== "string" || !AVAILABILITY_SUCCESS.has(data)) {
    const outcome = error?.code ?? (typeof data === "string" ? data : "unknown");
    logRefusal("waitlist_availability_failed", owner.studioId, outcome);
    return {
      ok: false,
      message: refusalMessage(
        data,
        AVAILABILITY_REFUSALS,
        "Could not record that availability. Please try again.",
      ),
    };
  }

  revalidatePath(WAITLIST_PATH);
  return { ok: true };
}

const CREATE_REFUSALS: Readonly<Record<string, string>> = {
  already_waiting: "Someone with that email is already waiting.",
  invalid_input: "Enter a name and an email address.",
  ...AUTHORITY_REFUSALS,
};

export async function addWaitlistEntryAction(
  formData: FormData,
): Promise<WaitlistProfileActionResult> {
  const owner = await resolveOwner();
  if (!owner.ok) return owner;

  const name = requiredText(formData, "name");
  const email = requiredText(formData, "email");
  if (!name || !email) return { ok: false, message: "Enter a name and an email address." };

  const preference = optionalText(formData, "preference");
  if (preference !== null && !isAvailabilityPreference(preference)) {
    return { ok: false, message: "Choose weekdays, weekends, or both." };
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("create_practitioner_waitlist_entry", {
    p_studio_id: owner.studioId,
    p_actor_user_id: owner.actorUserId,
    p_name: name,
    p_email: email,
    p_phone: optionalText(formData, "phone"),
    p_preference: preference,
  });

  const code = firstResultCode(data);
  if (error || code !== "created") {
    logRefusal("waitlist_manual_entry_failed", owner.studioId, failureCode(error, code));
    return {
      ok: false,
      message: refusalMessage(
        code,
        CREATE_REFUSALS,
        "Could not add that person to the waitlist. Please try again.",
      ),
    };
  }

  revalidatePath(WAITLIST_PATH);
  return { ok: true };
}

const IMPORT_PROVENANCES = ["operator_supplied", "unknown"] as const;
type ImportProvenance = (typeof IMPORT_PROVENANCES)[number];

function isImportProvenance(value: string): value is ImportProvenance {
  return (IMPORT_PROVENANCES as readonly string[]).includes(value);
}

const IMPORT_REFUSALS: Readonly<Record<string, string>> = {
  already_waiting: "Someone with that email is already waiting.",
  invalid_input: "Enter a name and an email address.",
  invalid_provenance: "Choose whether you have a join date for this person.",
  joined_at_required: "Enter the date this person joined, or choose that it is unknown.",
  joined_at_in_future: "A join date cannot be in the future.",
  ...AUTHORITY_REFUSALS,
};

export async function importLegacyWaitlistEntryAction(
  formData: FormData,
): Promise<WaitlistProfileActionResult> {
  const owner = await resolveOwner();
  if (!owner.ok) return owner;

  const name = requiredText(formData, "name");
  const email = requiredText(formData, "email");
  if (!name || !email) return { ok: false, message: "Enter a name and an email address." };

  const provenance = requiredText(formData, "provenance");
  if (!provenance || !isImportProvenance(provenance)) {
    return { ok: false, message: "Choose whether you have a join date for this person." };
  }

  let joinedAt: string | null = null;
  if (provenance === "operator_supplied") {
    const typed = requiredText(formData, "joined_at");
    if (!typed) {
      return {
        ok: false,
        message: "Enter the date this person joined, or choose that it is unknown.",
      };
    }
    joinedAt = studioLocalDateInstant(typed, owner.timezone);
    if (joinedAt === null) {
      logRefusal("waitlist_legacy_import_failed", owner.studioId, "unresolvable_local_date");
      return {
        ok: false,
        message:
          "That join date could not be read in your studio's time zone. Check the date, and that your studio time zone is set.",
      };
    }
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("import_legacy_waitlist_entry", {
    p_studio_id: owner.studioId,
    p_actor_user_id: owner.actorUserId,
    p_name: name,
    p_email: email,
    p_joined_at: joinedAt,
    p_provenance: provenance,
    p_phone: optionalText(formData, "phone"),
  });

  const code = firstResultCode(data);
  if (error || code !== "imported") {
    logRefusal("waitlist_legacy_import_failed", owner.studioId, failureCode(error, code));
    return {
      ok: false,
      message: refusalMessage(
        code,
        IMPORT_REFUSALS,
        "Could not add that person from your records. Please try again.",
      ),
    };
  }

  revalidatePath(WAITLIST_PATH);
  return { ok: true };
}

export async function setWaitlistAvailabilityFormAction(
  _prev: WaitlistProfileActionResult | null,
  formData: FormData,
): Promise<WaitlistProfileActionResult> {
  return setWaitlistAvailabilityAction(formData);
}

export async function addWaitlistEntryFormAction(
  _prev: WaitlistProfileActionResult | null,
  formData: FormData,
): Promise<WaitlistProfileActionResult> {
  return addWaitlistEntryAction(formData);
}

export async function importLegacyWaitlistEntryFormAction(
  _prev: WaitlistProfileActionResult | null,
  formData: FormData,
): Promise<WaitlistProfileActionResult> {
  return importLegacyWaitlistEntryAction(formData);
}
