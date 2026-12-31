import "server-only";
import { createHash } from "node:crypto";
import type { PickerResume } from "@/lib/sms/sender-picker-copy";
import { SETUP_CONSENT, type SetupPath } from "@/lib/sms/setup-consent";

// Security: a change detector only. The session supplies the current owner and studio on every submission.
export function setupAgreement(studioId: string, ownerId: string, path: SetupPath, resume: PickerResume | null = null) {
  return createHash("sha256").update(JSON.stringify([
    "own-number", studioId, ownerId, path, SETUP_CONSENT[path].version,
    resume?.method ?? null, resume?.phoneNumber ?? null,
  ])).digest("hex");
}

export function shownAgreement(form: FormData, studioId: string, ownerId: string, path: SetupPath, resume: PickerResume | null) {
  const versions = form.getAll("consentVersion");
  const proofs = form.getAll("setupAgreement");
  return versions.length === 1 && versions[0] === SETUP_CONSENT[path].version &&
    proofs.length === 1 && proofs[0] === setupAgreement(studioId, ownerId, path, resume);
}
