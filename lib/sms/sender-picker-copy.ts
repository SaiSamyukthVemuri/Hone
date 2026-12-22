export const TEXTING_INCLUDED_COPY = "Appointment texting is included in your Hone plan.";

export const PICKER_CONSENT_VERSION = "sms_sender_owner_consent_v2";
export const PICKER_CONSENT_WORDING = {
  testText: "Send one test text from this number to the mobile number I entered, which is my own. Message and data rates may apply.",
  clientsOptIn:
    "My studio is the sender of these texts. Hone sends them through this number only to clients who agreed to them with my studio (on my booking form, on my waitlist form, or in a record I make of consent given outside Hone), only for appointments and waitlist, and never marketing. Hone stops them when a client replies STOP.",
} as const;

export const PICKER_CONSENT_VERSION_TOLL_FREE = "sms_sender_owner_consent_v5";
export const PICKER_CONSENT_WORDING_TOLL_FREE = {
  testText:
    "Hone sends no test text from this toll-free number. Hone can text clients from this number only after the carrier approves it. While I wait, appointment reminders still go out by email.",
  clientsOptIn: PICKER_CONSENT_WORDING.clientsOptIn,
} as const;

export function pickerConsentFor(tollFree: boolean) {
  return tollFree
    ? { version: PICKER_CONSENT_VERSION_TOLL_FREE, wording: PICKER_CONSENT_WORDING_TOLL_FREE }
    : { version: PICKER_CONSENT_VERSION, wording: PICKER_CONSENT_WORDING };
}

export function pickerVisibility(
  tone: string,
  provisioning: "live" | "fake" | null,
  canResume = false,
): "picker" | "already_has_sender" | "in_progress" | "unavailable" | "provisioning_off" {
  if (tone === "live") return "already_has_sender";
  if (canResume) return provisioning === null ? "provisioning_off" : "picker";
  if (tone === "working") return "in_progress";
  if (tone !== "none" && tone !== "retired" && tone !== "attention") return "unavailable";
  return provisioning === null ? "provisioning_off" : "picker";
}

export type PickerCandidate = { phoneNumber: string; formatted: string; locality: string | null; region: string | null };

export type SetupField =
  | "smsDisplayName"
  | "helpContact"
  | "confirmIdentity"
  | "consentTestText"
  | "consentClientsOptIn"
  | "consent"
  | "areaCode";
export type SetupFieldErrors = Partial<Record<SetupField, string>>;

export type PickerActionState =
  | { ok: true; message: string | null; candidates?: PickerCandidate[]; country?: string; areaCode?: string | null; page?: number; hasMore?: boolean }
  | { ok: false; message: string; taken?: string; fieldErrors?: SetupFieldErrors };

export const PICKER_IDLE: PickerActionState = { ok: true, message: null };

export type PickerResume = { phoneNumber: string; country: "US" | "CA"; areaCode: string | null; method: "saved" | "claimed" };

const WAITING_FOR_APPROVAL = {
  none: "Your studio's texts will start once the carrier approves this number. Until then no texts are sent to clients.",
  shared: "Your studio's texts move to this number once the carrier approves it. Until then they keep leaving from Hone's shared number.",
  paused: "Hone has paused this studio's texts, so none are sent, even after the carrier approves this number, until Hone resumes them.",
} as const;

type AnyOutcome = { ok: boolean; result?: string; reason?: string };

export function pickerMessage(outcome: AnyOutcome, texting: keyof typeof WAITING_FOR_APPROVAL = "none"): string {
  if (outcome.ok) {
    if (outcome.result === "already_active") return `This studio already has a sending number. ${WAITING_FOR_APPROVAL[texting]}`;
    if (outcome.result === "awaiting_verification") return `Toll-free number reserved for your studio. No test text was sent, because a toll-free number cannot text until its verification is approved. ${WAITING_FOR_APPROVAL[texting]}`;
    return `Number set up and test text sent. ${WAITING_FOR_APPROVAL[texting]}`;
  }
  switch (outcome.reason) {
    case "number_taken":
      return "That number was just taken, choose another.";
    case "rate_limited":
      return "Too many tries for now. Wait a few minutes, then try again. Nothing was set up.";
    case "country_not_confirmed":
      return "Confirm your studio's country first. Texting setup follows it. Nothing was set up.";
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
    case "number_mismatch":
      return "This studio already has a sending number. A studio has one number.";
    case "number_not_owned_by_account":
    case "number_not_in_named_service":
    case "number_in_other_service":
    case "provider_configuration_required":
      return "Hone needs to finish setting up this number. Contact Hone support.";
  }
  if (outcome.result === "in_progress") return "Setup is already running for this studio. Check back in a minute.";
  return "Number setup did not finish. Try again, or contact Hone support.";
}

export const TEST_CODE_LIMITS = { ttlSeconds: 600, startsPerNumberPerHour: 3 } as const;
export const SIMULATED_PASS_CODE = "000000";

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

export type TestCodeOutcome = { ok: true; step: "sent" | "simulated" | "verified" } | { ok: false; reason: TestCodeRefusal };

export type TestCodeState = {
  ok: boolean;
  message: string | null;
  reason?: TestCodeRefusal;
  verificationId?: string;
  verified?: boolean;
  simulation?: { passCode: string };
};
export const TEST_CODE_IDLE: TestCodeState = { ok: true, message: null };

export function testCodeMessage(outcome: TestCodeOutcome): string {
  if (outcome.ok) {
    if (outcome.step === "simulated") return "The simulated code is ready. Enter it within 10 minutes.";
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
