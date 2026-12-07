"use server";

import { cookies, headers } from "next/headers";
import { after } from "next/server";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { studioManagesAppointments } from "@/lib/booking/client-self-service-policy";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { TIMES_FEEDBACK_NOTE_MAX, waitlistTimesFeedbackEnabled } from "@/lib/waitlist/times-feedback";
import { waitlistDeclineAnswersEnabled } from "@/lib/waitlist/decline-answers-gate";
import { resolveContactChoice, type ContactChoiceInput } from "@/lib/waitlist/decline-contact-phone";
import { validateNoTimesWork } from "@/lib/waitlist/decline-responses";
import { dispatchDeclineOwnerEmail } from "@/lib/waitlist/decline-owner-email";
import { waitlistBookingCommandEnabled } from "@/lib/booking/waitlist-booking-command";
import {
  beginRecipientProof,
  completeRecipientProof,
  declineInvitation,
  declineTimesUnsuitable,
  declineWithAnswers,
  requestWithdrawal,
  resolveInvitation,
  type ResolveOutcome,
} from "@/lib/booking/waitlist-invitation";
import {
  deriveInvitationViewState,
  type BookingRefusal,
  type ProofNotice,
  filterSlotsToScope,
  slotWithinScope,
  groupSlotsByDay,
  formatSlotDayLabel,
  proofStageFromBegin,
  proofStageFromComplete,
  type InvitationViewState,
  type OfferedSlot,
  type OfferPresentation,
  type ProofStage,
} from "@/lib/waitlist/invitation-offer";
import { isBookableByNewClient } from "@/lib/booking/consultation";
import {
  NEW_CLIENT_ADMISSION_REFUSAL_CODE,
  getNewClientAdmissionMode,
  invitedBookingRefusalKind,
} from "@/lib/booking/new-client-admission";
import {
  FREE_CONSULT_WAITLIST_ONLY_CANCEL_WARNING,
  isFreeConsultWaitlistOnlyReschedule,
} from "@/lib/booking/free-consult-reschedule-policy";
import { fetchPublicSlotsForDates } from "@/lib/booking/public-slot-range";
import { horizonRangeInStudioTz } from "@/lib/booking/horizon";
import { localDateString, localTimeString12h, utcInstantFromLocal } from "@/lib/booking/tz";
import {
  limitPublicSlots,
  limitWaitlistProofRequest,
  RATE_LIMIT_MESSAGE,
} from "@/lib/rate-limit/public";
import {
  sendWaitlistRecipientProofEmail,
  type DeliveryStudio,
} from "@/lib/waitlist/delivery/send";
import type { BeginProofOutcome } from "@/lib/booking/waitlist-invitation";

const CAPABILITY_COOKIE = "wl_proof_capability";
const CAPABILITY_COOKIE_MAX_AGE_SECONDS = 30 * 60;

function proofSecret(): string | null {
  const secret = process.env.APPOINTMENT_SIGNING_SECRET;
  return typeof secret === "string" && secret.length > 0 ? secret : null;
}

function bindingFor(
  rawToken: string,
  capability: string,
  expiresAtMs: string,
  secret: string,
): string {
  const bound = [
    createHash("sha256").update(rawToken, "utf8").digest("hex"),
    capability,
    expiresAtMs,
  ].join(".");
  return createHmac("sha256", secret).update(bound).digest("hex");
}

async function readCapability(rawToken: string): Promise<string | null> {
  const secret = proofSecret();
  if (!secret) return null;
  const jar = await cookies();
  const v = jar.get(CAPABILITY_COOKIE)?.value;
  if (typeof v !== "string") return null;
  const [capability, expiresAtMs, signature] = v.split(".");
  if (!capability || !expiresAtMs || !signature) return null;
  if (!/^[a-f0-9]{64}$/.test(capability)) return null;
  if (!/^\d+$/.test(expiresAtMs)) return null;
  const expected = bindingFor(rawToken, capability, expiresAtMs, secret);
  if (signature.length !== expected.length) return null;
  if (!timingSafeEqual(Buffer.from(signature, "utf8"), Buffer.from(expected, "utf8"))) {
    return null;
  }
  const expiry = Number(expiresAtMs);
  if (!Number.isFinite(expiry) || expiry <= Date.now()) return null;
  return capability;
}

