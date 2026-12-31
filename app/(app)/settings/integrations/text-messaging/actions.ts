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
import { createOwnerConsentRecorder, type ReviewedSender } from "@/lib/sms/owner-consent";
import {
  checkOwnerTestVerification,
  createTestVerificationStore,
  pickerVerificationProvider,
  startOwnerTestVerification,
} from "@/lib/sms/test-phone-verification";
import { ownNumberServiceOpen } from "@/lib/sms/setup-availability";
import { readUsTextingEntitlement } from "@/lib/sms/us-texting-entitlement";
import { usOwnerAccess, type UsSetupAccess } from "@/lib/sms/us-texting-access";
import { planForHeldNumber, planForNewNumber } from "@/lib/sms/number-plan";
import { ownNumberPath } from "@/lib/sms/own-number-countries";
import { normalizePhoneForSms } from "@/lib/sms/phone";
import { pathForNumber } from "@/lib/sms/texting-setup-view";
import { readStudioSmsCountry } from "@/lib/sms/studio-country";
import { accountForSetup, studioStatusReader, studioTwilioAccount } from "@/lib/sms/studio-twilio";
import { honeRegistrationOpen, sameAccount, sendingOpen, statusReadsOpen, type TwilioAccount } from "@/lib/sms/twilio-account";
import { numberInScope, studioMaySetUpTexts } from "@/lib/sms/studio-allowlist";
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
  pickerSearchInputs,
  pickerSelect,
  type PickerContext,
} from "@/lib/sms/sender-picker";
import { pickerMessage, setupNeedsHone, testCodeMessage, type PickerActionState, type SetupFieldErrors, type TestCodeRefusal, type TestCodeState } from "@/lib/sms/sender-picker-copy";
import { sendTextingEmails } from "@/lib/email/send-texting-email";
import { syncStudioCampaignBinding, tellHone } from "@/lib/sms/campaign-binding-sync";
import { readOwnSenderReading } from "@/lib/sms/sender-approval-read";
import { readOwnSenderRecovery } from "@/lib/sms/sender-setup-recovery";
import { readOwnStudioSmsSender } from "@/lib/sms/sender-status";
import { shownAgreement } from "./setup-agreement";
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

type ActionContext = PickerContext & { admin: ReturnType<typeof createAdminClient> };

const ACCOUNT_REFUSAL = { busy: "account_busy", stopped: "account_stopped", unavailable: "account_unavailable", country_not_confirmed: "country_not_confirmed", no_paid_plan: "no_paid_plan", plan_unreadable: "plan_unreadable" } as const;

type SetupRequest = "select" | "connect" | "retry" | "verify" | Parameters<typeof pickerSearchInputs>[1];

const REVIEW_AGREEMENT = "Reload to review your studio, number and current SMS Terms before continuing.";

