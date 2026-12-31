import "server-only";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { normalizePhoneForSms } from "@/lib/sms/phone";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { readClientAvailability } from "@/lib/sms/client-sms-availability";
import { formatSmsSenderNumber } from "@/lib/sms/sender-display";
import { resolveStudioSmsName } from "@/lib/sms/studio-display-name";
import {
  beginReconsent,
  readReconsentEntry,
  readReconsentState,
  recordEmailOnly,
  recordReconsent,
} from "@/lib/sms/waitlist-reconsent-store";
import { generateWaitlistReconsentToken, signWaitlistReconsentSender, verifyWaitlistReconsentToken } from "@/lib/sms/waitlist-reconsent-token";
import type { VerificationContextResolver } from "@/lib/waitlist/mobile-verification-flow";
import type { MobileVerificationPromote } from "@/lib/waitlist/mobile-verification-server";
import {
  WAITLIST_SMS_RECONSENT_VERSION,
  waitlistEmailOnlyWording,
  waitlistSmsReconsentWording,
} from "@/lib/waitlist/sms-reconsent-copy";
import { WAITLIST_TEXTS_RECONSENT_PATH } from "@/lib/waitlist/paths";


type Db = { rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };
type StudioReader = (studioId: string) => Promise<{ id: string; name?: string | null } | null>;


export const WAITLIST_RECONSENT_OFFER_TIMEOUT_MS = 1500;

// Constraint: an own number only (0428) and only in the older account, because the code leaves that account.
async function reconsentSenderE164(db: Db, studioId: string): Promise<string | null> {
  const sender = await resolveStudioSmsSender(db as unknown as Parameters<typeof resolveStudioSmsSender>[0], studioId);
  return sender.ok && sender.source === "studio" && sender.account.owner === "legacy" ? sender.senderE164 : null;
}

type Resolved = { studioId: string; entryId: string; storedPhone: string; studioName: string; senderNumber: string; nonceHash: Buffer };

async function resolveLink(db: Db, readStudio: StudioReader, token: string, now: Date): Promise<Resolved | null> {
  const v = verifyWaitlistReconsentToken(token, now);
  if (!v.ok) return null;
  const entry = await readReconsentEntry(db, { studioId: v.studioId, entryId: v.entryId });
  const e164 = entry ? normalizePhoneForSms(entry.phone) : null;
  if (!entry || !e164 || !v.phoneMatches(e164)) return null;
  const studio = await readStudio(v.studioId);
  if (!studio) return null;
  const senderE164 = await reconsentSenderE164(db, v.studioId);
  const senderNumber = senderE164 && formatSmsSenderNumber(senderE164);
  if (!senderNumber) return null;
  return {
    studioId: v.studioId,
    entryId: entry.entryId,
    storedPhone: entry.phone,
    studioName: await resolveStudioSmsName(db, studio),
    senderNumber,
    nonceHash: v.nonceHash,
  };
}

async function offersWaitlistTexts(db: Db, studioId: string) {
  const admin = db as unknown as Parameters<typeof readClientAvailability>[0];
  return await readClientAvailability(admin, studioId) === "ordinary";
}

async function resolveTextLink(db: Db, readStudio: StudioReader, token: string, now: Date) {
  const r = await resolveLink(db, readStudio, token, now);
  return r && await offersWaitlistTexts(db, r.studioId) ? r : null;
}

export type LoadedWaitlistReconsent =
  | { state: "email_only"; studioName: string }
  | { state: "ready"; studioId: string; studioName: string; senderNumber: string; senderProof: string; lastFour: string }
  | { state: "unavailable" };

