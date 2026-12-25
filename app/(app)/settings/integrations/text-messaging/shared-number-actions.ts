"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { limitTokenRoute } from "@/lib/rate-limit/public";
import type { SetupFieldErrors } from "@/lib/sms/sender-picker-copy";
import { requestSharedNumber, type SharedNumberRequestResult } from "@/lib/sms/shared-number-setup";
import { parseHelpContact, parseSmsDisplayName, SMS_DISPLAY_NAME_MAX } from "@/lib/sms/sms-identity";
import { sharedNumberRequestsOpen } from "@/lib/sms/setup-availability";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

export type SharedNumberActionState = {
  ok: boolean;
  message: string | null;
  fieldErrors?: SetupFieldErrors;
};

const PAGE = "/settings/integrations/text-messaging";

const ANSWER: Record<SharedNumberRequestResult, SharedNumberActionState> = {
  requested: { ok: true, message: "Your request is with Hone. Texts start once Hone approves it." },
  already_requested: { ok: true, message: "Your request is already with Hone. Texts start once Hone approves it." },
  already_approved: { ok: true, message: "Hone has already approved your studio for the shared number." },
  not_owner: { ok: false, message: "Only the studio owner can ask to use Hone's shared number." },
  not_canadian: { ok: false, message: "Hone's shared number is for Canadian studios. Confirm your studio's country first. Nothing was sent." },
  has_own_number: { ok: false, message: "Your studio already texts from its own number, so it does not need the shared one." },
  not_accepted: { ok: false, message: "Tick both boxes to continue. Nothing was sent." },
  invalid_input: { ok: false, message: "Check the name and support contact, then try again. Nothing was sent." },
  not_available: { ok: false, message: "The shared number is not available to request yet. Nothing was sent." },
  failed: { ok: false, message: "Your request could not be saved. Try again." },
};

const NOT_OPEN: SharedNumberActionState = { ok: false, message: "Text setup isn't open for your studio yet. Nothing was sent." };

const field = (form: FormData, key: string): string => {
  const value = form.get(key);
  return typeof value === "string" ? value : "";
};
const ticked = (form: FormData, key: string): boolean => ["yes", "on"].includes(field(form, key));

export async function requestSharedNumberAction(_prev: SharedNumberActionState, form: FormData): Promise<SharedNumberActionState> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.user_id) return ANSWER.not_owner;
  if (!sharedNumberRequestsOpen({ studioId: studio.id, studioCreatedAt: studio.created_at })) return NOT_OPEN;

  const name = parseSmsDisplayName(field(form, "smsDisplayName"));
  const contact = parseHelpContact(field(form, "helpContact"));
  const accepted = { sharedNumber: ticked(form, "consentSharedNumber"), clientsOptIn: ticked(form, "consentClientsOptIn") };
  if (!name.ok || !contact.ok || !accepted.sharedNumber || !accepted.clientsOptIn) {
    return {
      ok: false,
      message: "Your request was not sent. Check the details below.",
      fieldErrors: {
        ...(name.ok ? {} : { smsDisplayName: `Enter a studio name of up to ${SMS_DISPLAY_NAME_MAX} characters.` }),
        ...(contact.ok ? {} : { helpContact: "Enter an email address or phone number clients can use for help." }),
        ...(accepted.clientsOptIn ? {} : { consentClientsOptIn: "Tick this box to continue." }),
        ...(accepted.sharedNumber ? {} : { consentSharedNumber: "Tick this box to continue." }),
      },
    };
  }
  if (!(await limitTokenRoute({ routeClass: "sms_number_submit", token: studio.id, headers: await headers() })).allowed) {
    return { ok: false, message: "Too many tries for now. Wait a few minutes, then try again. Nothing was sent." };
  }

  const result = await requestSharedNumber(createAdminClient(), {
    studioId: studio.id,
    ownerUserId: practitioner.user_id,
    displayName: name.value,
    helpContact: contact.value,
    acceptedSharedNumber: accepted.sharedNumber,
    acceptedClientsOptIn: accepted.clientsOptIn,
  });
  if (result === "requested") {
    await recordOpsAlert({
      severity: "warning",
      event: "sms_shared_number_requested",
      message: "A studio asked to text from Hone's shared Canadian number and is waiting for Hone's answer. Review it, then approve or decline it.",
      studioId: null,
      route: "settings/integrations/text-messaging",
      safeDetails: { studio_id: studio.id },
    });
  }
  revalidatePath(PAGE);
  return ANSWER[result];
}