async function context(request: SetupRequest, form?: FormData): Promise<ActionContext | PickerActionState> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.active || !practitioner.user_id || practitioner.studio_id !== studio.id) {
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
  const currentPath = ownNumberPath(confirmedCountry);
  if (!currentPath) {
    return { ok: false, message: pickerMessage({ ok: false, reason: confirmedCountry ? "own_number_not_offered" : "country_not_confirmed" }) };
  }
  const kind = pickerProviderKind(process.env);
  if (!kind) return { ok: false, message: pickerMessage({ ok: false, reason: "not_available" }) };
  const eligibility = await usOwnerAccess(admin, studio.id, practitioner.user_id, "setup");
  if (eligibility.kind === "denied") {
    const reason = eligibility.reason === "unreadable" ? "plan_unreadable" : eligibility.reason === "no_plan" ? "no_paid_plan" : "not_available";
    return { ok: false, message: pickerMessage({ ok: false, reason }) };
  }
  const access = eligibility.kind === "managed" ? eligibility.access : undefined;
  if (access && (!sender.ok || request === "verify" || request === "connect" || !ownNumberServiceOpen())) {
    return { ok: false, message: pickerMessage({ ok: false, reason: "not_available" }) };
  }
  const actor = {
    role: practitioner.role, userId: practitioner.user_id, studioId: studio.id, studioCreatedAt: studio.created_at, studioName: studio.name,
    ...(access ? { usAccess: access } : {}),
  };
  const refused = pickerRefusal({ actor, provider: kind });
  if (refused) return { ok: false, message: pickerMessage({ ok: false, reason: refused }) };
  let reviewedSender: ReviewedSender | null = null;
  const recovered: Pick<PickerContext, "savedRetry" | "recoverLocal"> = {};
  if (request === "select" || request === "connect" || request === "retry") {
    const changed = { ok: false, message: REVIEW_AGREEMENT } as const;
    if (!form || typeof form.getAll !== "function" || typeof form.get !== "function") return changed;
    const owner = practitioner.user_id;
    const number = normalizePhoneForSms(text(form, "phoneNumber"));
    const country = text(form, "country").trim().toUpperCase();
    if (request !== "retry" && (!number || form.getAll("phoneNumber").length !== 1 ||
        form.getAll("country").length > 1 || (country && country !== confirmedCountry))) return changed;
    const fresh = request !== "retry" && pathForNumber(number) === currentPath &&
      shownAgreement(form, studio.id, owner, currentPath, null);
    // Security: a second tab must not replace the identity of a claim that has already started.
    if (fresh && (!sender.ok || (sender.sender !== null && sender.sender.status !== "off" && sender.sender.status !== "released"))) {
      return changed;
    }
    if (!fresh) {
      if (request === "connect" || !sender.ok || !sender.sender) return changed;
      const recovery = await readOwnSenderRecovery(admin, sender, studio.id, owner);
      if (!recovery || recovery.attempt.country !== confirmedCountry) return changed;
      const attempt = recovery.attempt;
      reviewedSender = { id: sender.sender.id, updated_at: sender.sender.updated_at };
      const path = pathForNumber(attempt.phoneNumber);
      if ((access && path !== currentPath) || !shownAgreement(form, studio.id, owner, path, attempt, reviewedSender)) return changed;
      if (request === "retry") {
        if (attempt.method !== "saved" || !recovery.messagingServiceSid) return changed;
        recovered.savedRetry = {
          senderId: sender.sender.id, phoneNumber: attempt.phoneNumber, messagingServiceSid: recovery.messagingServiceSid,
        };
      } else {
        if (attempt.method !== "claimed" || attempt.phoneNumber !== number) return changed;
        const senderId = sender.sender.id;
        recovered.recoverLocal = async () => ({ senderId, phoneNumber: attempt.phoneNumber, areaCode: attempt.areaCode });
      }
    }
    const ticks = consent(form);
    if (!ticks.testText || !ticks.clientsOptIn ||
        form.getAll("consentTestText").length !== 1 || form.getAll("consentClientsOptIn").length !== 1) {
      return { ok: false, message: pickerMessage({ ok: false, reason: "consent_required" }), fieldErrors: ownNumberErrors(form) };
    }
  }
  const limit: PickerContext["rateLimit"] = (action) =>
    limitTokenRoute({
      routeClass: action === "refresh" ? "sms_number_refresh" : "sms_number_submit",
      token: studio.id, headers: requestHeaders, ...(access && kind === "live" ? { managedSms: true } : {}),
    });
  // Constraint: a search consumes its one rate-limit slot before preparing any account.
  const search = typeof request !== "string";
  if (search) {
    const valid = pickerSearchInputs(confirmedCountry, request);
    if (!valid.ok) return { ok: false, message: pickerMessage(valid) };
  }
  const searchLimit = search ? await limit("refresh") : null;
  if (searchLimit && !searchLimit.allowed) return { ok: false, message: pickerMessage({ ok: false, reason: "rate_limited" }) };
  const authorize = async () => !!access && ownNumberServiceOpen() && pickerProviderKind(process.env) === kind
    && (await access.recheck("setup")) === "ok";
  const made = await accountForSetup({
    admin, studioId: studio.id, kind,
    holdsNumber: !sender.ok || (sender.sender?.status !== "released" && Boolean(sender.sender?.phone_number)),
    ...(access ? { managed: { access, ownerUserId: practitioner.user_id, search, authorize } } : {}),
  });
  if (!made.ok) {
    if (made.reason === "stopped") await tellHone(studio.id, { why: "account_stopped", codes: [] });
    return { ok: false, message: pickerMessage({ ok: false, reason: ACCOUNT_REFUSAL[made.reason] }) };
  }
  const account: TwilioAccount = made.account;
  return {
    admin,
    confirmedCountry,
    ...recovered,
    // Security: an unreadable sender counts as a held claim, so the claim's write-once rule decides.
    holdsClaim: !sender.ok || (sender.sender !== null && CLAIM_BOUND.has(sender.sender.status)),
    rateLimit: (action) => action === "refresh" && searchLimit ? Promise.resolve(searchLimit) : limit(action),
    planForPurchase: () => access ? access.recheck("purchase") : planForNewNumber(admin, studio.id),
    actor,
    env: process.env,
    provider: kind === "live" ? twilioProvisioningProvider(account, access ? authorize : undefined) : fakeSmsProvisioningProvider(),
    approvedStore: (agreement) => createProvisioningStore(
      admin, account, access, createOwnerConsentRecorder(admin).forClaim(agreement, reviewedSender),
    ),
    testVerifications: createTestVerificationStore(admin),
  };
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
  // Security: a local fake registration never consults live carrier state.
  if (pickerProviderKind(process.env) === "fake") return null;
  const reader = await studioStatusReader(admin, studioId);
  return reader && (async () => {
    const recorded = (await syncStudioCampaignBinding({ admin, ...reader, studioId })).result === "recorded";
    if (recorded) after(() => sendTextingEmails({ studioId, reminders: [] }));
    return recorded;
  });
}

