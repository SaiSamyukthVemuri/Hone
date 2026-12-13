"use server";

import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { requirePortalSessionForAction } from "@/lib/portal/session";
import { hashFingerprint } from "@/lib/portal/tokens";
import { recordConsentSignature } from "@/lib/consent/sign-consent-form";
import { loadOpenHold } from "@/lib/booking/holds";
import { loadPendingBookingSteps } from "@/lib/booking/required-steps";

export type SignBookingFormsResult = { ok: true } | { ok: false; error: string };

const EXPIRED = "Your session has ended. Please sign in again to finish booking.";
const CHANGED = "Your forms changed while you were signing. Please review them again.";

function clientIp(h: Headers): string | null {
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || h.get("x-real-ip")?.trim() || null;
}

export async function signBookingFormsAction(formData: FormData): Promise<SignBookingFormsResult> {
  const access = await requirePortalSessionForAction(EXPIRED);
  if (!access.ok) return { ok: false, error: access.error };
  const { studioId, clientId } = access.session;

  const holdId = (formData.get("holdId") ?? "").toString().trim();
  const typedName = (formData.get("signature_name") ?? "").toString().trim();
  if (formData.get("policy_accepted") !== "true" || formData.get("accuracy_confirmed") !== "true") {
    return { ok: false, error: "Please check each box before signing." };
  }

  const admin = createAdminClient();
  const held = await loadOpenHold(admin, { studioId, clientId, holdId });
  if (!held.ok) return { ok: false, error: "We couldn't check your reserved time. Please try again." };
  if (!held.hold) return { ok: false, error: "Your reserved time has ended. Please choose a time again." };

  const steps = await loadPendingBookingSteps(studioId, clientId);
  if (!steps.ok) return { ok: false, error: "We couldn't load your forms. Please try again." };
  if (steps.steps.intake) return { ok: false, error: "Please finish your intake first." };

  const offered = new Map(
    formData.getAll("template").map((v) => {
      const [id, hash] = v.toString().split(":");
      return [id ?? "", hash ?? ""] as const;
    }),
  );
  const owed = steps.steps.consents;
  if (owed.length !== offered.size || owed.some((t) => offered.get(t.id) !== t.templateHash)) {
    return { ok: false, error: CHANGED };
  }

  const hdrs = await headers();
  for (const template of owed) {
    const signed = await recordConsentSignature({
      admin,
      identity: { studioId, clientId },
      interaction: {
        templateId: template.id,
        typedName,
        agreed: formData.get(`agree_${template.id}`) === "true",
        response: null,
        renderedTemplateHash: template.templateHash,
        renderedFormType: template.form_type,
      },
      ipHash: hashFingerprint(clientIp(hdrs)),
      userAgentHash: hashFingerprint(hdrs.get("user-agent")),
    });
    if (!signed.ok) return { ok: false, error: signed.error };
  }
  return { ok: true };
}
