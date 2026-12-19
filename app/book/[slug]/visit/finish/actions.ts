"use server";

import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { requireBookingAccessForAction } from "@/lib/booking/booking-access";
import { hashFingerprint } from "@/lib/portal/tokens";
import { recordConsentSignature } from "@/lib/consent/sign-consent-form";
import { loadOpenHold } from "@/lib/booking/holds";
import { loadPendingBookingSteps } from "@/lib/booking/required-steps";
import { finishBooking } from "@/lib/booking/finish-booking";
import { MARKETING_CONSENT_FIELD } from "@/lib/booking/marketing-consent";
import { verifyIntakeToken } from "@/lib/intake/tokens";
import { INTAKE_CONFLICT } from "@/lib/intake/revision";
import { submitBookingIntakeAction } from "@/app/intake/[token]/actions";
import { bookAnotherAppointmentAction, type PortalRebookResult } from "@/app/portal/rebook-actions";
import { checkHeldSameDay, sameDayAckFrom, SAME_DAY_ACK_FIELD, SAME_DAY_FALLBACK_ERROR } from "@/lib/booking/same-day";
import { APPOINTMENT_SMS_CONSENT_VERSION_FIELD } from "@/lib/sms/appointment-sms-copy";

export type FinishBookingResult = PortalRebookResult | { ok: false; error: string; intakeSaved?: boolean };

const EXPIRED = "Your session has ended. Please sign in again to finish booking.";

function clientIp(h: Headers): string | null {
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || h.get("x-real-ip")?.trim() || null;
}

function parseResponses(raw: FormDataEntryValue | null): Record<string, unknown> | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 200_000) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function finishBookingAction(formData: FormData): Promise<FinishBookingResult> {
  const holdId = (formData.get("holdId") ?? "").toString().trim();
  const access = await requireBookingAccessForAction(EXPIRED, holdId);
  if (!access.ok) return { ok: false, error: access.error };
  const { studioId, clientId } = access.session;

  if (access.session.kind === "first_visit" && holdId !== access.session.holdId) return { ok: false, error: EXPIRED };
  const typedName = (formData.get("signature_name") ?? "").toString().trim();
  if (formData.get("policy_accepted") !== "true" || formData.get("accuracy_confirmed") !== "true") {
    return { ok: false, error: "Please check each box before you confirm." };
  }

  const admin = createAdminClient();
  const held = await loadOpenHold(admin, { studioId, clientId, holdId });
  if (!held.ok) return { ok: false, error: "We couldn't check your reserved time. Please try again." };
  if (!held.hold) return { ok: false, error: "Your reserved time has ended. Please choose a time again." };

  // Security: only a signed-in portal client is warned, before anything is signed.
  if (access.session.kind === "portal") {
    const sameDay = await checkHeldSameDay(admin, {
      studioId,
      clientId,
      startsAt: held.hold.startsAt,
      endsAt: held.hold.endsAt,
      ack: sameDayAckFrom(formData),
    });
    if (sameDay.kind === "warn") {
      return { ok: false, code: "same_day", error: SAME_DAY_FALLBACK_ERROR, sameDay: sameDay.warning };
    }
  }

  const offered = new Map(
    formData.getAll("template").flatMap((v) => {
      const [id, hash] = v.toString().split(":");
      return id && hash && formData.get(`agree_${id}`) === "true" ? [[id, hash] as const] : [];
    }),
  );
  const intakeResponses = parseResponses(formData.get("intake_responses"));
  const intakeRevision = (formData.get("intake_revision") ?? "").toString() || null;
  const intakeToken = formData.get("intake_token");
  const hdrs = await headers();

  return finishBooking(
    { offered, intakeReady: intakeResponses !== null },
    {
      loadSteps: () => loadPendingBookingSteps(studioId, clientId),
      submitIntake: async () => {
        if (typeof intakeToken !== "string") return { ok: false, error: INTAKE_CONFLICT };
        const proof = verifyIntakeToken(intakeToken);
        if (!proof.ok) return { ok: false, error: INTAKE_CONFLICT };
        const { data: current, error } = await admin.from("client_intake_forms")
          .select("id, status").eq("studio_id", studioId).eq("client_id", clientId)
          .is("deleted_at", null).order("created_at", { ascending: false }).order("id", { ascending: false })
          .limit(1).maybeSingle();
        if (error) return { ok: false, error: "Your intake couldn't be saved. Please try again." };
        if (current?.id !== proof.intake_id || current.status !== "in_progress") {
          return { ok: false, error: INTAKE_CONFLICT };
        }
        const r = await submitBookingIntakeAction({ token: intakeToken, expectedRevision: intakeRevision, responses: intakeResponses ?? {}, holdId });
        return r.ok ? { ok: true } : { ok: false, error: r.error };
      },
      sign: async (owed) => {
        for (const template of owed) {
          const signed = await recordConsentSignature({
            admin,
            identity: { studioId, clientId },
            interaction: {
              templateId: template.id,
              typedName,
              agreed: true,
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
      },
      book: () => {
        const book = new FormData();
        book.set("holdId", holdId);
        book.set("policy_accepted", "true");
        if (typedName) book.set("signature_name", typedName);
        const notes = (formData.get("notes") ?? "").toString().trim();
        if (notes) book.set("notes", notes);
        for (const field of ["sms_phone_fingerprint", APPOINTMENT_SMS_CONSENT_VERSION_FIELD, MARKETING_CONSENT_FIELD, "referral_source", "policy_hash", SAME_DAY_ACK_FIELD]) {
          const value = formData.get(field);
          if (typeof value === "string") book.set(field, value);
        }
        return bookAnotherAppointmentAction(book);
      },
    },
  );
}
