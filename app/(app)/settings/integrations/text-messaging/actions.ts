"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { after } from "next/server";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { limitTokenRoute } from "@/lib/rate-limit/public";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { createProvisioningStore } from "@/lib/sms/provisioning-store";
import { createOwnerConsentRecorder } from "@/lib/sms/owner-consent";
import {
  checkOwnerTestVerification,
  createTestVerificationStore,
  pickerVerificationProvider,
  startOwnerTestVerification,
} from "@/lib/sms/test-phone-verification";
import { ownNumberPath } from "@/lib/sms/own-number-countries";
import { accountForSetup, studioStatusReader, studioTwilioAccount } from "@/lib/sms/studio-twilio";
import { statusReadsOpen, type TwilioAccount } from "@/lib/sms/twilio-account";
import { studioMaySetUpTexts } from "@/lib/sms/studio-allowlist";
import { studioSmsPaused } from "@/lib/sms/studio-pause";
import {
  fakeSmsProvisioningProvider,
  twilioCustomerProfileProvider,
  twilioProvisioningProvider,
  twilioTollfreeInquiryStarter,
} from "@/lib/sms/provider";
import {
  pickerConnect,
  pickerProviderKind,
  pickerRefusal,
  pickerSearch,
  pickerSelect,
  type PickerContext,
} from "@/lib/sms/sender-picker";
import { pickerMessage, setupNeedsHone, SIMULATED_PASS_CODE, testCodeMessage, type PickerActionState, type SetupFieldErrors, type TestCodeRefusal, type TestCodeState } from "@/lib/sms/sender-picker-copy";
import { sendTextingEmails } from "@/lib/email/send-texting-email";
import { syncStudioCampaignBinding, tellHone } from "@/lib/sms/campaign-binding-sync";
import { readOwnSenderReading } from "@/lib/sms/sender-approval-read";
import { readOwnSenderRecovery } from "@/lib/sms/sender-setup-recovery";
import { readOwnStudioSmsSender } from "@/lib/sms/sender-status";
import { verificationEnv } from "@/lib/sms/setup-availability";
import { ownNumberErrors } from "./setup-fields";
import { openTollFreeForm } from "@/lib/sms/toll-free-form";
import { saveTextChoice } from "@/lib/sms/text-choice";
import { textChoiceFrom } from "@/lib/sms/text-kinds";
import { verificationStartMessage } from "@/lib/sms/toll-free-verification";
import {
  approvedProfileSid,
  createCustomerProfileStore,
  customerProfileMessage,
  refreshCustomerProfile,
  startCustomerProfile,
} from "@/lib/sms/customer-profile";


const CLAIM_BOUND: ReadonlySet<string> = new Set(["provisioning", "error", "awaiting_verification", "active", "suspended", "releasing"]);

type ActionContext = PickerContext & { admin: ReturnType<typeof createAdminClient>; providerKind: "live" | "fake" | null };

const ACCOUNT_REFUSAL = { busy: "account_busy", stopped: "account_stopped", unavailable: "account_unavailable", country_not_confirmed: "country_not_confirmed" } as const;

