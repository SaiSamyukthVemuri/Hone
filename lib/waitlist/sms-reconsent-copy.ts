// HON-93 / 0428: the words of the waitlist text re-consent box.
//
// NOT FINAL. This is Privacy's draft wording (addendum D.3.1), used verbatim as a placeholder. It is PENDING SAM'S COPY APPROVAL and must
// not be treated as approved text. A wording change is a new version: bump WAITLIST_SMS_RECONSENT_VERSION, never edit v1 in place once any
// agreement has been recorded under it (each record stores the exact text it was shown).

export const WAITLIST_SMS_RECONSENT_VERSION = "waitlist_sms_reconsent_v1";
/** The hidden field that carries the version the page rendered, so an out-of-date page records nothing. */
export const WAITLIST_SMS_RECONSENT_VERSION_FIELD = "waitlist_sms_reconsent_version";
/** Flag for the page and the tests: this wording has not been approved. */
export const WAITLIST_SMS_RECONSENT_COPY_PENDING_APPROVAL = true;

export function waitlistSmsReconsentLabel(studio: string): string {
  return `Yes, ${studio} may text me about its waitlist, and about any appointment it offers me from it.`;
}

export function waitlistSmsReconsentDisclosure(studio: string): readonly string[] {
  return [
    `You earlier turned off texts to this number. Ticking this box and entering the code we text you turns waitlist texts from ${studio} back on, for this waitlist only.`,
    `${studio} sends these texts using Hone, its booking software: usually one text for each invitation to book. No marketing. Appointment texts are not affected by this choice.`,
    "Msg & data rates may apply. Reply HELP for help, STOP to opt out. A STOP sent to any studio that uses Hone stops waitlist texts from every studio that uses Hone.",
    "Consent isn't a condition of joining the waitlist. If you don't agree, we email you instead and your place is the same.",
  ];
}

/** The exact text stored with each agreement: the label, then the disclosure lines. */
export function waitlistSmsReconsentWording(studio: string): string {
  return [waitlistSmsReconsentLabel(studio), ...waitlistSmsReconsentDisclosure(studio)].join("\n");
}

/** The one paragraph a waitlist email adds when its text could not be sent. Says only that; never STOP, never a number or another studio. */
export function waitlistSmsReconsentEmailLine(studio: string): string {
  return `We could not text you this. If you would like ${studio} to text you about its waitlist again, you can turn waitlist texts back on here:`;
}
