import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";

// Whether the platform has switched Front Desk ON for any of a signed-in receptionist's OWN studios. The /no-access page uses it, through
// receptionistRefusal (lib/desk/entry.ts), to tell a receptionist refused for want of a seat ("No receptionist seats are available…") from one
// whose studio has Front Desk off. A receptionist's session cannot read the switch: platform_rollouts has no client grant and
// platform_rollout_enabled_for is service_role only (0362). So this is a service-role read, scoped like this:
//   - the studio ids come ONLY from the caller's own receptionist rows, read through row security by receptionistRefusal: never from a URL, a
//     cookie or a form;
//   - one read per studio, answering one boolean; nothing else is returned (no name, no count, no other studio);
//   - a failed or malformed read is null, and the page keeps the "Front Desk is off" words it showed before.

export const FRONT_DESK_ROLLOUT_KEY = "front_desk";

/** True when Front Desk is on for at least one of `ownStudioIds`; false when off for all; null when a read fails. No ids: false, no read. */
export async function frontDeskSwitchOnForAny(ownStudioIds: readonly string[]): Promise<boolean | null> {
  if (ownStudioIds.length === 0) return false;
  try {
    const admin = createAdminClient();
    for (const studioId of ownStudioIds) {
      const { data, error } = await admin.rpc("platform_rollout_enabled_for", { p_key: FRONT_DESK_ROLLOUT_KEY, p_studio: studioId });
      if (error || typeof data !== "boolean") return null;
      if (data) return true;
    }
    return false;
  } catch {
    return null;
  }
}