async function context(): Promise<ActionContext | PickerActionState> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.user_id) {
    return { ok: false, message: pickerMessage({ ok: false, reason: "not_owner" }) };
  }
  const admin = createAdminClient();
  const [jurisdiction, sender, requestHeaders] = await Promise.all([
    getStudioPaymentJurisdiction(studio.id),
    createClient().then((supabase) => readOwnStudioSmsSender(supabase, studio.id)),
    headers(),
  ]);
  const confirmedCountry = jurisdiction.ok ? jurisdiction.jurisdiction.country : null;
  // Security: every own-number action starts here, so a refused country reaches no provider, claim or code.
  if (!ownNumberPath(confirmedCountry)) {
    return { ok: false, message: pickerMessage({ ok: false, reason: confirmedCountry ? "own_number_not_offered" : "country_not_confirmed" }) };
  }
  const kind = pickerProviderKind(process.env);
  const actor = { role: practitioner.role, userId: practitioner.user_id, studioId: studio.id, studioCreatedAt: studio.created_at, studioName: studio.name };
  const refused = pickerRefusal({ actor, provider: kind });
  if (refused || !kind) return { ok: false, message: pickerMessage({ ok: false, reason: refused ?? "not_available" }) };
  // Constraint: a studio's subaccount is made at its owner's first step here, never at sign-up.
  const made = await accountForSetup({ admin, studioId: studio.id, kind, holdsNumber: !sender.ok || (sender.sender?.status !== "released" && Boolean(sender.sender?.phone_number)) });
  if (!made.ok) {
    if (made.reason === "stopped") await tellHone(studio.id, { why: "account_stopped", codes: [] });
    return { ok: false, message: pickerMessage({ ok: false, reason: ACCOUNT_REFUSAL[made.reason] }) };
  }
  const account: TwilioAccount = made.account;
  return {
    admin,
    providerKind: kind,
    confirmedCountry,
    // Security: an unreadable sender counts as a held claim, so the claim's write-once rule decides.
    holdsClaim: !sender.ok || (sender.sender !== null && CLAIM_BOUND.has(sender.sender.status)),
    rateLimit: (action) =>
      limitTokenRoute({ routeClass: action === "refresh" ? "sms_number_refresh" : "sms_number_submit", token: studio.id, headers: requestHeaders }),
    actor,
    env: process.env,
    provider: kind === "live" ? twilioProvisioningProvider(account) : fakeSmsProvisioningProvider(studio.id),
    store: createProvisioningStore(admin, account),
    consents: createOwnerConsentRecorder(admin),
    testVerifications: createTestVerificationStore(admin),
  };
}

function customerProfileProviderFor(form: { kind: "live" | "fake"; account: TwilioAccount }, studioId: string) {
  return form.kind === "live" ? twilioCustomerProfileProvider(form.account) : fakeSmsProvisioningProvider(studioId);
}

const text = (form: FormData, key: string) => {
  const v = form.get(key);
  return typeof v === "string" ? v : "";
};

const consent = (form: FormData) => ({
  testText: text(form, "consentTestText") === "yes",
  clientsOptIn: text(form, "consentClientsOptIn") === "yes",
});

// Constraint: the first consent statement confirms the details, so the server reads that tick as the confirmation.
const identity = (form: FormData) => ({
  displayName: text(form, "smsDisplayName"),
  helpContact: text(form, "helpContact"),
  confirmed: consent(form).clientsOptIn,
});

const refusedCode = (reason: TestCodeRefusal): TestCodeState => ({ ok: false, message: testCodeMessage({ ok: false, reason }), reason });

const FIELD_REFUSALS: ReadonlySet<string> = new Set(["identity_invalid", "identity_not_confirmed", "consent_required"]);
function refusedFields(out: { ok: boolean; reason?: string }, form: FormData): { fieldErrors?: SetupFieldErrors } {
  return !out.ok && FIELD_REFUSALS.has(out.reason ?? "") ? { fieldErrors: ownNumberErrors(form) } : {};
}

async function textingNow(out: { ok: boolean }, studioId: string): Promise<"shared" | "none" | "paused"> {
  if (!out.ok) return "none";
  try {
    return (await readOwnSenderReading(createAdminClient(), studioId, null)).texting;
  } catch {
    return "none";
  }
}

// Constraint: the studio's own account is asked; null means that account is closed or disagrees with the sender.
async function answerCheck(admin: ReturnType<typeof createAdminClient>, studioId: string): Promise<(() => Promise<boolean>) | null> {
  const reader = await studioStatusReader(admin, studioId);
  return reader && (async () => {
    const recorded = (await syncStudioCampaignBinding({ admin, ...reader, studioId })).result === "recorded";
    if (recorded) after(() => sendTextingEmails({ studioId, reminders: false }));
    return recorded;
  });
}

const CHOICE_NOT_SAVED = "Your choice of texts didn't save. Try again.";

// Constraint: saved before anything is set up, so a number is never approved without the choice its owner made.
async function choiceRefused(admin: ReturnType<typeof createAdminClient>, studioId: string, form: FormData): Promise<PickerActionState | null> {
  const choice = textChoiceFrom(form);
  return choice && (await saveTextChoice(admin, studioId, choice)) === "failed" ? { ok: false, message: CHOICE_NOT_SAVED } : null;
}

