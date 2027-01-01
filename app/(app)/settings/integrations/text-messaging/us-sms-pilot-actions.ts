"use server";

import { revalidatePath } from "next/cache";
import { actionFailed, type DataResult } from "@/lib/actions/action-result";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { pilotMayAccept, readUsSmsPilot, samePilotChoices } from "@/lib/sms/us-sms-pilot";
import { US_SMS_PILOT, type PilotApplication, type PilotChoices, type PilotReceipt } from "@/lib/sms/us-sms-pilot-copy";
import { readUsTextingEntitlement } from "@/lib/sms/us-texting-entitlement";

const changed = "Reload to review this studio’s current sponsorship offer.";
const unconfirmed = "We couldn’t confirm the sponsorship change. Reload to check the receipt.";
const refused = "This sponsorship change isn’t available. Reload to check the offer or contact Hone.";

type PilotRead = Awaited<ReturnType<typeof readUsSmsPilot>>;

function confirmedReceipt(
  previous: Exclude<PilotRead, string>, saved: PilotRead, choices: PilotChoices | null,
): DataResult<PilotReceipt> {
  const { maxParts, expiresAt } = previous.receipt;
  if (typeof saved === "string" || saved.grantId !== previous.grantId || saved.receipt.maxParts !== maxParts ||
      saved.receipt.expiresAt !== expiresAt || saved.receipt.state !== (choices ? "accepted" : "revoked") ||
      !samePilotChoices(saved.receipt.choices, choices ?? previous.receipt.choices)) return actionFailed(unconfirmed);
  revalidatePath("/settings", "layout");
  return { ok: true, data: saved.receipt };
}

export async function acceptUsSmsPilot(input: PilotApplication): Promise<DataResult<PilotReceipt>> {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 5 ||
      input.agreed !== true || !US_SMS_PILOT.kinds.every(([key]) => typeof input[key] === "boolean") ||
      !US_SMS_PILOT.kinds.some(([key]) => input[key])) {
    return actionFailed("Choose at least one appointment text and accept the sponsorship terms.");
  }
  const { proof, confirmations, reminder_24h, reminder_2h } = input;
  if (typeof proof !== "string" || !/^[0-9a-f]{64}$/.test(proof)) return actionFailed(changed);
  const identity = await getCurrentPractitionerWithStudio().catch((error: unknown) => {
    if (error instanceof IdentityRefusalError) return null;
    throw error;
  });
  if (!identity) return actionFailed(changed);
  const { practitioner, studio } = identity;
  if (practitioner.role !== "owner" || practitioner.active !== true || practitioner.studio_id !== studio.id ||
      !practitioner.user_id) return actionFailed(changed);
  const owner = practitioner.user_id;
  try {
    const admin = createAdminClient();
    const previous = await readUsSmsPilot(admin, studio.id, owner);
    if (previous === "unreadable") return actionFailed(unconfirmed);
    if (previous === "unavailable" || proof !== previous.receipt.proof) return actionFailed(changed);
    if (previous.receipt.state !== "offered") return actionFailed(changed);
    if (!pilotMayAccept(await readUsTextingEntitlement(admin, studio.id, "setup", owner))) return actionFailed(refused);
    const { data, error } = await admin.rpc("accept_us_sms_pilot", {
      p_studio_id: studio.id, p_owner_user_id: owner, p_grant_id: previous.grantId,
      p_terms_version: US_SMS_PILOT.version, p_confirmations: confirmations,
      p_reminder_24h: reminder_24h, p_reminder_2h: reminder_2h,
    });
    if (error || (data !== "accepted" && data !== "already_accepted")) {
      return actionFailed(!error && data === "denied" ? refused : unconfirmed);
    }
    const saved = await readUsSmsPilot(admin, studio.id, owner);
    return confirmedReceipt(previous, saved, { confirmations, reminder_24h, reminder_2h });
  } catch {
    return actionFailed(unconfirmed);
  }
}

export async function withdrawUsSmsPilot(proof: string): Promise<DataResult<PilotReceipt>> {
  if (typeof proof !== "string" || !/^[0-9a-f]{64}$/.test(proof)) return actionFailed(changed);
  const identity = await getCurrentPractitionerWithStudio().catch((error: unknown) => {
    if (error instanceof IdentityRefusalError) return null;
    throw error;
  });
  if (!identity) return actionFailed(changed);
  const { practitioner, studio } = identity;
  if (practitioner.role !== "owner" || practitioner.active !== true || practitioner.studio_id !== studio.id ||
      !practitioner.user_id) return actionFailed(changed);
  const owner = practitioner.user_id;
  try {
    const admin = createAdminClient();
    const previous = await readUsSmsPilot(admin, studio.id, owner);
    if (previous === "unreadable") return actionFailed(unconfirmed);
    if (previous === "unavailable" || proof !== previous.receipt.proof) return actionFailed(changed);
    const { state } = previous.receipt;
    if (state !== "offered" && state !== "accepted") return actionFailed(changed);
    const { data, error } = await admin.rpc("withdraw_us_sms_pilot", {
      p_studio_id: studio.id, p_owner_user_id: owner, p_grant_id: previous.grantId,
    });
    if (error || data !== "revoked") return actionFailed(!error && data === "denied" ? refused : unconfirmed);
    const saved = await readUsSmsPilot(admin, studio.id, owner);
    return confirmedReceipt(previous, saved, null);
  } catch {
    return actionFailed(unconfirmed);
  }
}
