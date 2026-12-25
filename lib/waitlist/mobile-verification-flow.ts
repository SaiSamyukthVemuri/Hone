import "server-only";
import {
  limitMobileVerificationEntry,
  limitMobileVerificationIp,
} from "@/lib/rate-limit/public";
import {
  checkMobileVerification,
  startMobileVerification,
  type MobileVerificationPromote,
  type VerificationRefusal,
} from "@/lib/waitlist/mobile-verification-server";
import type { MobileVerificationProvider } from "@/lib/waitlist/mobile-verification";
import { isSmsDestinationInScope, normalizePhoneForSms } from "@/lib/sms/phone";
import { sharedSenderPermission } from "@/lib/sms/studio-allowlist";
import { studioHasApprovedOwnSender, studioHasApprovedSharedNumber, studioSmsPaused } from "@/lib/sms/studio-pause";
import { smsDestinationScope } from "@/lib/sms/studio-sender";


export type VerificationAuthorization = {
  capability: string;
  studioId: string;
};

export type ResolvedVerificationContext = {
  entryId: string;
  studioId: string;
  storedPhone: string | null;
};

export type VerificationContextResolver = (
  authorization: VerificationAuthorization,
) => Promise<ResolvedVerificationContext | null>;

export type FlowOutcome =
  | { ok: true }
  | { ok: false; code: VerificationRefusal };

const UNRESOLVED_CONTEXT_REFUSAL: VerificationRefusal = "not_proved";

function afterResolution(succeeded: boolean): FlowOutcome {
  return succeeded ? { ok: true } : { ok: false, code: UNRESOLVED_CONTEXT_REFUSAL };
}

// Constraint: the same ways in as the text sender: listed, approved by Hone on request, or an approved own number.
async function studioMayText(studioId: string): Promise<boolean> {
  const permission = sharedSenderPermission(studioId);
  if (permission === "allowed" || (await studioHasApprovedOwnSender(studioId))) return true;
  return permission !== "malformed" && (await studioHasApprovedSharedNumber(studioId));
}

// Security: a code goes only where the studio's texts may go; the shared number reaches Canadian phones only.
async function studioMayTextDestination(studioId: string, storedPhone: string | null): Promise<boolean> {
  const destination = normalizePhoneForSms(storedPhone);
  if (destination === null) return false;
  const source = (await studioHasApprovedOwnSender(studioId)) ? "studio" : "shared";
  return isSmsDestinationInScope(destination, smsDestinationScope({ source }));
}

export async function runStartMobileVerification(
  authorization: VerificationAuthorization,
  resolve: VerificationContextResolver,
  headers: Headers,
  provider?: MobileVerificationProvider,
): Promise<FlowOutcome> {
  const ipGate = await limitMobileVerificationIp("start", { headers });
  if (!ipGate.allowed) return { ok: false, code: "rate_limited" };

  const context = await resolve(authorization);
  if (!context) return afterResolution(false);

  if (!(await studioMayText(context.studioId))) return afterResolution(false);
  if (!(await studioMayTextDestination(context.studioId, context.storedPhone))) return afterResolution(false);
  if (await studioSmsPaused(context.studioId)) return afterResolution(false);

  const entryGate = await limitMobileVerificationEntry("start", {
    studioId: context.studioId,
    entryId: context.entryId,
  });
  if (!entryGate.allowed) return afterResolution(false);

  const target = { entryId: context.entryId, storedPhone: context.storedPhone, studioId: context.studioId };
  const outcome = provider
    ? await startMobileVerification(target, provider)
    : await startMobileVerification(target);
  return afterResolution(outcome.ok);
}

export async function runCheckMobileVerification(
  authorization: VerificationAuthorization,
  code: string,
  resolve: VerificationContextResolver,
  headers: Headers,
  provider?: MobileVerificationProvider,
  promote?: MobileVerificationPromote,
): Promise<FlowOutcome> {
  const ipGate = await limitMobileVerificationIp("check", { headers });
  if (!ipGate.allowed) return { ok: false, code: "rate_limited" };

  const context = await resolve(authorization);
  if (!context) return afterResolution(false);

  const entryGate = await limitMobileVerificationEntry("check", {
    studioId: context.studioId,
    entryId: context.entryId,
  });
  if (!entryGate.allowed) return afterResolution(false);

  const target = {
    entryId: context.entryId,
    storedPhone: context.storedPhone,
    studioId: context.studioId,
    code,
  };
  const outcome = await checkMobileVerification(target, provider, promote);

  return afterResolution(outcome.ok);
}
