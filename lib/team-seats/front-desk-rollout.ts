import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";

// Whether the Team page should OFFER a receptionist invitation. It reads the same switch the database's pending-invitation guard reads
// (platform_rollout_enabled_for('front_desk', studio)), for the studio the caller resolved from the signed-in owner. The database stays the
// authority: this read only decides what to offer, so it FAILS OPEN. A failed or unexpected read is "unknown", which still offers the role,
// and the server action then reports the database's own refusal in plain words. Read per request, never cached.

export const FRONT_DESK_ROLLOUT_KEY = "front_desk";

export async function readReceptionistInvites(studioId: string): Promise<"available" | "off" | "unknown"> {
  try {
    const { data, error } = await createAdminClient().rpc("platform_rollout_enabled_for", { p_key: FRONT_DESK_ROLLOUT_KEY, p_studio: studioId });
    if (error || typeof data !== "boolean") return "unknown";
    return data ? "available" : "off";
  } catch {
    return "unknown";
  }
}