export async function loadWaitlistReconsent(db: Db, readStudio: StudioReader, token: string, now: Date): Promise<LoadedWaitlistReconsent> {
  const r = await resolveLink(db, readStudio, token, now);
  if (!r) return { state: "unavailable" };
  // Security: nothing here may depend on whether the number sent STOP; owner decision, 7 Dec.
  const s = await readReconsentState(db, { studioId: r.studioId, entryId: r.entryId, nonceHash: r.nonceHash });
  if (!s.ok || s.nonceUsed || s.paused) return { state: "unavailable" };
  if (!await offersWaitlistTexts(db, r.studioId)) return { state: "email_only", studioName: r.studioName };
  const e164 = normalizePhoneForSms(r.storedPhone) as string;
  return {
    state: "ready",
    studioId: r.studioId,
    studioName: r.studioName,
    senderNumber: r.senderNumber,
    senderProof: signWaitlistReconsentSender(token, r.senderNumber, WAITLIST_SMS_RECONSENT_VERSION),
    lastFour: e164.slice(-4),
  };
}

export function reconsentStartResolver(db: Db, readStudio: StudioReader, now: Date, shownSender: string): VerificationContextResolver {
  return async (authorization) => {
    const r = await resolveTextLink(db, readStudio, authorization.capability, now);
    if (!r || r.studioId !== authorization.studioId || r.senderNumber !== shownSender) return null;
    const begun = await beginReconsent(db, { studioId: r.studioId, entryId: r.entryId, phone: r.storedPhone, nonceHash: r.nonceHash });
    if (begun !== "ok") return null;
    return { entryId: r.entryId, studioId: r.studioId, storedPhone: r.storedPhone };
  };
}

export function reconsentCheckResolver(db: Db, readStudio: StudioReader, now: Date, shownSender: string): VerificationContextResolver {
  return async (authorization) => {
    const r = await resolveTextLink(db, readStudio, authorization.capability, now);
    if (!r || r.studioId !== authorization.studioId || r.senderNumber !== shownSender) return null;
    return { entryId: r.entryId, studioId: r.studioId, storedPhone: r.storedPhone };
  };
}

export function reconsentPromote(db: Db, readStudio: StudioReader, token: string, now: Date, shownSender: string): MobileVerificationPromote {
  return async (target) => {
    const r = await resolveTextLink(db, readStudio, token, now);
    if (!r || r.entryId !== target.entryId || r.storedPhone !== target.storedPhone) return "refused";
    // Security: record only the number the page showed; 0428's sender_changed check reads it again.
    if (r.senderNumber !== shownSender) return "refused";
    const recorded = await recordReconsent(db, {
      studioId: r.studioId,
      entryId: r.entryId,
      storedPhone: r.storedPhone,
      nonceHash: r.nonceHash,
      wordingText: waitlistSmsReconsentWording(r.studioName, shownSender),
      wordingVersion: WAITLIST_SMS_RECONSENT_VERSION,
    });
    if (recorded === "recorded") return "verified";
    return recorded === "error" ? "unavailable" : "refused";
  };
}