async function writeCapability(
  rawToken: string,
  capability: string,
  expiresAt: string,
): Promise<boolean> {
  const secret = proofSecret();
  if (!secret) return false;
  const expiryMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiryMs)) return false;
  const expiresAtMs = String(expiryMs);
  const jar = await cookies();
  jar.set(
    CAPABILITY_COOKIE,
    `${capability}.${expiresAtMs}.${bindingFor(rawToken, capability, expiresAtMs, secret)}`,
    {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/invitation",
      maxAge: CAPABILITY_COOKIE_MAX_AGE_SECONDS,
    },
  );
  return true;
}

async function clearCapability(): Promise<void> {
  const jar = await cookies();
  try {
    jar.set(CAPABILITY_COOKIE, "", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/invitation",
      maxAge: 0,
    });
  } catch {
    // COOKIES ARE ONLY MUTABLE IN THE ACTION PHASE. Next permits `cookies().set`
    // when `requestStore.phase === "action"` and throws
    // ReadonlyRequestCookiesError otherwise, and `loadInvitationAction` runs in
    // BOTH phases: `page.tsx` renders through it, and the container calls it as
    // an action on retry. The proof recovery below has to clear a rejected
    // capability from either, so a render-phase clear must degrade to a no-op
    // rather than turning a stale cookie into a 500 on the invitation page.
    //
    // SWALLOWING IS SAFE HERE BECAUSE THE COOKIE IS NOT AN AUTHORITY. The
    // database re-proves the capability inside every locked command, so a cookie
    // that survives one render grants nothing; the state returned is
    // proof-required either way, and the next action -- a retry or a code
    // request, both of which clear it -- drops it for good.
  }
}

type StudioContext = {
  managedAppointments: boolean;
  slug: string;
  horizonMonths: number | null;
  delivery: DeliveryStudio;
  presentation: OfferPresentation;
  bookableByNewClient: boolean;
  bookingNotice: string | null;
};

function firstIdentityRow(data: unknown): Record<string, unknown> | null {
  const row = Array.isArray(data) ? data[0] : data;
  return row && typeof row === "object" ? (row as Record<string, unknown>) : null;
}

function identityField(row: Record<string, unknown> | null, k: string): string | null {
  const v = row?.[k];
  return typeof v === "string" ? v : null;
}

type RecipientIdentity = { name: string; email: string; phone: string | null };

const PROOF_REFUSALS = new Set(["proof_required", "proof_expired", "proof_invalid"]);

type IdentityOutcome =
  | { kind: "resolved"; identity: RecipientIdentity }
  /** The database rejected the capability. The cookie must go and proof restarts. */
  | { kind: "proof_refused"; reason: string }
  /** Anything else: no proof claim is made, and the caller stays fail-closed. */
  | { kind: "unusable"; reason: string };

async function invitedIdentity(
  rawToken: string,
  capability: string,
): Promise<IdentityOutcome> {
  const admin = createAdminClient();
  const { data, error } = await admin.rpc(
    "resolve_waitlist_invitation_recipient_identity",
    { p_raw_token: rawToken, p_raw_capability: capability },
  );
  if (error) return { kind: "unusable", reason: "transport" };
  const row = firstIdentityRow(data);
  const result = identityField(row, "result");
  if (result !== "resolved") {
    return result !== null && PROOF_REFUSALS.has(result)
      ? { kind: "proof_refused", reason: result }
      : { kind: "unusable", reason: result ?? "unreadable" };
  }
  const name = identityField(row, "name");
  const email = identityField(row, "email");
  const rawPhone = identityField(row, "phone");
  const phone = rawPhone === null ? "" : rawPhone.trim();
  return name && email
    ? { kind: "resolved", identity: { name, email, phone: phone.length > 0 ? phone : null } }
    : { kind: "unusable", reason: "incomplete" };
}

