import { RECOVERY_ROUTE_BY_ERROR_CODE } from "./sender-status";
import { recordedConsent } from "./setup-consent";

const forRecorder = ({ version, clientsOptIn, second }: ReturnType<typeof recordedConsent>) => ({ version, wording: { testText: second, clientsOptIn } });

// Constraint: the recorder's testText column holds the second statement; a toll-free number sends no test text.
export function pickerConsentFor(tollFree: boolean) {
  return forRecorder(recordedConsent(tollFree ? "toll_free" : "dedicated"));
}

export type PickerCandidate = { phoneNumber: string; formatted: string; locality: string | null; region: string | null };

export type SetupField =
  | "smsDisplayName"
  | "helpContact"
  | "testDestination"
  | "consentTestText"
  | "consentClientsOptIn"
  | "areaCode";
export type SetupFieldErrors = Partial<Record<SetupField, string>>;

export type PickerActionState =
  | { ok: true; message: string | null; candidates?: PickerCandidate[]; country?: string; areaCode?: string | null; page?: number; hasMore?: boolean }
  | { ok: false; message: string; taken?: string; fieldErrors?: SetupFieldErrors };

export const PICKER_IDLE: PickerActionState = { ok: true, message: null };

export type PickerResume = { phoneNumber: string; country: "US" | "CA"; areaCode: string | null; method: "saved" | "claimed" };

const WAITING_FOR_APPROVAL = {
  none: "Your studio's texts can start once the carrier approves this number and Hone has turned texts on. Until then no texts are sent to clients.",
  shared: "Your studio's texts move to this number once the carrier approves it. Until then they keep leaving from Hone's shared number.",
  paused: "Hone has paused this studio's texts, so none are sent, even after the carrier approves this number, until Hone resumes them.",
} as const;

// Constraint: true with and without a number, so a studio that has one reads no claim about it.
export const NEEDS_PAID_PLAN = "This needs a paid plan that is up to date. Go to Settings, Subscription. Nothing was changed. Your email settings stay the same.";
export const NUMBER_SELECTION_HELD = "Number selection is paused. Do not retry. Contact Hone support before choosing a number.";
export const PLAN_NOT_READ = "Hone could not check your plan just now. Try again in a few minutes. Nothing was set up.";

type AnyOutcome = { ok: boolean; result?: string; reason?: string };

const HONE_FINISHES: ReadonlySet<string> = new Set(["number_not_owned_by_account", "number_not_in_named_service", "number_in_other_service", "provider_configuration_required"]);

// Constraint: one rule picks the words and raises the alert, so "Hone has been told" is always true.
export function setupNeedsHone(outcome: AnyOutcome): boolean {
  if (outcome.ok || !outcome.reason) return false;
  if (HONE_FINISHES.has(outcome.reason)) return true;
  const route = RECOVERY_ROUTE_BY_ERROR_CODE[outcome.reason];
  return outcome.result === "failed" && route !== undefined && route !== "retry";
}

