import "server-only";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { normalizePhoneForSms } from "@/lib/sms/phone";
import { studioMaySendSms } from "@/lib/sms/studio-allowlist";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { formatPhoneForDisplay } from "@/lib/waitlist/reply-contact-pure";
import { resolveStudioSmsName } from "@/lib/sms/studio-display-name";
import {
  beginReconsent,
  readReconsentEntry,
  readReconsentState,
  recordReconsent,
} from "@/lib/sms/waitlist-reconsent-store";
import { generateWaitlistReconsentToken, verifyWaitlistReconsentToken } from "@/lib/sms/waitlist-reconsent-token";
import type { VerificationContextResolver } from "@/lib/waitlist/mobile-verification-flow";
import type { MobileVerificationPromote } from "@/lib/waitlist/mobile-verification-server";
import { WAITLIST_SMS_RECONSENT_VERSION, waitlistSmsReconsentWording } from "@/lib/waitlist/sms-reconsent-copy";
import { WAITLIST_TEXTS_RECONSENT_PATH } from "@/lib/waitlist/paths";

// ===========================================================================
// HON-93 / 0428: a client turns ONE studio's waitlist texts back on after a STOP (Privacy addendum D.3). START alone never does.
//
//   1. A waitlist email whose text could not be sent carries a signed link (offerWaitlistReconsentLink), and ONLY when a lift is
//      possible: never for an unknown-sender STOP (Hone's shared number) or a practitioner's withdrawal. Those clients get email only.
//   2. The page (app/waitlist-texts/[token]) shows the studio, the last four digits of the number ON THE ENTRY (read at render time,
//      never stored) and the wording with an UNTICKED box.
//   3. With the box ticked, the client asks for a code: the shared Verify flow (lib/waitlist/mobile-verification-flow.ts) runs the IP
//      gate, this resolver, the studio allowlist, the 0427 pause and the per-entry gate before any provider call; this resolver adds
//      0428's SQL gate (pause, liftable, single use, per-link / per-number / per-studio limits, the STOP watermark).
//   4. The code is checked by the provider; only then does `promote` record the agreement (record_waitlist_sms_reconsent), which
//      refuses a changed number, a spent link and a STOP that arrived after the code was requested. Nothing marks the number verified.
//
// A dead, expired or forged link, or one whose number has changed, names no studio. Nothing here logs a number, token or entry id.
// ===========================================================================

type Db = { rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };
type StudioReader = (studioId: string) => Promise<{ id: string; name?: string | null } | null>;


/** The lift-eligibility read an email makes before rendering is bounded; a slow read means no link, and the email still goes. */
export const WAITLIST_RECONSENT_OFFER_TIMEOUT_MS = 1500;

type Resolved = { studioId: string; entryId: string; storedPhone: string; studioName: string; senderNumber: string; nonceHash: Buffer };

async function resolveLink(db: Db, readStudio: StudioReader, token: string, now: Date): Promise<Resolved | null> {
  const v = verifyWaitlistReconsentToken(token, now);
  if (!v.ok) return null;
  const entry = await readReconsentEntry(db, { studioId: v.studioId, entryId: v.entryId });
  const e164 = entry ? normalizePhoneForSms(entry.phone) : null;
  if (!entry || !e164 || !v.phoneMatches(e164)) return null;
  const studio = await readStudio(v.studioId);
  if (!studio) return null;
  // Sam, 7 Dec 2026: the agreement names the studio AND the number its texts come from. No approved sender, no agreement to offer.
  const sender = await resolveStudioSmsSender(db as unknown as Parameters<typeof resolveStudioSmsSender>[0], v.studioId);
  if (!sender.ok) return null;
  return {
    studioId: v.studioId,
    entryId: entry.entryId,
    storedPhone: entry.phone,
    studioName: await resolveStudioSmsName(db, studio),
    senderNumber: formatPhoneForDisplay(sender.senderE164),
    nonceHash: v.nonceHash,
  };
}

