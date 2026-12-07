export type ConfirmationEmailStatus = "sent" | "failed" | "disabled";

export type BookingConfirmationCopy = {
  steps: string[];
  manageLabel: string;
  claimsEmailDelivered: boolean;
  claimsEmailCarriesManagementLinks: boolean;
  urgesSavingLink: boolean;
};

export type ConfirmationSelfService = {
  cancellation: boolean;
  reschedule: boolean;
  manageLink: boolean;
};

function actionPhrase(s: ConfirmationSelfService): string | null {
  if (s.cancellation && s.reschedule) return "cancel or reschedule";
  if (s.cancellation) return "cancel";
  if (s.reschedule) return "reschedule";
  return null;
}

export function buildBookingConfirmationCopy(input: {
  emailStatus: ConfirmationEmailStatus;
  email: string;
  selfService: ConfirmationSelfService;
}): BookingConfirmationCopy {
  const { emailStatus, email, selfService } = input;
  const manageLabel = "Manage booking";
  const action = actionPhrase(selfService);
  const intake = "If your studio asks for a health intake, you’ll receive that link too.";
  const intakeFollowUp = "If your studio asks for a health intake, they’ll follow up with you about it.";
  const emailLinksLine =
    action === null
      ? null
      : `The email includes ${
          selfService.cancellation && selfService.reschedule ? "links" : "a link"
        } to ${action} if your plans change.`;
  const manageLine = !selfService.manageLink
    ? null
    : action === null
      ? "Use Manage booking below to see your options. Save or bookmark that link."
      : `Use Manage booking below to ${action}. Save or bookmark that link.`;

  if (emailStatus === "sent") {
    return {
      steps: [
        `We sent a confirmation to ${email}, with a calendar invite.`,
        ...(emailLinksLine ? [emailLinksLine] : []),
        intake,
      ],
      manageLabel,
      claimsEmailDelivered: true,
      claimsEmailCarriesManagementLinks: action !== null,
      urgesSavingLink: false,
    };
  }

  if (emailStatus === "failed") {
    return {
      steps: [
        `We couldn’t confirm that our confirmation email to ${email} went through.`,
        ...(manageLine ? [manageLine] : []),
        intakeFollowUp,
      ],
      manageLabel,
      claimsEmailDelivered: false,
      claimsEmailCarriesManagementLinks: false,
      urgesSavingLink: selfService.manageLink,
    };
  }

  return {
    steps: [...(manageLine ? [manageLine] : []), intakeFollowUp],
    manageLabel,
    claimsEmailDelivered: false,
    claimsEmailCarriesManagementLinks: false,
    urgesSavingLink: selfService.manageLink,
  };
}

export const SMS_CONSENT_NOT_SAVED_LINE =
  "We couldn\u2019t turn on text reminders, so your appointment reminders will come by email.";

export function smsConsentConfirmationLine(smsConsentNotSaved: boolean): string | null {
  return smsConsentNotSaved ? SMS_CONSENT_NOT_SAVED_LINE : null;
}