const CHOICE_NOT_SAVED = "Your choice of texts didn't save. Try again.";
const CHOICE_CLOSED = "These text choices are no longer available. Reload to review your studio’s text settings.";

// Constraint: saved before anything is set up, so a number is never approved without the choice its owner made.
async function choiceRefused(admin: ReturnType<typeof createAdminClient>, studioId: string, form: FormData): Promise<PickerActionState | null> {
  const choice = textChoiceFrom(form);
  if (!choice) return null;
  const result = await saveTextChoice(admin, studioId, choice);
  return result === "saved" ? null : { ok: false, message: result === "not_open" ? CHOICE_CLOSED : CHOICE_NOT_SAVED };
}

export async function saveTextChoiceAction(_prev: { ok: boolean; message: string | null }, form: FormData): Promise<{ ok: boolean; message: string | null }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  // Constraint: saved choices cannot replace the independent launch decision.
  const choice = textChoiceFrom(form);
  if (practitioner.role !== "owner" || !practitioner.active || !practitioner.user_id || practitioner.studio_id !== studio.id) {
    return { ok: false, message: "Only the studio owner can choose the texts." };
  }
  if (!choice) return { ok: false, message: CHOICE_NOT_SAVED };
  const saved = await saveTextChoice(createAdminClient(), studio.id, choice);
  if (saved === "failed") return { ok: false, message: CHOICE_NOT_SAVED };
  revalidatePath("/settings/integrations/text-messaging");
  return saved === "saved" ? { ok: true, message: "Saved." } : { ok: false, message: CHOICE_CLOSED };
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
  const page = Number(text(form, "page") || "0");
  const input = { country: text(form, "country"), areaCode: text(form, "areaCode").trim() || null, page };
  const ctx = await context(input);
  if (!("actor" in ctx)) return ctx;
  const out = await pickerSearch(ctx, input);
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
  const ctx = await context("select", form);
  if (!("actor" in ctx)) return ctx;
  const refused = await choiceRefused(ctx.admin, ctx.actor.studioId, form);
  if (refused) return refused;
  const out = await pickerSelect(ctx, {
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
  const ctx = await context("connect", form);
  if (!("actor" in ctx)) return ctx;
  return connectNumber(ctx, form, {
    country: text(form, "country"),
    phoneNumber: text(form, "phoneNumber"),
    messagingServiceSid: text(form, "messagingServiceSid"),
  });
}

export async function retrySavedSenderNumberAction(_prev: PickerActionState, form: FormData): Promise<PickerActionState> {
  const ctx = await context("retry", form);
  if (!("actor" in ctx)) return ctx;
  if (!ctx.provider) return { ok: false, message: pickerMessage({ ok: false, reason: "not_available" }) };
  if (!ctx.savedRetry || !ctx.confirmedCountry) return { ok: false, message: REVIEW_AGREEMENT };
  const refused = await choiceRefused(ctx.admin, ctx.actor.studioId, form);
  if (refused) return refused;
  return connectNumber(ctx, form, {
    country: ctx.confirmedCountry,
    phoneNumber: ctx.savedRetry.phoneNumber,
    messagingServiceSid: ctx.savedRetry.messagingServiceSid,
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
  const ctx = await context("verify");
  if (!("actor" in ctx)) return { ok: false, message: ctx.message };
  const provider = ctx.provider ? ownerCodeProvider(ctx) : null;
  if (!provider) return refusedCode("sender_not_ready");
  const out = await startOwnerTestVerification({
    store: ctx.testVerifications,
    provider,
    studioMaySend: async (studioId: string) => studioMaySetUpTexts(ctx.actor) && !(await studioSmsPaused(studioId)),
    phoneSuppression: async (e164: string) => lookupPhoneWideSuppression(ctx.admin, e164, { account: (await studioTwilioAccount(ctx.admin, ctx.actor.studioId)) ?? undefined }),
    env: ctx.env,
    studioId: ctx.actor.studioId,
    ownerUserId: ctx.actor.userId,
    phone: typeof phone === "string" ? phone : "",
  });
  if (!out.ok) return refusedCode(out.reason);
  return { ok: true, message: testCodeMessage({ ok: true, step: "sent" }), verificationId: out.verificationId };
}

export async function checkTestNumberCodeAction(input: { verificationId: string; phone: string; code: string }): Promise<TestCodeState> {
  const ctx = await context("verify");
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
async function formAccount(
  admin: ReturnType<typeof createAdminClient>, studioId: string, ownerUserId: string | null,
): Promise<{ kind: "live" | "fake"; account: TwilioAccount; access?: UsSetupAccess } | null> {
  const kind = pickerProviderKind(process.env);
  if (!kind || !ownerUserId) return null;
  // Security: permission to correct a filing never authorizes a first submission.
  const gate = await usOwnerAccess(admin, studioId, ownerUserId, "correction");
  if (gate.kind === "denied" || (gate.kind === "legacy" && !numberInScope(studioId))) return null;
  if (!ownNumberPath(await readStudioSmsCountry(admin, studioId))) return null;
  const account = await studioTwilioAccount(admin, studioId);
  return account?.owner === "hone" ? { kind, account, ...(gate.kind === "managed" ? { access: gate.access } : {}) } : null;
}

// Security: recheck the account and owner at handoff even if the request began with permission.
async function canFileNow(
  admin: ReturnType<typeof createAdminClient>, account: TwilioAccount, access: UsSetupAccess, stage: "filing" | "correction",
): Promise<boolean> {
  const current = await studioTwilioAccount(admin, access.studioId);
  return !!current && sameAccount(current, account) && pickerProviderKind(process.env) === "live"
    && (await access.recheck(stage)) === "ok";
}

export type TollFreeVerificationStart = { ok: true; sessionId: string; sessionToken: string } | { ok: false; message: string; changed?: boolean };

export async function startTollFreeVerificationAction(businessType: string): Promise<TollFreeVerificationStart> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, message: verificationStartMessage("not_owner") };
  const [smsRead, requestHeaders] = await Promise.all([createClient().then((supabase) => readOwnStudioSmsSender(supabase, studio.id)), headers()]);
  const admin = createAdminClient();
  const form = await formAccount(admin, studio.id, practitioner.user_id);
  const reader = form?.kind === "live" ? await studioStatusReader(admin, studio.id) : null;
  const access = form?.access;
  if (access && form?.kind === "live" && (!reader || !sameAccount(reader.account, form.account))) {
    return { ok: false, message: verificationStartMessage("unavailable") };
  }
  const out = await openTollFreeForm({
    admin,
    actor: { role: practitioner.role, studioId: studio.id },
    sender: smsRead.ok ? smsRead.sender : null,
    access,
    starter: !form ? null : form.kind === "live" ? twilioTollfreeInquiryStarter(form.account,
      access ? (stage) => canFileNow(admin, form.account, access, stage) : undefined,
    ) : fakeSmsProvisioningProvider(),
    reader,
    env: process.env,
    businessType,
    approvedCustomerProfileSid: async () => approvedProfileSid(await createCustomerProfileStore(admin).read(studio.id)),
    rateLimit: () => limitTokenRoute({
      routeClass: "sms_number_refresh", token: studio.id, headers: requestHeaders,
      ...(access && form?.kind === "live" ? { managedSms: true } : {}),
    }),
  });
  return out.ok ? out : { ok: false, message: verificationStartMessage(out.reason), changed: out.changed };
}

async function ownerStatusLimit(
  admin: ReturnType<typeof createAdminClient>, studioId: string, routeClass: "sms_number_refresh" | "sms_answer_check",
): Promise<boolean> {
  const country = await readStudioSmsCountry(admin, studioId);
  const managed = country !== "CA" && (await readUsTextingEntitlement(admin, studioId, "status", null)) !== "legacy";
  if (!managed && routeClass === "sms_number_refresh") return true;
  return (await limitTokenRoute({
    routeClass, token: studioId, headers: await headers(), ...(managed ? { managedSms: true } : {}),
  })).allowed;
}

export async function refreshTollFreeVerificationAction(): Promise<{ ok: boolean }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false };
  try {
    const admin = createAdminClient();
    const check = await answerCheck(admin, studio.id);
    if (!check) return { ok: false };
    if (!(await ownerStatusLimit(admin, studio.id, "sms_number_refresh"))) return { ok: false };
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
    const admin = createAdminClient();
    const account = await studioTwilioAccount(admin, studio.id);
    // Security: opening Settings cannot contact a switched-off account. Status callbacks stay open.
    if (!account || (account.owner === "hone" && !honeRegistrationOpen() && !sendingOpen(account))) return { ok: false };
    const check = await answerCheck(admin, studio.id);
    if (!check) return { ok: false };
    const allowed = await ownerStatusLimit(admin, studio.id, "sms_answer_check");
    return { ok: allowed && (await check()) };
  } catch {
    return { ok: false };
  }
}

