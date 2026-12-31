"use server";

import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPortalSession } from "@/lib/portal/session";
import { portalPageOwner } from "@/lib/portal/page-owner";
import { PORTAL_PAGE_CHANGED } from "@/lib/portal/page-changed";
import { hashFingerprint } from "@/lib/portal/tokens";
import { recordConsentSignature } from "@/lib/consent/sign-consent-form";
import { refreshActiveCardAuthorizationPointersForSignature } from "@/lib/payment-methods/refresh-card-authorization-pointer";

export type SignConsentFormResult =
  | { ok: true; signatureId: string }
  | { ok: false; error: string };

function clientIpFromHeaders(h: Headers): string | null {
  const forwarded = h.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = h.get("x-real-ip");
  if (realIp) return realIp.trim();
  return null;
}

export async function signConsentFormAction(
  formData: FormData,
): Promise<SignConsentFormResult> {
  const templateId = (formData.get("template_id") ?? "").toString().trim();
  const signatureNameRaw = (formData.get("signature_name") ?? "")
    .toString()
    .trim();
  const agreed = (formData.get("agreed") ?? "").toString().trim();
  const responseRaw = (formData.get("response") ?? "").toString().trim();
  const renderedTemplateHash = (formData.get("rendered_template_hash") ?? "")
    .toString()
    .trim();
  const renderedFormType = (formData.get("rendered_form_type") ?? "")
    .toString()
    .trim();

  const session = await getCurrentPortalSession();
  if (!session) {
    return { ok: false, error: "Your portal session has expired." };
  }
  // Security: a page rendered for another client, or for nobody known, never signs for this one.
  if (formData.get("page_owner") !== portalPageOwner(session)) {
    return { ok: false, error: PORTAL_PAGE_CHANGED };
  }

  const hdrs = await headers();

  const result = await recordConsentSignature({
    admin: createAdminClient(),
    identity: { studioId: session.studioId, clientId: session.clientId },
    interaction: {
      templateId,
      typedName: signatureNameRaw,
      agreed: agreed === "true",
      response: responseRaw.length > 0 ? responseRaw : null,
      renderedTemplateHash,
      renderedFormType,
    },
    ipHash: hashFingerprint(clientIpFromHeaders(hdrs)),
    userAgentHash: hashFingerprint(hdrs.get("user-agent")),
  });

  if (!result.ok) {
    return { ok: false, error: result.error };
  }

  if (result.formType === "card_authorization") {
    const refresh = await refreshActiveCardAuthorizationPointersForSignature({
      studioId: session.studioId,
      clientId: session.clientId,
      signatureId: result.signatureId,
    });
    if (!refresh.ok) {
      console.error(
        JSON.stringify({
          event: "consent_sign_pointer_refresh_failed",
          templateId: result.templateId,
          signatureId: result.signatureId,
          reason: refresh.reason,
          timestamp: new Date().toISOString(),
        }),
      );
    }
  }

  return { ok: true, signatureId: result.signatureId };
}
