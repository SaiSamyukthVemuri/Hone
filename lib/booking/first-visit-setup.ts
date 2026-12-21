import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { buildConsentTemplateSnapshot } from "@/lib/consent/template-snapshot";
import { dbErrorCode } from "@/lib/logging/error-class";
import { buildPolicySnapshot } from "@/lib/booking/policy-acknowledgement";
import { effectiveBookingRequirement, type BookingConsentTemplate } from "@/lib/booking/required-steps-rules";
import {
  parseBookingCardPolicy,
  parseBookingIntakePolicy,
  type BookingCardPolicy,
  type BookingIntakePolicy,
} from "@/lib/booking/card-slot-contract";

export type FirstVisitConsent = Pick<BookingConsentTemplate, "id" | "title" | "body" | "form_type" | "templateHash">;

export type FirstVisitSetup = {
  cardConnection?: { stripeAccountId: string; publishableKey: string };
  consents: FirstVisitConsent[];
  cardAuthorization: FirstVisitConsent | null;
  cardPolicy: BookingCardPolicy;
  intakePolicy: BookingIntakePolicy;
  policyText: string | null;
  policyHash?: string;
};

type TemplateRow = Omit<BookingConsentTemplate, "templateHash">;

export function firstVisitSetupFrom(
  templates: readonly TemplateRow[],
  studio: { booking_card_policy?: unknown; booking_intake_policy?: unknown; cancellation_policy_text?: string | null; no_show_policy_text?: string | null },
): FirstVisitSetup {
  const hashed = templates.map((t) => ({
    id: t.id,
    title: t.title,
    body: t.body,
    form_type: t.form_type,
    booking_requirement: t.booking_requirement ?? null,
    templateHash: buildConsentTemplateSnapshot({ title: t.title, body: t.body, version: t.version }).templateHash,
  }));
  const strip = ({ id, title, body, form_type, templateHash }: (typeof hashed)[number]): FirstVisitConsent => ({ id, title, body, form_type, templateHash });
  const card = hashed.filter((t) => t.form_type === "card_authorization").at(-1) ?? null;
  const cardPolicy = parseBookingCardPolicy(studio.booking_card_policy);
  const policyText = [studio.cancellation_policy_text, studio.no_show_policy_text].map((t) => (t ?? "").trim()).filter(Boolean).join("\n\n");
  return {
    consents: hashed.filter((t) => effectiveBookingRequirement(t) === "before_booking").map(strip),
    cardAuthorization: cardPolicy === "disabled" || !card ? null : strip(card),
    cardPolicy,
    intakePolicy: parseBookingIntakePolicy(studio.booking_intake_policy),
    policyText: policyText || null,
    ...(policyText
      ? { policyHash: buildPolicySnapshot({ cancellationPolicyText: studio.cancellation_policy_text, noShowPolicyText: studio.no_show_policy_text }).policySnapshotHash }
      : {}),
  };
}

export async function loadFirstVisitSetup(studioId: string): Promise<FirstVisitSetup | null> {
  const admin = createAdminClient();
  const [templates, studio] = await Promise.all([
    admin
      .from("consent_form_templates")
      .select("id, title, description, body, form_type, version, booking_requirement")
      .eq("studio_id", studioId)
      .eq("is_live", true)
      .eq("status", "active")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true }),
    admin
      .from("studios")
      .select("booking_card_policy, booking_intake_policy, cancellation_policy_text, no_show_policy_text")
      .eq("id", studioId)
      .maybeSingle(),
  ]);
  if (templates.error || studio.error || !studio.data) {
    console.error(JSON.stringify({
      event: "first_visit_setup_read_failed",
      code: dbErrorCode(templates.error ?? studio.error),
      timestamp: new Date().toISOString(),
    }));
    return null;
  }
  return firstVisitSetupFrom((templates.data ?? []) as TemplateRow[], studio.data);
}