async function loadStudioContext(
  studioId: string,
  serviceId: string,
): Promise<StudioContext | null> {
  const admin = createAdminClient();
  const [{ data: studio }, { data: service }] = await Promise.all([
    admin
      // The horizon comes along because the offered-day scan is bounded by it.
      // Reading it here costs nothing — this row is already being fetched — and
      // avoids the scan having to assume the default for a studio that
      // configured something else.
      .from("studios")
      // The two contact columns ride along for the SAME reason the horizon
      // does: this row is already being fetched, so reading them costs nothing,
      // and the proof email's reply-to is resolved from them. Omitting them
      // would not fail — `studioEmailIdentity` tolerates nulls — it would
      // silently send a client-facing email with no studio reply path, which is
      // the exact defect the COMMS-01A family guard exists to prevent.
      .select("*")
      .eq("id", studioId)
      .maybeSingle(),
    admin
      .from("services")
      // P2-A. `modality` and `active` are read for the ELIGIBILITY question
      // below, not for the screen. Neither reaches the browser: the
      // presentation this builds carries the service NAME and duration and
      // nothing else, and it is the only part of this row that travels.
      //
      // NOTE the absent `.eq("active", true)`. Filtering here would fold "this
      // service was deactivated" into "we could not read the studio", and the
      // loader answers that with a RETRYABLE error — telling the recipient to
      // try again on an offer that is permanently unusable. The row is read
      // whatever its state and judged one line down.
      .select("name, default_duration_minutes, modality, active, price_cents")
      .eq("id", serviceId)
      .eq("studio_id", studioId)
      .maybeSingle(),
  ]);
  if (!studio?.slug || !studio?.name || !studio?.timezone) return null;
  if (!service?.name) return null;
  return {
    managedAppointments: studioManagesAppointments(studio),
    slug: studio.slug as string,
    horizonMonths: (studio.public_booking_horizon_months as number | null) ?? null,
    delivery: {
      id: studioId,
      name: studio.name as string,
      postcare_contact_email:
        (studio.postcare_contact_email as string | null) ?? null,
      owner_email: (studio.owner_email as string | null) ?? null,
    },
    presentation: {
      studioName: studio.name as string,
      serviceName: service.name as string,
      serviceDurationMinutes: (service.default_duration_minutes as number) ?? 0,
      studioTimezone: studio.timezone as string,
    },
    bookingNotice: isFreeConsultWaitlistOnlyReschedule({
      studioSlug: studio.slug as string,
      service: {
        name: service.name as string,
        modality: (service.modality as string | null) ?? null,
        price_cents: (service.price_cents as number | null) ?? null,
      },
    })
      ? `Before you book: ${FREE_CONSULT_WAITLIST_ONLY_CANCEL_WARNING}`
      : null,
    bookableByNewClient: isBookableByNewClient({
      name: service.name as string,
      modality: (service.modality as string | null) ?? null,
      active: service.active === true,
    }),
  };
}

async function bookedViewOnReopen(
  rawToken: string,
  resolved: ResolveOutcome,
): Promise<InvitationViewState | null> {
  try {
    const { data } = await createAdminClient().rpc("waitlist_invitation_booking_state", {
      p_raw_token: rawToken,
    });
    const row = Array.isArray(data) ? data[0] : data;
    if (row?.state !== "booked" && row?.state !== "booked_cancelled") return null;
    if (
      row.state === "booked_cancelled" ||
      typeof row.starts_at !== "string" ||
      typeof row.studio_id !== "string" ||
      typeof row.service_id !== "string"
    ) {
      return { kind: "closed", reason: "used_contact_studio", presentation: null };
    }
    const studio = await loadStudioContext(row.studio_id, row.service_id);
    const at = new Date(row.starts_at);
    if (!studio || Number.isNaN(at.getTime())) {
      return { kind: "closed", reason: "used_contact_studio", presentation: null };
    }
    const tz = studio.presentation.studioTimezone;
    return deriveInvitationViewState({
      resolve: resolved,
      presentation: studio.presentation,
      proof: { kind: "required" },
      slots: [],
      booked: { startLabel: localTimeString12h(at, tz), dateLabel: localDateString(at, tz) },
      declined: false,
    });
  } catch {
    return null;
  }
}

async function loadContext(
  rawToken: string,
  opts: { reopen?: boolean } = {},
): Promise<
  | {
      ok: true;
      resolve: Extract<ResolveOutcome, { kind: "live" }>;
      studio: StudioContext;
    }
  | { ok: false; state: InvitationViewState }
