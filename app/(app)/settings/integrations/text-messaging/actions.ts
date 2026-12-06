"use server";

import { revalidatePath } from "next/cache";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createProvisioningStore } from "@/lib/sms/provisioning-store";
import { createOwnerConsentRecorder } from "@/lib/sms/owner-consent";
import {
  checkOwnerTestVerification,
  createTestVerificationStore,
  pickerVerificationProvider,
  startOwnerTestVerification,
} from "@/lib/sms/test-phone-verification";
import { studioMaySendSms } from "@/lib/sms/studio-allowlist";
import { studioSmsPaused } from "@/lib/sms/studio-pause";
import { fakeSmsProvisioningProvider, twilioCampaignStatusReader, twilioProvisioningProvider } from "@/lib/sms/provider";
import {
  pickerConnect,
  pickerProviderKind,
  pickerSearch,
  pickerSelect,
  type PickerContext,
} from "@/lib/sms/sender-picker";
import { pickerMessage, testCodeMessage, type PickerActionState, type TestCodeState } from "@/lib/sms/sender-picker-copy";
import { syncStudioCampaignBinding } from "@/lib/sms/campaign-binding-sync";

// HON-93 (e): the owner selects a new sending number or connects one the studio already holds. Owner-only here AND in the database
// (0191's claim re-derives the role from the signed-in user). The provider is the one this deployment allows (lib/sms/sender-picker.ts),
// and null means "not switched on": nothing is claimed. The service-role client exists only inside these actions, for 0191's
// service_role-only commands; it is never returned or passed to the page.

async function context(): Promise<PickerContext | PickerActionState> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.user_id) {
    return { ok: false, message: pickerMessage({ ok: false, reason: "not_owner" }) };
  }
  const kind = pickerProviderKind(process.env);
  const admin = createAdminClient();
  return {
    actor: { role: practitioner.role, userId: practitioner.user_id, studioId: studio.id, studioName: studio.name },
    env: process.env,
    provider: kind === "live" ? twilioProvisioningProvider : kind === "fake" ? fakeSmsProvisioningProvider() : null,
    store: createProvisioningStore(admin),
    consents: createOwnerConsentRecorder(admin),
    testVerifications: createTestVerificationStore(admin),
  };
}

const text = (form: FormData, key: string) => {
  const v = form.get(key);
  return typeof v === "string" ? v : "";
};

/** Exactly "yes" for each statement; anything else is no consent (the server refuses with consent_required). */
const consent = (form: FormData) => ({
  testText: text(form, "consentTestText") === "yes",
  clientsOptIn: text(form, "consentClientsOptIn") === "yes",
});

/** The texting name and HELP contact, and exactly "yes" for their explicit confirmation. */
const identity = (form: FormData) => ({
  displayName: text(form, "smsDisplayName"),
  helpContact: text(form, "helpContact"),
  confirmed: text(form, "confirmIdentity") === "yes",
});

/**
 * HON-93 slice 3 (b): one carrier-approval check right after a number is set up, so the page can say "waiting for carrier approval"
 * at once instead of after the daily sweep. LIVE provider only: the fake would record "no campaign". Best effort: the owner's action has
 * already succeeded, and a failed check writes nothing and raises its own ops alert, so nothing here may fail the action.
 */
async function checkCampaignAfterSetup(studioId: string): Promise<void> {
  if (pickerProviderKind(process.env) !== "live") return;
  try {
    await syncStudioCampaignBinding({ admin: createAdminClient(), provider: twilioCampaignStatusReader, studioId });
  } catch {
    // The daily sweep checks again.
  }
}

export async function searchSenderNumbersAction(_prev: PickerActionState, form: FormData): Promise<PickerActionState> {
  const ctx = await context();
  if (!("actor" in ctx)) return ctx;
  const out = await pickerSearch(ctx, { country: text(form, "country"), areaCode: text(form, "areaCode").trim() || null });
  if (!out.ok) return { ok: false, message: pickerMessage(out) };
  return {
    ok: true,
    message: out.candidates.length ? null : "No numbers are available for that area code. Try another.",
    candidates: out.candidates.map((c) => ({ phoneNumber: c.phoneNumber, formatted: c.formatted, locality: c.locality, region: c.region })),
    country: text(form, "country").trim().toUpperCase(),
    areaCode: text(form, "areaCode").trim() || null,
  };
}

