import { parseHelpContact, parseSmsDisplayName, SMS_DISPLAY_NAME_MAX } from "@/lib/sms/sms-identity";
import type { SetupFieldErrors } from "@/lib/sms/sender-picker-copy";

const value = (form: FormData, key: string) => {
  const v = form.get(key);
  return typeof v === "string" ? v : "";
};

export function studioDetailsErrors(form: FormData): SetupFieldErrors {
  const errors: SetupFieldErrors = {};
  if (!parseSmsDisplayName(value(form, "smsDisplayName")).ok) {
    errors.smsDisplayName = `Enter a short name of 1 to ${SMS_DISPLAY_NAME_MAX} characters.`;
  }
  if (!parseHelpContact(value(form, "helpContact")).ok) {
    errors.helpContact = "Enter one email address, or one phone number with its area code.";
  }
  if (value(form, "confirmIdentity") !== "yes") errors.confirmIdentity = "Tick this box to confirm the name and support contact.";
  return errors;
}

export function ownNumberErrors(form: FormData): SetupFieldErrors {
  const errors = studioDetailsErrors(form);
  if (value(form, "consentTestText") !== "yes") errors.consentTestText = "Tick this box to continue.";
  if (value(form, "consentClientsOptIn") !== "yes") errors.consentClientsOptIn = "Tick this box to continue.";
  return errors;
}

export function sharedNumberErrors(form: FormData): SetupFieldErrors {
  const errors = studioDetailsErrors(form);
  if (value(form, "consentClientsOptIn") !== "yes" || value(form, "consentSharedNumber") !== "yes") {
    errors.consent = "Tick both boxes to send the request.";
  }
  return errors;
}

export function areaCodeErrors(form: FormData): SetupFieldErrors {
  const typed = value(form, "areaCode").trim();
  return typed === "" || /^[2-9][0-9]{2}$/.test(typed) ? {} : { areaCode: "Enter a 3-digit area code, or leave it blank." };
}