export function pickerMessage(outcome: AnyOutcome, texting: keyof typeof WAITING_FOR_APPROVAL = "none"): string {
  if (outcome.ok) {
    if (outcome.result === "already_active") return `This studio already has a sending number. ${WAITING_FOR_APPROVAL[texting]}`;
    if (outcome.result === "awaiting_verification") return `Toll-free number reserved for your studio. No test text was sent, because a toll-free number cannot text until its verification is approved. ${WAITING_FOR_APPROVAL[texting]}`;
    return `Number set up and test text sent. ${WAITING_FOR_APPROVAL[texting]}`;
  }
  switch (outcome.reason) {
    case "selection_held":
      return NUMBER_SELECTION_HELD;
    case "number_taken":
      return "That number was just taken, choose another.";
    case "rate_limited":
      return "Too many tries for now. Wait a few minutes, then try again. Nothing was set up.";
    case "country_not_confirmed":
      return "Confirm your studio's country first. Texting setup follows it. Nothing was set up.";
    case "own_number_not_offered":
      return "Your studio can't get a number of its own yet. Nothing was set up. Your email settings stay the same.";
    case "no_number_free":
    case "search_failed":
      return "Hone could not get a number for your studio just now. Try again in a few minutes. Nothing was set up.";
    case "no_paid_plan":
      return NEEDS_PAID_PLAN;
    case "plan_unreadable":
      return PLAN_NOT_READ;
    case "number_limit":
      return "Hone can't add a new texting number right now. Hone has been told. Your details are saved and nothing was bought. Try again tomorrow. Your email settings stay the same.";
    case "account_busy":
      return "Setup is already running for this studio. Try again in two minutes.";
    case "account_stopped":
      return "Hone needs to finish setting up texting for your studio. Hone has been told, and you don't need to do anything. Your email settings stay the same.";
    case "account_unavailable":
      return "Hone could not start your texting setup just now. Try again in a few minutes. Nothing was set up.";
    case "consent_record_failed":
      return "Your confirmation could not be saved, so nothing was set up. Try again.";
    case "identity_invalid":
      return "Enter a short name of up to 30 characters, and an email address or phone number clients can use for help. Nothing was set up.";
    case "identity_not_confirmed":
      return "Confirm the name and support contact your texts will use. Nothing was set up.";
    case "test_number_not_verified":
      return "Verify your mobile number with the code we text it first. Codes last 10 minutes and work once. Nothing was set up.";
    case "consent_required":
      return "Confirm both statements to continue. Nothing was set up.";
    case "not_owner":
      return "Only studio owners can set up the sending number.";
    case "studio_not_allowlisted":
      return "Texting is not switched on for your studio yet, so a number cannot be set up. Contact Hone support to switch it on. Nothing was set up.";
    case "not_available":
    case "webhook_base_missing":
      return "Number setup is not switched on for this account yet.";
    case "invalid_input":
      return "Check the number and try again.";
    case "not_claimable":
      return "Hone couldn't confirm number setup. Reload this page and check the status before trying again.";
    case "number_mismatch":
      return "This studio already has a sending number. A studio has one number.";
  }
  if (outcome.result === "in_progress") return "Setup is already running for this studio. Check back in a minute.";
  if (setupNeedsHone(outcome)) return "Hone needs to finish setting up this number. Hone has been told, and you don't need to do anything. Your email settings stay the same.";
  return "Number setup did not finish. Try again in a few minutes.";
}

export const TEST_CODE_LIMITS = { ttlSeconds: 600, startsPerNumberPerHour: 3 } as const;

export type TestCodeRefusal =
  | "invalid_number"
  | "unavailable"
  | "rate_limited"
  | "not_owner"
  | "send_failed"
  | "wrong_code"
  | "expired"
  | "too_many_attempts"
  | "not_found"
  | "invalid_input"
  | "sender_not_ready"
  | "not_allowlisted";

export type TestCodeOutcome = { ok: true; step: "sent" | "verified" } | { ok: false; reason: TestCodeRefusal };

export type TestCodeState = {
  ok: boolean;
  message: string | null;
  reason?: TestCodeRefusal;
  verificationId?: string;
  verified?: boolean;
};
export const TEST_CODE_IDLE: TestCodeState = { ok: true, message: null };

export function testCodeMessage(outcome: TestCodeOutcome): string {
  if (outcome.ok) {
    return outcome.step === "sent" ? "We texted a code to that number. Enter it within 10 minutes." : "Mobile number verified.";
  }
  switch (outcome.reason) {
    case "invalid_number":
    case "invalid_input":
      return "Enter your mobile number with its area code, then try again.";
    case "rate_limited":
      return "Too many codes for now. Try again in an hour.";
    case "not_owner":
      return "Only studio owners can set up the sending number.";
    case "send_failed":
      return "The code could not be sent. Check the number and try again.";
    case "wrong_code":
      return "That code is not right. Check it and try again.";
    case "expired":
    case "not_found":
      return "That code has expired. Ask for a new one.";
    case "too_many_attempts":
      return "Too many tries with that code. Ask for a new one.";
    case "not_allowlisted":
      return "Texting is not switched on for your studio yet. Contact Hone support to switch it on. Nothing was sent.";
    case "sender_not_ready":
      return "Number verification is not switched on for this account yet. Nothing was sent.";
    case "unavailable":
      return "Hone could not verify your mobile right now. The fault is on Hone's side, not with your number. Try again later, or contact Hone support.";
  }
}