export async function saveTextChoiceAction(_prev: { ok: boolean; message: string | null }, form: FormData): Promise<{ ok: boolean; message: string | null }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  const choice = textChoiceFrom(form);
  if (practitioner.role !== "owner") return { ok: false, message: "Only the studio owner can choose the texts." };
  if (!choice) return { ok: false, message: CHOICE_NOT_SAVED };
  const saved = await saveTextChoice(createAdminClient(), studio.id, choice);
  if (saved === "failed") return { ok: false, message: CHOICE_NOT_SAVED };
  revalidatePath("/settings/integrations/text-messaging");
  return saved === "saved" ? { ok: true, message: "Saved." } : { ok: false, message: "Your number is already approved. Change your texts on this page." };
}

export async function stopTextingRemindersAction(): Promise<void> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return;
  const { error } = await createAdminClient().rpc("stop_studio_texting_reminders", { p_studio: studio.id });
  if (error) throw new Error("texting_reminders_not_stopped");
  revalidatePath("/settings/integrations/text-messaging");
}

async function checkCampaignAfterSetup(studioId: string): Promise<void> {
  try {
    await (await answerCheck(createAdminClient(), studioId))?.();
  } catch {
  }
}

export async function searchSenderNumbersAction(_prev: PickerActionState, form: FormData): Promise<PickerActionState> {
  const ctx = await context();
  if (!("actor" in ctx)) return ctx;
  const page = Number(text(form, "page") || "0");
  const out = await pickerSearch(ctx, { country: text(form, "country"), areaCode: text(form, "areaCode").trim() || null, page });
  if (!out.ok) return { ok: false, message: pickerMessage(out) };
  const typedAreaCode = text(form, "areaCode").trim();
  const noneFound = typedAreaCode
    ? `No numbers are available in area code ${typedAreaCode} right now. Try another area code, or leave it blank.`
    : "No numbers are available right now. Try again in a few minutes.";
  return {
    ok: true,
    message: out.candidates.length ? null : noneFound,
    candidates: out.candidates.map((c) => ({ phoneNumber: c.phoneNumber, formatted: c.formatted, locality: c.locality, region: c.region })),
    country: ctx.confirmedCountry ?? undefined,
    areaCode: typedAreaCode || null,
    page,
    hasMore: out.hasMore,
  };
}

export async function selectSenderNumberAction(_prev: PickerActionState, form: FormData): Promise<PickerActionState> {
  const ctx = await context();
  if (!("actor" in ctx)) return ctx;
  const refused = await choiceRefused(ctx.admin, ctx.actor.studioId, form);
  if (refused) return refused;
  const out = await pickerSelect({ ...ctx, recoverLocal: async () => {
    const { studioId, userId } = ctx.actor;
    const read = await readOwnStudioSmsSender(await createClient(), studioId);
    if (!read.ok || !read.sender) return null;
    const recovery = await readOwnSenderRecovery(ctx.admin, read, studioId, userId);
    const attempt = recovery?.attempt;
    return attempt?.method === "claimed" && attempt.country === "US"
      ? { senderId: read.sender.id, phoneNumber: attempt.phoneNumber, areaCode: attempt.areaCode }
      : null;
  } }, {
    country: text(form, "country"),
    areaCode: text(form, "areaCode").trim() || null,
    phoneNumber: text(form, "phoneNumber"),
    testDestination: text(form, "testDestination"),
    testVerificationId: text(form, "testVerificationId"),
    consent: consent(form),
    identity: identity(form),
  });
  if (!out.ok && out.result === "refused" && out.reason === "number_taken") {
    revalidatePath("/settings/integrations/text-messaging");
    return { ok: false, message: pickerMessage(out), taken: text(form, "phoneNumber") };
  }
  if (out.ok) await checkCampaignAfterSetup(ctx.actor.studioId);
  if (setupNeedsHone(out)) await tellHone(ctx.actor.studioId, { why: "setup_stopped", codes: [] });
  revalidatePath("/settings/integrations/text-messaging");
  return { ok: out.ok, message: pickerMessage(out, await textingNow(out, ctx.actor.studioId)), ...refusedFields(out, form) };
}

