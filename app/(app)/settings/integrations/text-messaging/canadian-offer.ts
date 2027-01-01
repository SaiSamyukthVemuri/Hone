import "server-only";
import { createHash } from "node:crypto";
import type { CanadianEnrollment } from "@/lib/sms/canadian-enrollment";
import { CANADIAN_ENROLLMENT, CANADIAN_OPENING } from "@/lib/sms/canadian-enrollment-copy";
import type { Studio } from "@/lib/types/database";

const labels = [
  ["send_confirmation_sms", "Booking confirmations"],
  ["send_24h_sms_reminders", "24-hour reminders"],
  ["send_2h_sms_reminders", "2-hour reminders"],
  ["send_waitlist_invitation_sms", "Waitlist notifications"],
] as const;

export type CanadianOffer = { proof: string; managed: boolean; selected: string[] };

// Security: the page and action compare the offer. Only the current session supplies identity.
export function canadianOffer(studio: Pick<Studio, "id" | typeof labels[number][0]>, owner: string, policy: CanadianEnrollment): CanadianOffer {
  const managed = policy.mode !== "legacy";
  const terms = managed ? CANADIAN_ENROLLMENT : CANADIAN_OPENING;
  const selected = labels.filter(([key]) => studio[key] === true).map(([, label]) => label);
  const proof = createHash("sha256").update(JSON.stringify([
    "canadian-texts", studio.id, owner, policy.mode, policy.revision, terms.version, terms.lines, terms.agreement, selected,
  ])).digest("hex");
  return { proof, managed, selected };
}