> {
  const resolved = await resolveInvitation(rawToken);
  if (opts.reopen && resolved.kind === "already_redeemed") {
    if ((await readCapability(rawToken)) === null) {
      return { ok: false, state: { kind: "closed", reason: "already_used", presentation: null } };
    }
    const reopened = await bookedViewOnReopen(rawToken, resolved);
    if (reopened) return { ok: false, state: reopened };
  }
  if (resolved.kind !== "live") {
    return {
      ok: false,
      state: deriveInvitationViewState({
        resolve: resolved,
        presentation: null,
        proof: { kind: "required" },
        slots: [],
        booked: null,
        declined: false,
      }),
    };
  }
  const studio = await loadStudioContext(
    resolved.invitation.studioId,
    resolved.invitation.scope.serviceId,
  );
  if (!studio) {
    return { ok: false, state: { kind: "error", retryable: true } };
  }
  if (studio.managedAppointments) {
    return { ok: false, state: { kind: "closed", reason: "studio_managed", presentation: studio.presentation } };
  }

  const admission = await getNewClientAdmissionMode({
    id: resolved.invitation.studioId,
    slug: studio.slug,
  });
  const refusal = await invitedBookingRefusalKind(admission);
  if (refusal) {
    return {
      ok: false,
      state: {
        kind: "closed",
        reason: refusal === "closed" ? "admission_closed" : "admission_unreadable",
        presentation: studio.presentation,
      },
    };
  }
  if (!studio.bookableByNewClient) {
    return {
      ok: false,
      state: {
        kind: "closed",
        reason: "unsupported_offer",
        presentation: studio.presentation,
      },
    };
  }
  return { ok: true, resolve: resolved, studio };
}

