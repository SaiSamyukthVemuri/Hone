import type { SupabaseClient } from "@supabase/supabase-js";

export type ClientSelfServiceSettings = {
  client_cancellation_enabled?: boolean | null;
  client_reschedule_enabled?: boolean | null;
} | null | undefined;

export function isStaffManagedClinic(settings: ClientSelfServiceSettings): boolean {
  return settings?.client_cancellation_enabled === false && settings?.client_reschedule_enabled === false;
}

export const STAFF_MANAGED_UNKNOWN = "unknown" as const;

export async function loadStaffManagedClinicChecked(
  supabase: SupabaseClient,
  studioId: string,
): Promise<boolean | typeof STAFF_MANAGED_UNKNOWN> {
  try {
    const { data, error } = await supabase
      .from("studios")
      .select("client_cancellation_enabled, client_reschedule_enabled")
      .eq("id", studioId)
      .maybeSingle();
    if (error) return STAFF_MANAGED_UNKNOWN;
    return isStaffManagedClinic(data as ClientSelfServiceSettings);
  } catch {
    return STAFF_MANAGED_UNKNOWN;
  }
}

export async function loadStaffManagedClinic(supabase: SupabaseClient, studioId: string): Promise<boolean> {
  try {
    const { data, error } = await supabase
      .from("studios")
      .select("client_cancellation_enabled, client_reschedule_enabled")
      .eq("id", studioId)
      .maybeSingle();
    if (error) return false;
    return isStaffManagedClinic(data as ClientSelfServiceSettings);
  } catch {
    return false;
  }
}
