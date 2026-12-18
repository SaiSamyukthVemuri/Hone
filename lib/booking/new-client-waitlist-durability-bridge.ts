import "server-only";
import {
  type NewClientAdmission,
  newClientAdmissionIsCutOver,
} from "@/lib/booking/new-client-admission";
import { isNewClientWaitlistDurableEnabled } from "@/lib/booking/new-client-waitlist";

export function newClientWaitlistCommitIsDurable(
  admission: NewClientAdmission,
  studioSlug: string | null | undefined,
): boolean {
  if (!admission.ok || admission.mode !== "waitlist") return false;

  if (newClientAdmissionIsCutOver(admission)) return true;

  return isNewClientWaitlistDurableEnabled(studioSlug);
}
