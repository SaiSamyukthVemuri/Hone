import "server-only";

import { loadClientSelfServicePolicy } from "@/lib/booking/client-self-service-policy-store";

export type PortalAccess =
  | { allowed: true; studioName: string | null }
  | { allowed: false; studioName: string | null };

export async function studioPortalAccess(
  admin: unknown,
  studioId: string,
): Promise<PortalAccess> {
  const read = await loadClientSelfServicePolicy(admin, studioId);
  if (!read.ok) return { allowed: false, studioName: null };
  return { allowed: read.policy.portal, studioName: read.studioName };
}
