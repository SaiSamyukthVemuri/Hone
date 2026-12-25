"use server";

import { getRequiredAppOrigin } from "@/lib/app-origin";
import { sendEmailSafely } from "@/lib/email/send-appointment";
import { resolveReplyTo, studioClientContactEmail } from "@/lib/email/studio-identity";
import { appointmentEmailAddress } from "@/lib/booking/studio-location";
import { renderPreview, PREVIEW_SOURCES, studioPostcareFacts, type PreviewSource } from "@/lib/email/render/preview";
import { isTemplateKey, type TemplateKey } from "@/lib/email/render/registry";
import { parseBranding, parseTemplateContent } from "@/lib/email/render/parse";
import { loadStudioBranding, logoPublicUrl } from "@/lib/email/templates-store";
import { emailTestMode, maskRecipient, qaSamplesEnabled } from "@/lib/email/render/test-send";
import { DESIGN_KEYS, type DesignKey } from "@/lib/email/render/types";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

export type SendTestResult =
  | { ok: true; sentTo: string; captured?: { from: string; subject: string; html: string; text: string } }
  | { ok: false; reason: "not_owner" | "invalid" | "test_sending_off" | "recipient_not_allowed" | "send_failed" };

// Constraint: these real sends carry no reply address, so their test send carries none either.
const SENT_WITHOUT_REPLY_TO: ReadonlySet<TemplateKey> = new Set(["intake_reminder", "intake_request", "waitlist_invitation"]);

function assetOrigin(origin: string): string | null {
  return origin.startsWith("https://") ? origin : null;
}

export async function sendTestEmailAction(input: {
  templateKey: string;
  designKey: string;
  source: string;
  recipientIndex: number;
  content?: unknown;
  branding?: unknown;
}): Promise<SendTestResult> {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, reason: "not_owner" };
  if (!isTemplateKey(input.templateKey)) return { ok: false, reason: "invalid" };
  if (!(DESIGN_KEYS as readonly string[]).includes(input.designKey)) return { ok: false, reason: "invalid" };
  if (!(PREVIEW_SOURCES as readonly string[]).includes(input.source)) return { ok: false, reason: "invalid" };
  const content = input.content === undefined ? undefined : parseTemplateContent(input.content, input.templateKey);
  const branding = input.branding === undefined ? undefined : parseBranding(input.branding);
  if (content === null || branding === null) return { ok: false, reason: "invalid" };

  const origin = getRequiredAppOrigin();
  if (input.source !== "studio" && !qaSamplesEnabled(origin, process.env)) return { ok: false, reason: "invalid" };
  const mode = emailTestMode(origin, process.env);
  if (mode.kind === "off") return { ok: false, reason: "test_sending_off" };
  const to = Number.isInteger(input.recipientIndex) ? mode.recipients[input.recipientIndex] : undefined;
  if (!to) return { ok: false, reason: "recipient_not_allowed" };

  let logoUrl: string | null = null;
  if (branding) {
    try {
      logoUrl = logoPublicUrl((await loadStudioBranding(studio.id)).logoPath);
    } catch {
      return { ok: false, reason: "send_failed" };
    }
  }
  let email;
  try {
    email = renderPreview({
      templateKey: input.templateKey,
      designKey: input.designKey as DesignKey,
      source: input.source as PreviewSource,
      studio: {
        name: studio.name,
        timezone: studio.timezone,
        address: appointmentEmailAddress(studio),
        contactEmail: studioClientContactEmail(studio),
        treatmentTime: studio.show_treatment_time_to_clients === true,
        postcare: studioPostcareFacts(studio),
      },
      test: true,
      assetOrigin: assetOrigin(origin),
      content,
      branding,
      logoUrl,
    });
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (mode.kind === "capture") {
    return { ok: true, sentTo: maskRecipient(to), captured: { from: email.senderName, subject: email.subject, html: email.html, text: email.text } };
  }
  const sent = await sendEmailSafely({
    studioIdentity: {
      displayName: email.senderName,
      replyTo: input.source === "studio" && !SENT_WITHOUT_REPLY_TO.has(input.templateKey) ? resolveReplyTo(studioClientContactEmail(studio)) : null,
    },
    to,
    subject: email.subject,
    html: email.html,
    text: email.text,
  });
  if (!sent.ok) {
    console.error(JSON.stringify({ event: "email_template_test_send_failed", error: sent.error }));
    return { ok: false, reason: "send_failed" };
  }
  return { ok: true, sentTo: maskRecipient(to) };
}