export type LoadedWaitlistReconsent =
  | { state: "ready"; studioId: string; studioName: string; senderNumber: string; lastFour: string }
  | { state: "already_on"; studioName: string }
  | { state: "unavailable" };

/** What the page renders. Everything that cannot lead to a lift is the same "this link can't be used" page, naming no studio. */
export async function loadWaitlistReconsent(db: Db, readStudio: StudioReader, token: string, now: Date): Promise<LoadedWaitlistReconsent> {
  const r = await resolveLink(db, readStudio, token, now);
  if (!r) return { state: "unavailable" };
  const s = await readReconsentState(db, { studioId: r.studioId, entryId: r.entryId, phone: r.storedPhone, nonceHash: r.nonceHash });
  if (!s.ok) return { state: "unavailable" };
  // "Already on" only while the lift is in effect NOW (Privacy addendum F.1). A spent link whose lift a later STOP undid is a dead link.
  if (s.lifted) return { state: "already_on", studioName: r.studioName };
  if (s.nonceUsed || !s.liftable || s.paused || !studioMaySendSms(r.studioId)) return { state: "unavailable" };
  const e164 = normalizePhoneForSms(r.storedPhone) as string;
  return { state: "ready", studioId: r.studioId, studioName: r.studioName, senderNumber: r.senderNumber, lastFour: e164.slice(-4) };
}

/**
 * The Verify flow's resolver for the CODE REQUEST. Null for every refusal, indistinguishably (the flow's no-oracle rule). It runs
 * 0428's begin_waitlist_sms_reconsent, which records the attempt and its STOP watermark; it is the last step before the flow's own
 * allowlist, pause and per-entry gates and the provider.
 */
export function reconsentStartResolver(db: Db, readStudio: StudioReader, now: Date): VerificationContextResolver {
  return async (authorization) => {
    const r = await resolveLink(db, readStudio, authorization.capability, now);
    if (!r || r.studioId !== authorization.studioId || !studioMaySendSms(r.studioId)) return null;
    const begun = await beginReconsent(db, { studioId: r.studioId, entryId: r.entryId, phone: r.storedPhone, nonceHash: r.nonceHash });
    if (begun !== "ok") return null;
    return { entryId: r.entryId, studioId: r.studioId, storedPhone: r.storedPhone };
  };
}

/** The resolver for the CODE CHECK: the link and its number only; the record step does every other check. */
export function reconsentCheckResolver(db: Db, readStudio: StudioReader, now: Date): VerificationContextResolver {
  return async (authorization) => {
    const r = await resolveLink(db, readStudio, authorization.capability, now);
    if (!r || r.studioId !== authorization.studioId) return null;
    return { entryId: r.entryId, studioId: r.studioId, storedPhone: r.storedPhone };
  };
}

/** After the provider approved the code: record the agreement with the exact wording shown. Never marks the number verified. */
export function reconsentPromote(db: Db, readStudio: StudioReader, token: string, now: Date): MobileVerificationPromote {
  return async (target) => {
    const r = await resolveLink(db, readStudio, token, now);
    if (!r || r.entryId !== target.entryId || r.storedPhone !== target.storedPhone) return "refused";
    const recorded = await recordReconsent(db, {
      studioId: r.studioId,
      entryId: r.entryId,
      storedPhone: r.storedPhone,
      nonceHash: r.nonceHash,
      wordingText: waitlistSmsReconsentWording(r.studioName, r.senderNumber),
      wordingVersion: WAITLIST_SMS_RECONSENT_VERSION,
    });
    if (recorded === "recorded") return "verified";
    return recorded === "error" ? "unavailable" : "refused";
  };
}

/**
 * For the two waitlist emails: the re-consent link, or null. Only when this entry's number is suppressed by STOPs this flow can lift
 * (never an unknown-sender STOP or a practitioner's withdrawal), not already lifted, and the studio could text it. Bounded by
 * WAITLIST_RECONSENT_OFFER_TIMEOUT_MS; any failure or timeout is null, and the email goes without the link. Never throws.
 */