export async function connectSenderNumberAction(_prev: PickerActionState, form: FormData): Promise<PickerActionState> {
  const ctx = await context();
  if (!("actor" in ctx)) return ctx;
  return connectNumber(ctx, form, {
    country: text(form, "country"),
    phoneNumber: text(form, "phoneNumber"),
    messagingServiceSid: text(form, "messagingServiceSid"),
  });
}

export async function retrySavedSenderNumberAction(_prev: PickerActionState, form: FormData): Promise<PickerActionState> {
  const ctx = await context();
  if (!("actor" in ctx)) return ctx;
  if (!ctx.provider) return { ok: false, message: pickerMessage({ ok: false, reason: "not_available" }) };
  const { studioId, userId } = ctx.actor;
  const refused = await choiceRefused(ctx.admin, studioId, form);
  if (refused) return refused;
  const read = await readOwnStudioSmsSender(await createClient(), studioId);
  const recovery = await readOwnSenderRecovery(ctx.admin, read, studioId, userId);
  if (!read.ok || !read.sender || !recovery?.messagingServiceSid || recovery.attempt.method !== "saved") {
    return { ok: false, message: "This sender setup is no longer available to retry. Reload to see its current status." };
  }
  const savedRetry = {
    senderId: read.sender.id, phoneNumber: recovery.attempt.phoneNumber,
    messagingServiceSid: recovery.messagingServiceSid,
  };
  return connectNumber({ ...ctx, savedRetry }, form, {
    country: recovery.attempt.country,
    phoneNumber: recovery.attempt.phoneNumber,
    messagingServiceSid: recovery.messagingServiceSid,
  });
}

async function connectNumber(
  ctx: PickerContext,
  form: FormData,
  number: { country: string; phoneNumber: string; messagingServiceSid: string },
): Promise<PickerActionState> {
  const out = await pickerConnect(ctx, {
    ...number,
    testDestination: text(form, "testDestination"),
    testVerificationId: text(form, "testVerificationId"),
    consent: consent(form),
    identity: identity(form),
  });
  if (out.ok) await checkCampaignAfterSetup(ctx.actor.studioId);
  if (setupNeedsHone(out)) await tellHone(ctx.actor.studioId, { why: "setup_stopped", codes: [] });
  revalidatePath("/settings/integrations/text-messaging");
  return { ok: out.ok, message: pickerMessage(out, await textingNow(out, ctx.actor.studioId)), ...refusedFields(out, form) };
}

const ownerCodeProvider = (ctx: ActionContext) => pickerVerificationProvider(pickerProviderKind(ctx.env));

export async function sendTestNumberCodeAction(phone: string): Promise<TestCodeState> {
  const ctx = await context();
  if (!("actor" in ctx)) return { ok: false, message: ctx.message };
  const provider = ctx.provider ? ownerCodeProvider(ctx) : null;
  if (!provider) return refusedCode("sender_not_ready");
  const out = await startOwnerTestVerification({
    store: ctx.testVerifications,
    provider,
    studioMaySend: async (studioId: string) => studioMaySetUpTexts(ctx.actor) && !(await studioSmsPaused(studioId)),
    phoneSuppression: (e164: string) => lookupPhoneWideSuppression(ctx.admin, e164),
    env: ctx.env,
    studioId: ctx.actor.studioId,
    ownerUserId: ctx.actor.userId,
    phone: typeof phone === "string" ? phone : "",
  });
  if (!out.ok) return refusedCode(out.reason);
  const simulated = ctx.providerKind === "fake";
  return {
    ok: true,
    message: testCodeMessage({ ok: true, step: simulated ? "simulated" : "sent" }),
    verificationId: out.verificationId,
    ...(simulated ? { simulation: { passCode: SIMULATED_PASS_CODE } } : {}),
  };
}

export async function checkTestNumberCodeAction(input: { verificationId: string; phone: string; code: string }): Promise<TestCodeState> {
  const ctx = await context();
  if (!("actor" in ctx)) return { ok: false, message: ctx.message };
  const provider = ctx.provider ? ownerCodeProvider(ctx) : null;
  if (!provider) return refusedCode("sender_not_ready");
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
  if (!out.ok) return refusedCode(out.reason);
  return { ok: true, message: testCodeMessage({ ok: true, step: "verified" }), verificationId, verified: true };
}