async function offeredDays(
  resolve: Extract<ResolveOutcome, { kind: "live" }>,
  studio: StudioContext,
) {
  const { scope } = resolve.invitation;
  const tz = studio.presentation.studioTimezone;

  const today = localDateString(new Date(), tz);

  const horizon = horizonRangeInStudioTz(tz, studio.horizonMonths);
  const scanEnd = scope.endDate < horizon.maxDateStr ? scope.endDate : horizon.maxDateStr;

  const dates: string[] = [];
  let cursor = scope.startDate < today ? today : scope.startDate;
  while (cursor <= scanEnd) {
    const noon = utcInstantFromLocal(cursor, "12:00", tz);
    if (
      slotWithinScope(scope, tz, {
        start: noon.toISOString(),
        end: noon.toISOString(),
        startLabel: "",
      })
    ) {
      dates.push(cursor);
    }
    const next = new Date(`${cursor}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    cursor = next.toISOString().slice(0, 10);
  }

  const gate = await limitPublicSlots({ headers: await headers(), slug: studio.slug });
  if (!gate.allowed) return { days: [], noTimeDays: [], unreadable: true };

  const range = await fetchPublicSlotsForDates({
    slug: studio.slug,
    serviceId: scope.serviceId,
    dates,
  });
  if (!range.ok) return { days: [], noTimeDays: [], unreadable: true };

  const collected: OfferedSlot[] = range.slots.map((s) => ({
    start: s.start,
    end: s.end,
    startLabel: localTimeString12h(new Date(s.start), tz),
  }));
  const days = groupSlotsByDay(tz, filterSlotsToScope(scope, tz, collected));
  const withTimes = new Set(days.map((d) => d.date));
  const noTimeDays = dates.filter((d) => !withTimes.has(d)).map(formatSlotDayLabel);
  return { days, noTimeDays, unreadable: false };
}

async function proofLapsedState(
  resolve: Extract<ResolveOutcome, { kind: "live" }>,
  studio: StudioContext,
): Promise<InvitationViewState> {
  await clearCapability();
  return deriveInvitationViewState({
    resolve,
    presentation: studio.presentation,
    proof: { kind: "required" },
    slots: [],
    booked: null,
    declined: false,
    proofNotice: "proof_lapsed",
  });
}

async function offerState(
  rawToken: string,
  resolve: Extract<ResolveOutcome, { kind: "live" }>,
  studio: StudioContext,
  proof: ProofStage,
  bookingRefusal?: BookingRefusal,
): Promise<InvitationViewState> {
  const proven = proof.kind === "proven";
  const capability = proven ? await readCapability(rawToken) : null;
  const [offered, identity] = await Promise.all([
    proven
      ? offeredDays(resolve, studio)
      : Promise.resolve({ days: [], noTimeDays: [] as string[], unreadable: false }),
    capability
      ? invitedIdentity(rawToken, capability)
      : Promise.resolve<IdentityOutcome>({ kind: "unusable", reason: "no_capability" }),
  ]);
  if (identity.kind === "proof_refused") return proofLapsedState(resolve, studio);
  if (offered.unreadable) return { kind: "error", retryable: true };
  const slots = offered.days.flatMap((d) => d.slots);
  return deriveInvitationViewState({
    resolve,
    presentation: studio.presentation,
    proof,
    slots,
    booked: null,
    declined: false,
    bookingRefusal,
    phoneNeeded: identity.kind === "resolved" && identity.identity.phone === null,
    ...(studio.bookingNotice ? { bookingNotice: studio.bookingNotice } : {}),
    noTimeDays: offered.noTimeDays,
  });
}

export async function loadInvitationAction(
  rawToken: string,
): Promise<InvitationViewState> {
  const ctx = await loadContext(rawToken, { reopen: true });
  if (!ctx.ok) return ctx.state;
  const proven = (await readCapability(rawToken)) !== null;
  return offerState(
    rawToken,
    ctx.resolve,
    ctx.studio,
    proven ? { kind: "proven" } : { kind: "required" },
  );
}

export async function requestInvitationProofAction(
  rawToken: string,
): Promise<InvitationViewState> {
  const gate = await limitPublicSlots({
    headers: await headers(),
    slug: "invitation-proof",
  });
  if (!gate.allowed) {
    return {
      kind: "proof",
      presentation: PLACEHOLDER,
      windowDescription: RATE_LIMIT_MESSAGE,
      stage: { kind: "unavailable", retryable: true },
    };
  }
  const ctx = await loadContext(rawToken);
  if (!ctx.ok) return ctx.state;

  const proofGate = await limitWaitlistProofRequest({
    headers: await headers(),
    studioId: ctx.resolve.invitation.studioId,
    invitationId: ctx.resolve.invitation.invitationId,
  });
  if (!proofGate.allowed) {
    return offerState(rawToken, ctx.resolve, ctx.studio, {
      kind: "unavailable",
      retryable: true,
    });
  }

  const begun = await beginRecipientProof(rawToken);

  if (begun.kind !== "challenge_issued") {
    return offerState(rawToken, ctx.resolve, ctx.studio, proofStageFromBegin(begun));
  }

  await clearCapability();

  const stage = await deliverProofChallenge(
    begun,
    ctx.studio.delivery,
    ctx.resolve.invitation.invitationId,
  );
  return offerState(rawToken, ctx.resolve, ctx.studio, stage);
}

async function deliverProofChallenge(
  issued: Extract<BeginProofOutcome, { kind: "challenge_issued" }>,
  studio: DeliveryStudio,
  invitationId: string,
): Promise<ProofStage> {
  const issuedAt = new Date(issued.issuedAt);
  const expiresAt = new Date(issued.expiresAt);
  if (Number.isNaN(issuedAt.getTime()) || Number.isNaN(expiresAt.getTime())) {
    return { kind: "unavailable", retryable: true };
  }

  const result = await sendWaitlistRecipientProofEmail({
    studio,
    invitationId,
    challengeId: issued.proofChallengeId,
    recipientEmail: issued.deliveryContact,
    code: issued.rawChallenge,
    issuedAt,
    expiresAt,
    action: "book",
  });

  if (result.disposition.delivered !== "no") {
    return {
      kind: "sent",
      maskedContact: issued.maskedContact,
      expiresAt: issued.expiresAt,
    };
  }
  return { kind: "unavailable", retryable: true };
}

export async function submitInvitationProofAction(
  rawToken: string,
  code: string,
  previous: { maskedContact: string; expiresAt: string },
): Promise<InvitationViewState> {
  const gate = await limitPublicSlots({
    headers: await headers(),
    slug: "invitation-proof-submit",
  });
  if (!gate.allowed) {
    return {
      kind: "proof",
      presentation: PLACEHOLDER,
      windowDescription: RATE_LIMIT_MESSAGE,
      stage: { kind: "unavailable", retryable: true },
    };
  }

  const ctx = await loadContext(rawToken);
  if (!ctx.ok) return ctx.state;

  const completed = await completeRecipientProof(
    rawToken,
    code.trim().toLowerCase(),
  );
  if (completed.kind === "verified") {
    const kept = await writeCapability(
      rawToken,
      completed.rawCapability,
      completed.expiresAt,
    );
    if (!kept) {
      await clearCapability();
      return deriveInvitationViewState({
        resolve: ctx.resolve,
        presentation: ctx.studio.presentation,
        proof: { kind: "required" },
        slots: [],
        booked: null,
        declined: false,
        proofNotice: "proof_not_retained",
      });
    }
    return offerState(rawToken, ctx.resolve, ctx.studio, { kind: "proven" });
  }
  return offerState(
    rawToken,
    ctx.resolve,
    ctx.studio,
    proofStageFromComplete(completed, previous),
  );
}

export async function declineInvitationAction(
  rawToken: string,
): Promise<InvitationViewState> {
  if (waitlistDeclineAnswersEnabled()) return loadInvitationAction(rawToken);
  const capability = await readCapability(rawToken);
  const ctx = await loadContext(rawToken);
  if (!ctx.ok) return ctx.state;
  if (!capability) {
    return offerState(rawToken, ctx.resolve, ctx.studio, { kind: "required" });
  }
  const out = await declineInvitation({ rawToken, rawCapability: capability });
  if (out.kind === "declined") {
    await clearCapability();
    return { kind: "declined" };
  }

  const after = await loadContext(rawToken);
  if (!after.ok) return after.state;

  const notice: ProofNotice =
    out.kind === "unavailable" ? "decline_unavailable" : "proof_lapsed";
  if (notice === "proof_lapsed") await clearCapability();

  return deriveInvitationViewState({
    resolve: after.resolve,
    presentation: after.studio.presentation,
    proof: { kind: "required" },
    slots: [],
    booked: null,
    declined: false,
    proofNotice: notice,
  });
}

export async function noTimesWorkAction(
  rawToken: string,
  why: string,
  better: string,
  contact?: ContactChoiceInput,
): Promise<InvitationViewState> {
  if (!waitlistDeclineAnswersEnabled()) return loadInvitationAction(rawToken);
  const gate = await limitPublicSlots({ headers: await headers(), slug: "invitation-no-times-work" });
  if (!gate.allowed) return { kind: "error", retryable: true };
  const capability = await readCapability(rawToken);
  const ctx = await loadContext(rawToken);
  if (!ctx.ok) return ctx.state;
  if (!capability) return offerState(rawToken, ctx.resolve, ctx.studio, { kind: "required" });
  const checked = validateNoTimesWork({ why, better });
  if (!checked.ok) return offerState(rawToken, ctx.resolve, ctx.studio, { kind: "proven" }, "note_invalid");
  const sent: unknown = contact;
  const plain = typeof sent === "object" && sent !== null && !Array.isArray(sent);
  if (sent !== undefined && (!plain || !resolveContactChoice(sent as ContactChoiceInput, null).ok)) {
    return offerState(rawToken, ctx.resolve, ctx.studio, { kind: "proven" }, "contact_invalid");
  }
  const out = await declineWithAnswers({
    rawToken,
    rawCapability: capability,
    whyNotWork: checked.answers.why,
    betterTimes: checked.answers.better,
  });
  if (out.kind === "declined") {
    await clearCapability();
    const invitationId = out.invitationId;
    after(async () => {
      await dispatchDeclineOwnerEmail({ admin: createAdminClient() }, { invitationId });
    });
    return { kind: "declined", keptOnList: true, answered: "answers" };
  }
  if (out.kind === "already_declined") {
    await clearCapability();
    return { kind: "declined", keptOnList: true, answered: "answers" };
  }
  const after_ = await loadContext(rawToken);
  if (!after_.ok) return after_.state;
  if (out.kind === "invalid_input" || out.kind === "unavailable") {
    return offerState(
      rawToken,
      after_.resolve,
      after_.studio,
      { kind: "proven" },
      out.kind === "invalid_input" ? "note_invalid" : "feedback_unavailable",
    );
  }
  if (out.kind === "not_live" || out.kind === "invalid_token") {
    await clearCapability();
    return { kind: "closed", reason: "no_longer_active", presentation: after_.studio.presentation };
  }
  await clearCapability();
  return deriveInvitationViewState({
    resolve: after_.resolve,
    presentation: after_.studio.presentation,
    proof: { kind: "required" },
    slots: [],
    booked: null,
    declined: false,
    proofNotice: "proof_lapsed",
  });
}

export async function noLongerNeedAction(rawToken: string): Promise<InvitationViewState> {
  if (!waitlistDeclineAnswersEnabled()) return loadInvitationAction(rawToken);
  const gate = await limitPublicSlots({ headers: await headers(), slug: "invitation-withdrawal" });
  if (!gate.allowed) return { kind: "error", retryable: true };
  const capability = await readCapability(rawToken);
  const ctx = await loadContext(rawToken);
  if (!ctx.ok) return ctx.state;
  if (!capability) return offerState(rawToken, ctx.resolve, ctx.studio, { kind: "required" });
  const out = await requestWithdrawal({ rawToken, rawCapability: capability });
  if (out.kind === "recorded") {
    await clearCapability();
    return { kind: "declined", answered: "withdrawal" };
  }
  const after_ = await loadContext(rawToken);
  if (!after_.ok) return after_.state;
  if (out.kind === "unavailable") {
    return offerState(rawToken, after_.resolve, after_.studio, { kind: "proven" }, "feedback_unavailable");
  }
  if (out.kind === "invalid_token") {
    await clearCapability();
    return { kind: "closed", reason: "no_longer_active", presentation: after_.studio.presentation };
  }
  await clearCapability();
  return deriveInvitationViewState({
    resolve: after_.resolve,
    presentation: after_.studio.presentation,
    proof: { kind: "required" },
    slots: [],
    booked: null,
    declined: false,
    proofNotice: "proof_lapsed",
  });
}

export async function timesDontWorkAction(
  rawToken: string,
  note: string,
): Promise<InvitationViewState> {
  if (!waitlistTimesFeedbackEnabled()) return loadInvitationAction(rawToken);
  if (waitlistDeclineAnswersEnabled()) return loadInvitationAction(rawToken);
  const gate = await limitPublicSlots({
    headers: await headers(),
    slug: "invitation-times-feedback",
  });
  if (!gate.allowed) return { kind: "error", retryable: true };
  const capability = await readCapability(rawToken);
  const ctx = await loadContext(rawToken);
  if (!ctx.ok) return ctx.state;
  if (!capability) {
    return offerState(rawToken, ctx.resolve, ctx.studio, { kind: "required" });
  }
  const trimmed = typeof note === "string" ? note.trim() : "";
  if (trimmed.length > TIMES_FEEDBACK_NOTE_MAX || /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u0085\u00ad\u061c\u180e\u2028\u2029]/.test(trimmed)) {
    return offerState(rawToken, ctx.resolve, ctx.studio, { kind: "proven" }, "note_invalid");
  }
  const out = await declineTimesUnsuitable({
    rawToken,
    rawCapability: capability,
    note: trimmed.length > 0 ? trimmed : null,
  });
  if (out.kind === "returned_to_waiting") {
    await clearCapability();
    return { kind: "declined", keptOnList: true };
  }

  const after = await loadContext(rawToken);
  if (!after.ok) return after.state;
  if (out.kind === "invalid_note" || out.kind === "unavailable") {
    return offerState(
      rawToken,
      after.resolve,
      after.studio,
      { kind: "proven" },
      out.kind === "invalid_note" ? "note_invalid" : "feedback_unavailable",
    );
  }
  await clearCapability();
  return deriveInvitationViewState({
    resolve: after.resolve,
    presentation: after.studio.presentation,
    proof: { kind: "required" },
    slots: [],
    booked: null,
    declined: false,
    proofNotice: "proof_lapsed",
  });
}

export async function bookInvitationSlotAction(
  rawToken: string,
  startsAt: string,
  typedPhone?: string,
): Promise<InvitationViewState> {
  const capability = await readCapability(rawToken);
  const ctx = await loadContext(rawToken);
  if (!ctx.ok) return ctx.state;
  if (!capability) {
    return offerState(rawToken, ctx.resolve, ctx.studio, { kind: "required" });
  }

  const { publicBookAppointmentAction } = await import("@/app/book/[slug]/actions");
  const fd = new FormData();
  fd.set("slug", ctx.studio.slug);
  fd.set("service_id", ctx.resolve.invitation.scope.serviceId);
  fd.set("starts_at", startsAt);
  fd.set("client_type", "new");
  const invited = await invitedIdentity(rawToken, capability);
  if (invited.kind === "proof_refused") return proofLapsedState(ctx.resolve, ctx.studio);
  if (invited.kind !== "resolved") return { kind: "error", retryable: true };
  const identity = invited.identity;
  fd.set("email", identity.email);
  fd.set("name", identity.name);

  const phone = identity.phone ?? (typeof typedPhone === "string" ? typedPhone.trim() : "");
  if (!phone) {
    return offerState(rawToken, ctx.resolve, ctx.studio, { kind: "proven" });
  }
  fd.set("phone", phone);

  fd.set("invitation_token", rawToken);
  fd.set("invitation_capability", capability);

  const booked = await publicBookAppointmentAction(fd);
  if (!booked.ok && booked.code === "invitation_booking_indeterminate") {
    await clearCapability();
    return {
      kind: "closed",
      reason: "booking_outcome_unknown",
      presentation: ctx.studio.presentation,
    };
  }
  if (!booked.ok && booked.code === NEW_CLIENT_ADMISSION_REFUSAL_CODE) {
    const now = await getNewClientAdmissionMode({ id: ctx.resolve.invitation.studioId, slug: ctx.studio.slug });
    return {
      kind: "closed",
      reason:
        (await invitedBookingRefusalKind(now)) === "closed"
          ? "admission_closed"
          : "admission_unreadable",
      presentation: ctx.studio.presentation,
    };
  }
  if (!booked.ok && booked.code === "invitation_already_booked" && booked.startsAt) {
    await clearCapability();
    const tz = ctx.studio.presentation.studioTimezone;
    const at = new Date(booked.startsAt);
    return deriveInvitationViewState({
      resolve: ctx.resolve,
      presentation: ctx.studio.presentation,
      proof: { kind: "proven" },
      slots: [],
      booked: {
        startLabel: localTimeString12h(at, tz),
        dateLabel: localDateString(at, tz),
      },
      declined: false,
    });
  }
  if (!booked.ok && booked.code === "invitation_consumed") {
    await clearCapability();
    return {
      kind: "closed",
      reason: "consumed_without_booking",
      presentation: ctx.studio.presentation,
    };
  }
  if (booked.ok) {
    await clearCapability();
    const tz = ctx.studio.presentation.studioTimezone;
    const at = new Date(startsAt);
    return deriveInvitationViewState({
      resolve: ctx.resolve,
      presentation: ctx.studio.presentation,
      proof: { kind: "proven" },
      slots: [],
      booked: {
        startLabel: localTimeString12h(at, tz),
        dateLabel: localDateString(at, tz),
      },
      declined: false,
    });
  }
  if (!booked.ok && booked.code === "invitation_refused") {
    const tz = ctx.studio.presentation.studioTimezone;
    const inScope = slotWithinScope(ctx.resolve.invitation.scope, tz, {
      start: startsAt,
      end: startsAt,
      startLabel: "",
    });
    if (inScope) return proofLapsedState(ctx.resolve, ctx.studio);
  }

  return offerState(
    rawToken,
    ctx.resolve,
    ctx.studio,
    { kind: "proven" },
    bookingRefusalFor(booked),
  );
}

function bookingRefusalFor(result: {
  ok: false;
  code?: string;
}): BookingRefusal {
  switch (result.code) {
    case "slot_taken":
      return "slot_taken";
    case "invitation_refused":
      return "not_permitted";
    default:
      return "unavailable";
  }
}

const PLACEHOLDER: OfferPresentation = {
  studioName: "",
  serviceName: "",
  serviceDurationMinutes: 0,
  studioTimezone: "UTC",
};
