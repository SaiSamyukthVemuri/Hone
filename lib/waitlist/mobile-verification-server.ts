
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { normalizePhoneForMatch, normalizePhoneForSms } from "@/lib/sms/twilio";
import {
  resolveMobileVerificationProvider,
  type MobileVerificationProvider,
} from "@/lib/waitlist/mobile-verification";

export type MobileVerificationTarget = {
  entryId: string;
  storedPhone: string | null;
  studioId?: string;
};

export const VERIFICATION_REFUSALS = [
  "no_destination",
  "not_proved",
  "opted_out",
  "rate_limited",
  "unavailable",
] as const;

export type VerificationRefusal = (typeof VERIFICATION_REFUSALS)[number];

export type StartOutcome = { ok: true } | { ok: false; code: VerificationRefusal };

export type CheckOutcome =
  | { ok: true; verified: true }
  | { ok: false; code: VerificationRefusal };

function destinationFor(storedPhone: string | null): string | null {
  return normalizePhoneForSms(storedPhone);
}

export async function startMobileVerification(
  target: MobileVerificationTarget,
  provider: MobileVerificationProvider = resolveMobileVerificationProvider(),
): Promise<StartOutcome> {
  const e164 = destinationFor(target.storedPhone);
  if (!e164) return { ok: false, code: "no_destination" };

  // Security: a phone that sent STOP gets no Verify code; Sam, 7 Dec: no exception for codes.
  let suppression;
  try {
    const admin = createAdminClient();
    const sender = target.studioId ? await resolveStudioSmsSender(admin, target.studioId) : null;
    suppression = await lookupPhoneWideSuppression(admin, e164, sender?.ok ? { sender: sender.senderE164 } : {});
  } catch {
    return { ok: false, code: "unavailable" };
  }
  if (!suppression.ok) return { ok: false, code: "unavailable" };
  if (suppression.suppressed) return { ok: false, code: "opted_out" };

  try {
    const outcome = await provider.start({ e164 });
    switch (outcome) {
      case "started":
        return { ok: true };
      case "refused":
        return { ok: false, code: "not_proved" };
      case "rate_limited":
        return { ok: false, code: "rate_limited" };
      case "unavailable":
        return { ok: false, code: "unavailable" };
      default:
        return { ok: false, code: "unavailable" };
    }
  } catch {
    return { ok: false, code: "unavailable" };
  }
}

export type MobileVerificationPromote = (target: MobileVerificationTarget) => Promise<"verified" | "refused" | "unavailable">;

export async function checkMobileVerification(
  target: MobileVerificationTarget & { code: string },
  provider: MobileVerificationProvider = resolveMobileVerificationProvider(),
  promote?: MobileVerificationPromote,
): Promise<CheckOutcome> {
  const e164 = destinationFor(target.storedPhone);
  if (!e164) return { ok: false, code: "no_destination" };
  if (typeof target.code !== "string" || target.code.trim().length === 0) {
    return { ok: false, code: "not_proved" };
  }

  let outcome;
  try {
    outcome = await provider.check({ e164 }, target.code.trim());
  } catch {
    return { ok: false, code: "unavailable" };
  }

  switch (outcome) {
    case "approved":
      break;
    case "rejected":
      return { ok: false, code: "not_proved" };
    case "rate_limited":
      return { ok: false, code: "rate_limited" };
    case "unavailable":
      return { ok: false, code: "unavailable" };
    default:
      return { ok: false, code: "unavailable" };
  }

  if (
    normalizePhoneForMatch(target.storedPhone) !== normalizePhoneForMatch(e164) ||
    normalizePhoneForMatch(e164).length === 0
  ) {
    return { ok: false, code: "no_destination" };
  }

  if (promote) {
    try {
      const promoted = await promote({ entryId: target.entryId, storedPhone: target.storedPhone });
      if (promoted === "verified") return { ok: true, verified: true };
      return { ok: false, code: promoted === "refused" ? "no_destination" : "unavailable" };
    } catch {
      return { ok: false, code: "unavailable" };
    }
  }

  try {
    const admin = createAdminClient();
    const { data, error } = await admin.rpc("mark_waitlist_mobile_verified", {
      p_entry_id: target.entryId,
      p_expected_phone: target.storedPhone,
    });
    if (error) return { ok: false, code: "unavailable" };

    switch (typeof data === "string" ? data : "") {
      case "verified":
      case "already_verified":
        return { ok: true, verified: true };
      case "phone_mismatch":
      case "not_found":
      case "refused":
        return { ok: false, code: "no_destination" };
      default:
        return { ok: false, code: "unavailable" };
    }
  } catch {
    return { ok: false, code: "unavailable" };
  }
}
