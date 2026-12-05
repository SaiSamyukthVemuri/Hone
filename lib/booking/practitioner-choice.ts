import type { SupabaseClient } from "@supabase/supabase-js";
import { isEmailShapedName } from "@/lib/email/client-facing-practitioner-name";

// HON-48. The public "choose a practitioner" step.
//
// The database is the only authority on who may be offered: migration 0416's
// `public_booking_practitioner_options_for_service` returns nothing unless the
// owner switched the choice on and the studio may assign a practitioner, and it
// returns only practitioners who offer the service and have a public display
// name. It returns no email. The page and the booking action both read it, so
// what is offered and what is accepted cannot drift apart. The booking command
// re-checks the same gate under the studio lock.

export type PractitionerChoice = { id: string; name: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const PRACTITIONER_UNAVAILABLE_MESSAGE =
  "That practitioner isn't available for this service. Choose someone else or pick No preference.";

/** The booking commands' refusals of the choice itself. The visitor can fix them by choosing again. */
export const PRACTITIONER_CHOICE_REFUSALS: ReadonlySet<string> = new Set([
  "practitioner_assignment_disabled",
  "invalid_practitioner",
  "not_eligible",
]);

/** A submitted practitioner id: "" or absent is No preference; anything malformed is rejected. */
export function parseChosenPractitionerId(
  raw: FormDataEntryValue | null | undefined,
): { ok: true; id: string | null } | { ok: false } {
  if (raw === null || raw === undefined) return { ok: true, id: null };
  if (typeof raw !== "string") return { ok: false };
  const v = raw.trim();
  if (v === "") return { ok: true, id: null };
  return UUID_RE.test(v) ? { ok: true, id: v.toLowerCase() } : { ok: false };
}

/** Rows from the options function, reduced to what the page may show. Pure. */
export function toPractitionerChoices(data: unknown): PractitionerChoice[] {
  if (!Array.isArray(data)) return [];
  const out: PractitionerChoice[] = [];
  for (const row of data) {
    const r = row as { practitioner_id?: unknown; public_name?: unknown };
    if (typeof r.practitioner_id !== "string" || typeof r.public_name !== "string") continue;
    const name = r.public_name.trim();
    if (name === "") continue;
    // Sign-up seeds display_name from the sign-in email. An address is not a public name: hide the
    // practitioner here (No preference still reaches them) rather than show a fallback label.
    if (isEmailShapedName(name)) continue;
    out.push({ id: r.practitioner_id.toLowerCase(), name });
  }
  return out;
}

/**
 * The practitioners a visitor may choose for a service. A failed read offers
 * nobody: the choice is an addition to booking, never a reason to block it, and
 * "No preference" keeps working.
 */
export async function loadPractitionerChoices(
  admin: SupabaseClient,
  studioId: string,
  serviceId: string,
): Promise<PractitionerChoice[]> {
  const { data, error } = await admin.rpc("public_booking_practitioner_options_for_service", {
    p_studio_id: studioId,
    p_service_id: serviceId,
  });
  if (error) return [];
  return toPractitionerChoices(data);
}