export async function offerWaitlistReconsentLink(
  db: Db,
  scope: { studioId: string; entryId?: string; invitationId?: string },
  now: Date,
  timeoutMs: number = WAITLIST_RECONSENT_OFFER_TIMEOUT_MS,
): Promise<string | null> {
  const work = (async (): Promise<string | null> => {
    if (!studioMaySendSms(scope.studioId)) return null;
    const entry = await readReconsentEntry(db, scope);
    const e164 = entry ? normalizePhoneForSms(entry.phone) : null;
    if (!entry || !e164) return null;
    const s = await readReconsentState(db, { studioId: scope.studioId, entryId: entry.entryId, phone: entry.phone });
    if (!s.ok || !s.liftable || s.lifted || s.paused) return null;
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

// ---------------------------------------------------------------------------
// The page's two steps. The flow functions are passed in (the Server Actions pass the real ones), so the order is testable.
// ---------------------------------------------------------------------------

export type ReconsentStepResult = { ok: true } | { ok: false; reason: "not_ticked" | "stale_page" | "rate_limited" | "failed" };

type StepDeps = {
  db: Db;
  readStudio: StudioReader;
  headers: Headers;
  now: Date;
};
type StartFlow = typeof import("@/lib/waitlist/mobile-verification-flow").runStartMobileVerification;
type CheckFlow = typeof import("@/lib/waitlist/mobile-verification-flow").runCheckMobileVerification;

function stepPreconditions(input: { ticked: boolean; renderedVersion: unknown }): ReconsentStepResult | null {
  if (!input.ticked) return { ok: false, reason: "not_ticked" };
  if (input.renderedVersion !== WAITLIST_SMS_RECONSENT_VERSION) return { ok: false, reason: "stale_page" };
  return null;
}

/** The studio id the link claims, for the rate-limit scope only; the resolver re-derives and re-checks it. */
function claimedStudio(token: string, now: Date): string {
  const v = verifyWaitlistReconsentToken(token, now);
  return v.ok ? v.studioId : "unknown";
}

/** Step 1: the client ticked the box and asked for a code. Sent only on this explicit request, one code per request. */
export async function requestWaitlistReconsentCode(
  deps: StepDeps & { runStart: StartFlow },
  token: string,
  input: { ticked: boolean; renderedVersion: unknown },
): Promise<ReconsentStepResult> {
  const pre = stepPreconditions(input);
  if (pre) return pre;
  const out = await deps.runStart(
    { capability: token, studioId: claimedStudio(token, deps.now) },
    reconsentStartResolver(deps.db, deps.readStudio, deps.now),
    deps.headers,
  );
  if (out.ok) return { ok: true };
  return { ok: false, reason: out.code === "rate_limited" ? "rate_limited" : "failed" };
}

/** Step 2: the code. Recorded only when the provider approves it AND 0428 accepts the record; nothing else is changed. */
export async function confirmWaitlistReconsentCode(
  deps: StepDeps & { runCheck: CheckFlow },
  token: string,
  input: { ticked: boolean; renderedVersion: unknown; code: unknown },
): Promise<ReconsentStepResult> {
  const pre = stepPreconditions(input);
  if (pre) return pre;
  if (typeof input.code !== "string" || !/^\s*\d{4,10}\s*$/.test(input.code)) return { ok: false, reason: "failed" };
  const out = await deps.runCheck(
    { capability: token, studioId: claimedStudio(token, deps.now) },
    input.code,
    reconsentCheckResolver(deps.db, deps.readStudio, deps.now),
    deps.headers,
    undefined,
    reconsentPromote(deps.db, deps.readStudio, token, deps.now),
  );
  if (out.ok) return { ok: true };
  return { ok: false, reason: out.code === "rate_limited" ? "rate_limited" : "failed" };
}