export async function offerWaitlistReconsentLink(
  db: Db,
  scope: { studioId: string; entryId?: string; invitationId?: string },
  now: Date,
  timeoutMs: number = WAITLIST_RECONSENT_OFFER_TIMEOUT_MS,
): Promise<string | null> {
  const work = (async (): Promise<string | null> => {
    if (!(await reconsentSenderE164(db, scope.studioId))) return null;
    if (!await offersWaitlistTexts(db, scope.studioId)) return null;
    const entry = await readReconsentEntry(db, scope);
    const e164 = entry ? normalizePhoneForSms(entry.phone) : null;
    if (!entry || !e164) return null;
    if (!entry.smsConsent) return null;
    const s = await readReconsentState(db, { studioId: scope.studioId, entryId: entry.entryId });
    if (!s.ok || s.paused) return null;
    const token = generateWaitlistReconsentToken({ studioId: scope.studioId, entryId: entry.entryId, phoneE164: e164, issuedAt: now });
    return `${getRequiredAppOrigin()}${WAITLIST_TEXTS_RECONSENT_PATH}/${token}`;
  })().catch(() => null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}


export type ReconsentStepResult = { ok: true } | { ok: false; reason: "not_ticked" | "stale_page" | "rate_limited" | "failed" };

type StepDeps = {
  db: Db;
  readStudio: StudioReader;
  headers: Headers;
  now: Date;
};
type StartFlow = typeof import("@/lib/waitlist/mobile-verification-flow").runStartMobileVerification;
type CheckFlow = typeof import("@/lib/waitlist/mobile-verification-flow").runCheckMobileVerification;
type TextAgreementInput = { ticked: boolean; renderedVersion: unknown; renderedSender: unknown; senderProof: unknown };

function stepPreconditions(input: { ticked: boolean; renderedVersion: unknown }): ReconsentStepResult | null {
  if (!input.ticked) return { ok: false, reason: "not_ticked" };
  if (input.renderedVersion !== WAITLIST_SMS_RECONSENT_VERSION) return { ok: false, reason: "stale_page" };
  return null;
}

function verifySenderAgreement(token: string, input: TextAgreementInput, now: Date): { studioId: string; sender: string } | null {
  const { renderedSender: sender, senderProof: proof } = input;
  if (typeof sender !== "string" || sender.length === 0 || sender.length >= 24) return null;
  if (typeof proof !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(proof)) return null;
  const v = verifyWaitlistReconsentToken(token, now);
  return v.ok && v.senderProofMatches(sender, WAITLIST_SMS_RECONSENT_VERSION, proof) ? { studioId: v.studioId, sender } : null;
}

export async function requestWaitlistReconsentCode(
  deps: StepDeps & { runStart: StartFlow },
  token: string,
  input: TextAgreementInput,
): Promise<ReconsentStepResult> {
  const pre = stepPreconditions(input);
  if (pre) return pre;
  const agreement = verifySenderAgreement(token, input, deps.now);
  if (!agreement) return { ok: false, reason: "stale_page" };
  const out = await deps.runStart(
    { capability: token, studioId: agreement.studioId },
    reconsentStartResolver(deps.db, deps.readStudio, deps.now, agreement.sender),
    deps.headers,
  );
  if (!out.ok && out.code === "rate_limited") return { ok: false, reason: "rate_limited" };
  return { ok: true };
}

export async function confirmWaitlistReconsentCode(
  deps: StepDeps & { runCheck: CheckFlow },
  token: string,
  input: TextAgreementInput & { code: unknown },
): Promise<ReconsentStepResult> {
  const pre = stepPreconditions(input);
  if (pre) return pre;
  if (typeof input.code !== "string" || !/^\s*\d{4,10}\s*$/.test(input.code)) return { ok: false, reason: "failed" };
  const agreement = verifySenderAgreement(token, input, deps.now);
  if (!agreement) return { ok: false, reason: "stale_page" };
  const out = await deps.runCheck(
    { capability: token, studioId: agreement.studioId },
    input.code,
    reconsentCheckResolver(deps.db, deps.readStudio, deps.now, agreement.sender),
    deps.headers,
    undefined,
    reconsentPromote(deps.db, deps.readStudio, token, deps.now, agreement.sender),
  );
  if (out.ok) return { ok: true };
  return { ok: false, reason: out.code === "rate_limited" ? "rate_limited" : "failed" };
}

export type EmailOnlyStepResult = { ok: true } | { ok: false; reason: "stale_page" | "failed" };

export async function chooseWaitlistEmailOnly(
  deps: { db: Db; readStudio: StudioReader; now: Date },
  token: string,
  input: { renderedVersion: unknown },
): Promise<EmailOnlyStepResult> {
  if (input.renderedVersion !== WAITLIST_SMS_RECONSENT_VERSION) return { ok: false, reason: "stale_page" };
  const r = await resolveLink(deps.db, deps.readStudio, token, deps.now);
  if (!r) return { ok: false, reason: "failed" };
  const recorded = await recordEmailOnly(deps.db, {
    studioId: r.studioId,
    entryId: r.entryId,
    storedPhone: r.storedPhone,
    nonceHash: r.nonceHash,
    wordingText: waitlistEmailOnlyWording(r.studioName),
    wordingVersion: WAITLIST_SMS_RECONSENT_VERSION,
  });
  return recorded === "recorded" ? { ok: true } : { ok: false, reason: "failed" };
}