export async function selectSenderNumberAction(_prev: PickerActionState, form: FormData): Promise<PickerActionState> {
  const ctx = await context();
  if (!("actor" in ctx)) return ctx;
  const out = await pickerSelect(ctx, {
    country: text(form, "country"),
    areaCode: text(form, "areaCode").trim() || null,
    phoneNumber: text(form, "phoneNumber"),
    testDestination: text(form, "testDestination"),
    testVerificationId: text(form, "testVerificationId"),
    consent: consent(form),
    identity: identity(form),
  });
  if (out.ok) await checkCampaignAfterSetup(ctx.actor.studioId);
  revalidatePath("/settings/integrations/text-messaging");
  return { ok: out.ok, message: pickerMessage(out) };
}

export async function connectSenderNumberAction(_prev: PickerActionState, form: FormData): Promise<PickerActionState> {
  const ctx = await context();
  if (!("actor" in ctx)) return ctx;
  const out = await pickerConnect(ctx, {
    country: text(form, "country"),
    phoneNumber: text(form, "phoneNumber"),
    messagingServiceSid: text(form, "messagingServiceSid"),
    testDestination: text(form, "testDestination"),
    testVerificationId: text(form, "testVerificationId"),
    consent: consent(form),
    identity: identity(form),
  });
  if (out.ok) await checkCampaignAfterSetup(ctx.actor.studioId);
  revalidatePath("/settings/integrations/text-messaging");
  return { ok: out.ok, message: pickerMessage(out) };
}

/**
 * Sam, 6 Dec; OPS, 6 Dec: Twilio Verify texts a one-time code to the number the owner typed, before any test text. Owner only; Hone's own
 * rate limits per studio and per number in 0429; the number is stored only as an HMAC and no code is stored at all. With live Verify
 * unarmed (pickerVerificationProvider is null), nothing is stored or sent.
 */
export async function sendTestNumberCodeAction(phone: string): Promise<TestCodeState> {
  const ctx = await context();
  if (!("actor" in ctx)) return { ok: false, message: testCodeMessage({ ok: false, reason: "not_owner" }) };
  const provider = ctx.provider ? pickerVerificationProvider() : null;
  if (!provider) return { ok: false, message: testCodeMessage({ ok: false, reason: "sender_not_ready" }) };
  const out = await startOwnerTestVerification({
    store: ctx.testVerifications,
    provider,
    // #1998's fail-closed studio allowlist and 0427's operator pause (a read error counts as paused), before anything is stored or sent.
    studioMaySend: async (studioId: string) => studioMaySendSms(studioId) && !(await studioSmsPaused(studioId)),
    env: ctx.env,
    studioId: ctx.actor.studioId,
    ownerUserId: ctx.actor.userId,
    phone: typeof phone === "string" ? phone : "",
  });
  if (!out.ok) return { ok: false, message: testCodeMessage(out) };
  return { ok: true, message: testCodeMessage({ ok: true, step: "sent" }), verificationId: out.verificationId };
}

export async function checkTestNumberCodeAction(input: { verificationId: string; phone: string; code: string }): Promise<TestCodeState> {
  const ctx = await context();
  if (!("actor" in ctx)) return { ok: false, message: testCodeMessage({ ok: false, reason: "not_owner" }) };
  const provider = ctx.provider ? pickerVerificationProvider() : null;
  if (!provider) return { ok: false, message: testCodeMessage({ ok: false, reason: "sender_not_ready" }) };
  const verificationId = typeof input?.verificationId === "string" ? input.verificationId : "";
  const out = await checkOwnerTestVerification({
    store: ctx.testVerifications,
    provider,
    env: ctx.env,
    studioId: ctx.actor.studioId,
    ownerUserId: ctx.actor.userId,
    verificationId,
    phone: typeof input?.phone === "string" ? input.phone : "",
    code: typeof input?.code === "string" ? input.code : "",
  });
  if (!out.ok) return { ok: false, message: testCodeMessage(out) };
  return { ok: true, message: testCodeMessage({ ok: true, step: "verified" }), verificationId, verified: true };
}
