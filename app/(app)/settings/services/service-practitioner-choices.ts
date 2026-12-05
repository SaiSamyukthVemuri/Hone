import { createClient } from "@/lib/supabase/server";
import { dbErrorCode } from "@/lib/logging/error-class";
import type { ServicePractitionerOption } from "./ServicePractitionersForm";

// HON-48 A1. The Services settings data for "who offers this service": the
// studio's ACTIVE practitioners and, per service, who is eligible today. Read
// through the signed-in client (service_practitioners is member-readable, 0134).
// A failed read returns null and the section is left out rather than shown
// with every box unticked, which would read as "nobody offers this".

export type ServicePractitionerChoices = {
  practitioners: ServicePractitionerOption[];
  eligibleByService: Record<string, string[]>;
};

export async function loadServicePractitionerChoices(studioId: string): Promise<ServicePractitionerChoices | null> {
  const supabase = await createClient();
  const [roster, rows] = await Promise.all([
    supabase.from("practitioners").select("id, display_name, email, role").eq("studio_id", studioId).eq("active", true),
    supabase.from("service_practitioners").select("service_id, practitioner_id").eq("studio_id", studioId),
  ]);
  if (roster.error || rows.error) {
    console.error(JSON.stringify({
      event: "service_practitioners_choices_read_failed",
      code: dbErrorCode(roster.error ?? rows.error),
      timestamp: new Date().toISOString(),
    }));
    return null;
  }
  const practitioners = ((roster.data ?? []) as Array<{ id: string; display_name: string | null; email: string | null; role: string }>)
    .map((p) => ({ id: p.id, name: p.display_name?.trim() || p.email || "Practitioner", owner: p.role === "owner" }))
    .sort((a, b) => Number(b.owner) - Number(a.owner) || a.name.localeCompare(b.name));
  const eligibleByService: Record<string, string[]> = {};
  for (const r of (rows.data ?? []) as Array<{ service_id: string; practitioner_id: string }>) {
    (eligibleByService[r.service_id] ??= []).push(r.practitioner_id);
  }
  return { practitioners, eligibleByService };
}