export async function startCustomerProfileAction(): Promise<TollFreeVerificationStart> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, message: customerProfileMessage("not_owner") };
  const smsRead = await createClient().then((supabase) => readOwnStudioSmsSender(supabase, studio.id));
  const admin = createAdminClient();
  const form = await formAccount(admin, studio.id, practitioner.user_id);
  // Security: an unsubmitted draft still needs first-filing permission.
  const access = form?.access;
  if (access && form?.kind === "live" && !(await limitTokenRoute({
    routeClass: "sms_number_submit", token: studio.id, headers: await headers(), managedSms: true,
  })).allowed) return { ok: false, message: verificationStartMessage("rate_limited") };
  let filing: "filing" | "correction" | undefined;
  const out = await startCustomerProfile({
    actor: { role: practitioner.role, studioId: studio.id },
    sender: smsRead.ok ? smsRead.sender : null,
    store: createCustomerProfileStore(admin),
    provider: form?.kind === "live" ? twilioCustomerProfileProvider(form.account,
      access ? async () => !!filing && canFileNow(admin, form.account, access, filing) : undefined,
    ) : null,
    env: process.env,
    access,
    plan: (step) => {
      if (!access) return (step === "first" ? planForNewNumber : planForHeldNumber)(admin, studio.id);
      filing = step === "correction" ? "correction" : "filing";
      return access.recheck(filing);
    },
  });
  revalidatePath("/settings/integrations/text-messaging");
  if (!out.ok) return { ok: false, message: customerProfileMessage(out.reason) };
  return out;
}

export async function refreshCustomerProfileAction(): Promise<{ ok: boolean }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false };
  const admin = createAdminClient();
  const account = await studioTwilioAccount(admin, studio.id);
  if (account?.owner !== "hone" || !statusReadsOpen(account)) return { ok: false };
  if (!(await ownerStatusLimit(admin, studio.id, "sms_number_refresh"))) return { ok: false };
  const out = await refreshCustomerProfile({
    actor: { role: practitioner.role, studioId: studio.id },
    store: createCustomerProfileStore(admin),
    provider: twilioCustomerProfileProvider(account),
  });
  revalidatePath("/settings/integrations/text-messaging");
  return { ok: out.ok };
}