// Security: toll-free forms and business profiles are filed in the studio's own subaccount only.
async function formAccount(admin: ReturnType<typeof createAdminClient>, studioId: string): Promise<{ kind: "live" | "fake"; account: TwilioAccount } | null> {
  const account = await studioTwilioAccount(admin, studioId);
  const kind = pickerProviderKind(process.env);
  return account?.owner === "hone" && kind ? { kind, account } : null;
}

export type TollFreeVerificationStart = { ok: true; synthetic: true } | { ok: true; sessionId: string; sessionToken: string } | { ok: false; message: string; changed?: boolean };

export async function startTollFreeVerificationAction(businessType: string): Promise<TollFreeVerificationStart> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, message: verificationStartMessage("not_owner") };
  const [smsRead, requestHeaders] = await Promise.all([createClient().then((supabase) => readOwnStudioSmsSender(supabase, studio.id)), headers()]);
  const admin = createAdminClient();
  const form = await formAccount(admin, studio.id);
  const out = await openTollFreeForm({
    admin,
    actor: { role: practitioner.role, studioId: studio.id },
    sender: smsRead.ok ? smsRead.sender : null,
    starter: !form ? null : form.kind === "live" ? twilioTollfreeInquiryStarter(form.account) : fakeSmsProvisioningProvider(studio.id),
    reader: form?.kind === "live" ? await studioStatusReader(admin, studio.id) : null,
    env: verificationEnv(form?.kind ?? null),
    businessType,
    approvedCustomerProfileSid: async () => approvedProfileSid(await createCustomerProfileStore(admin).read(studio.id)),
    rateLimit: () => limitTokenRoute({ routeClass: "sms_number_refresh", token: studio.id, headers: requestHeaders }),
  });
  if (!out.ok) return { ok: false, message: verificationStartMessage(out.reason), changed: out.changed };
  return form?.kind === "fake" ? { ok: true, synthetic: true } : out;
}

export async function refreshTollFreeVerificationAction(): Promise<{ ok: boolean }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false };
  try {
    const check = await answerCheck(createAdminClient(), studio.id);
    if (!check) return { ok: false };
    const ok = await check();
    revalidatePath("/settings/integrations/text-messaging");
    return { ok };
  } catch {
    return { ok: false };
  }
}

// Constraint: seven days are short, so opening the page asks Twilio again, at most every ten minutes.
export async function checkCarrierAnswerAction(): Promise<{ ok: boolean; message?: string }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, message: verificationStartMessage("not_owner") };
  try {
    const check = await answerCheck(createAdminClient(), studio.id);
    if (!check) return { ok: false };
    const allowed = await limitTokenRoute({ routeClass: "sms_answer_check", token: studio.id, headers: await headers() });
    return { ok: allowed.allowed && (await check()) };
  } catch {
    return { ok: false };
  }
}

export async function startCustomerProfileAction(): Promise<TollFreeVerificationStart> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, message: customerProfileMessage("not_owner") };
  const smsRead = await createClient().then((supabase) => readOwnStudioSmsSender(supabase, studio.id));
  const admin = createAdminClient();
  const form = await formAccount(admin, studio.id);
  const out = await startCustomerProfile({
    actor: { role: practitioner.role, studioId: studio.id },
    sender: smsRead.ok ? smsRead.sender : null,
    store: createCustomerProfileStore(admin),
    provider: !form ? null : customerProfileProviderFor(form, studio.id),
    env: verificationEnv(form?.kind ?? null),
  });
  revalidatePath("/settings/integrations/text-messaging");
  if (!out.ok) return { ok: false, message: customerProfileMessage(out.reason) };
  return form?.kind === "fake" ? { ok: true, synthetic: true } : out;
}

export async function refreshCustomerProfileAction(): Promise<{ ok: boolean }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false };
  const admin = createAdminClient();
  const account = await studioTwilioAccount(admin, studio.id);
  if (account?.owner !== "hone" || !statusReadsOpen(account)) return { ok: false };
  const out = await refreshCustomerProfile({
    actor: { role: practitioner.role, studioId: studio.id },
    store: createCustomerProfileStore(admin),
    provider: twilioCustomerProfileProvider(account),
  });
  revalidatePath("/settings/integrations/text-messaging");
  return { ok: out.ok };
}
