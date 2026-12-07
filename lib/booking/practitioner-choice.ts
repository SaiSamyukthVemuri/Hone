import type { SupabaseClient } from "@supabase/supabase-js";
import { isEmailShapedName } from "@/lib/email/client-facing-practitioner-name";

export type PractitionerChoice = { id: string; name: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const PRACTITIONER_UNAVAILABLE_MESSAGE =
  "That practitioner isn't available for this service. Choose someone else or pick No preference.";

export const PRACTITIONER_CHOICE_REFUSALS: ReadonlySet<string> = new Set([
  "practitioner_assignment_disabled",
  "invalid_practitioner",
  "not_eligible",
]);

export function parseChosenPractitionerId(
  raw: FormDataEntryValue | null | undefined,
): { ok: true; id: string | null } | { ok: false } {
  if (raw === null || raw === undefined) return { ok: true, id: null };
  if (typeof raw !== "string") return { ok: false };
  const v = raw.trim();
  if (v === "") return { ok: true, id: null };
  return UUID_RE.test(v) ? { ok: true, id: v.toLowerCase() } : { ok: false };
}

export function toPractitionerChoices(data: unknown): PractitionerChoice[] {
  if (!Array.isArray(data)) return [];
  const out: PractitionerChoice[] = [];
  for (const row of data) {
    const r = row as { practitioner_id?: unknown; public_name?: unknown };
    if (typeof r.practitioner_id !== "string" || typeof r.public_name !== "string") continue;
    const name = r.public_name.trim();
    if (name === "") continue;
    if (isEmailShapedName(name)) continue;
    out.push({ id: r.practitioner_id.toLowerCase(), name });
  }
  return out;
}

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
