// HON-93 (e): what the owner reads after a number-setup action. Plain data, safe for the client form to import.
//
// A new number is ACTIVE once its test text arrives, but texts to clients start only after the carrier approves it (0423 sends only from
// an active sender whose A2P campaign is verified). The success copy says so, so an owner never reads "done" as "texting now".

/**
 * The wording the owner confirms before any number is claimed. Bump the version whenever the wording changes: the server records the
 * version it required (lib/sms/sender-picker.ts), and the form renders exactly this text.
 */
export const PICKER_CONSENT_VERSION = "sms_sender_owner_consent_v1";
export const PICKER_CONSENT_WORDING = {
  testText: "Send one test text to the mobile number I entered, to confirm this number works.",
  clientsOptIn:
    "Hone texts my clients from this number only after they opt in on my booking form, and stops when they reply STOP.",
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
    case "consent_required":
      return "Confirm both statements to continue. Nothing was set up.";
    case "not_owner":
      return "Only studio owners can set up the sending number.";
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
