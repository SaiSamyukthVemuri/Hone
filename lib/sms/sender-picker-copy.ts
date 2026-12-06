// HON-93 (e): what the owner reads after a number-setup action. Plain data, safe for the client form to import.
//
// A new number is ACTIVE once its test text arrives, but texts to clients start only after the carrier approves it (0423 sends only from
// an active sender whose A2P campaign is verified). The success copy says so, so an owner never reads "done" as "texting now".

/**
 * The wording the owner confirms before any number is claimed. Bump the version whenever the wording changes: the server records the
 * version it required (lib/sms/sender-picker.ts), and the form renders exactly this text.
 */
export const PICKER_CONSENT_VERSION = "sms_sender_owner_consent_v2";
// v2 (privacy review 2.2, 6 Dec): statement 1 says the test number is the owner's own and rates may apply; statement 2 names the studio
// as the sender of record and lists every way a client agrees (booking form, waitlist form, consent recorded outside Hone).
export const PICKER_CONSENT_WORDING = {
  testText: "Send one test text from this number to the mobile number I entered, which is my own. Message and data rates may apply.",
  clientsOptIn:
    "My studio is the sender of these texts. Hone sends them through this number only to clients who agreed to them with my studio (on my booking form, on my waitlist form, or in a record I make of consent given outside Hone), only for appointments and waitlist, and never marketing. Hone stops them when a client replies STOP.",
} as const;

/** Which part of the setup page an owner sees, from the sender status tone. A studio has ONE sender; a live or in-progress one is not offered a second. */
export function pickerVisibility(tone: string): "picker" | "already_has_sender" | "in_progress" | "unavailable" {
  if (tone === "live") return "already_has_sender";
  if (tone === "working") return "in_progress";
  // A status read that did not answer is not "no sender": offering a second number over an unknown state is how a studio gets two.
  if (tone === "none" || tone === "retired" || tone === "attention") return "picker";
  return "unavailable";
}

export type PickerCandidate = { phoneNumber: string; formatted: string; locality: string | null; region: string | null };

export type PickerActionState =
  | { ok: true; message: string | null; candidates?: PickerCandidate[]; country?: string; areaCode?: string | null }
  | { ok: false; message: string };

export const PICKER_IDLE: PickerActionState = { ok: true, message: null };

const WAITING_FOR_APPROVAL =
  "Your studio's texts will start once the carrier approves this number. Until then no texts are sent to clients.";

type AnyOutcome = { ok: boolean; result?: string; reason?: string };

export function pickerMessage(outcome: AnyOutcome): string {
  if (outcome.ok) {
    if (outcome.result === "already_active") return `This studio already has a sending number. ${WAITING_FOR_APPROVAL}`;
    return `Number set up and test text sent. ${WAITING_FOR_APPROVAL}`;
  }
  switch (outcome.reason) {
    case "pricing_not_confirmed":
      return "Pricing is not yet confirmed, so numbers cannot be set up yet. Nothing was set up.";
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
    // #1998: provisioning refuses before the claim unless Hone has switched texting on for this studio.
    case "studio_not_allowlisted":
      return "Texting is not switched on for your studio yet, so a number cannot be set up or connected. Contact Hone support to switch it on. Nothing was set up.";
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
      return "That number could not be connected: it is not in that messaging service on Hone's account.";
    case "provider_configuration_required":
      return "That number's messaging service is not pointed at Hone yet. Ask Hone support to finish its setup.";
  }
  if (outcome.result === "in_progress") return "Setup is already running for this studio. Check back in a minute.";
  return "Number setup did not finish. Try again, or contact Hone support.";
}

/** The owner's test-number code step (Sam, 6 Dec). Never repeats the number. */
export type TestCodeOutcome =
  | { ok: true; step: "sent" | "verified" }
  | {
      ok: false;
      reason:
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
    };

export type TestCodeState = { ok: boolean; message: string | null; verificationId?: string; verified?: boolean };
export const TEST_CODE_IDLE: TestCodeState = { ok: true, message: null };

export function testCodeMessage(outcome: TestCodeOutcome): string {
  if (outcome.ok) return outcome.step === "sent" ? "We texted a code to that number. Enter it within 10 minutes." : "Number verified.";
  switch (outcome.reason) {
    case "invalid_number":
    case "invalid_input":
      return "Check the number and the code, then try again.";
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
      return "Number verification is unavailable right now. Nothing was sent. Try again later.";
  }
}
