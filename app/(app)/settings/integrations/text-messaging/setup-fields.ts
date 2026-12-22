import { parseHelpContact, parseSmsDisplayName, SMS_DISPLAY_NAME_MAX } from "@/lib/sms/sms-identity";
import type { SetupField, SetupFieldErrors } from "@/lib/sms/sender-picker-copy";

const value = (form: FormData, key: string) => {
  const v = form.get(key);
  return typeof v === "string" ? v : "";
};

function detailsErrors(form: FormData, boxes: readonly SetupField[]): SetupFieldErrors {
  const errors: SetupFieldErrors = {};
  if (!parseSmsDisplayName(value(form, "smsDisplayName")).ok) errors.smsDisplayName = `Enter a name of 1 to ${SMS_DISPLAY_NAME_MAX} characters.`;
  if (!parseHelpContact(value(form, "helpContact")).ok) errors.helpContact = "Enter one email address, or one phone number with its area code.";
  for (const box of boxes) if (value(form, box) !== "yes") errors[box] = "Tick this box to continue.";
  return errors;
}

export const ownNumberErrors = (form: FormData) => detailsErrors(form, ["consentClientsOptIn", "consentTestText"]);
export const sharedNumberErrors = (form: FormData) => detailsErrors(form, ["consentClientsOptIn", "consentSharedNumber"]);

export function verifiedMobileErrors(form: FormData): SetupFieldErrors {
  return { ...ownNumberErrors(form), ...(value(form, "testVerificationId") ? {} : { testDestination: "Verify your mobile to continue." }) };
}

export function areaCodeErrors(form: FormData): SetupFieldErrors {
  const typed = value(form, "areaCode").trim();
  return typed === "" || /^[2-9][0-9]{2}$/.test(typed) ? {} : { areaCode: "Enter a 3-digit area code, or leave it blank." };
}
