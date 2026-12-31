import { policyDates, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";

export type SetupPath = "dedicated" | "toll_free";

// Constraint: Privacy counts consents from this day, so a later Terms revision writes it out here first.
export const SMS_TERMS_UPDATED = policyDates(PRIVACY_PUBLISHED_ON).published;

type ConsentPart = { statement: string; terms?: string; note?: string; more: readonly string[] };
type SetupConsent = { version: string; clientsOptIn: ConsentPart; second: ConsentPart };

const DETAILS_AND_CLIENTS = "These details are right. I accept the SMS Terms. I only text clients who agreed, and never for marketing.";
const TERMS_EDITION = `last updated ${SMS_TERMS_UPDATED}`;
const WHO_AND_WHAT = [
  "Your studio is the sender, and each text names it.",
  "Texts are only about appointments and your waitlist.",
  "Clients agree on your booking form, your waitlist form, or a consent page you email them.",
] as const;
const OWN_NUMBER = {
  statement: DETAILS_AND_CLIENTS,
  terms: TERMS_EDITION,
  more: [
    ...WHO_AND_WHAT,
    "When a client replies STOP, Hone stops texting them.",
    "Anyone who texts HELP to your number is shown your support contact.",
  ],
} as const;

// Constraint: the owner's record is this exact wording, so any change here needs a new version.
export const SETUP_CONSENT = {
  dedicated: {
    version: "sms_sender_owner_consent_v10",
    clientsOptIn: OWN_NUMBER,
    second: {
      statement: "Send one test text to my mobile. Message and data rates may apply.",
      note: "Client texts start once the phone carrier approves the number.",
      more: ["The test text comes from your new number and goes only to the mobile you verify, which must be your own."],
    },
  },
  toll_free: {
    version: "sms_sender_owner_consent_v12",
    clientsOptIn: {
      ...OWN_NUMBER,
      more: [...OWN_NUMBER.more, "Clients can also renew their agreement in the client portal."],
    },
    second: {
      statement: "No texts go to clients until the phone carrier approves this number.",
      more: [
        "Hone sends no test text from it. Approval alone does not turn on texts.",
        "The sponsored pilot covers only the appointment texts in your agreement.",
        "Your email settings stay the same.",
      ],
    },
  },
} as const satisfies Record<SetupPath, SetupConsent>;

export function consentDisclosures(path: SetupPath): string[] {
  const { clientsOptIn, second } = SETUP_CONSENT[path];
  return [...clientsOptIn.more, ...second.more];
}

export function consentNotes(path: SetupPath): string[] {
  const { clientsOptIn, second }: SetupConsent = SETUP_CONSENT[path];
  return [clientsOptIn, second].flatMap(({ note }) => (note ? [note] : []));
}

// Constraint: the record keeps the ticked sentence apart from the lines around it, and names the Terms.
const asShown = ({ statement, terms, note, more }: ConsentPart) =>
  [statement, ...(terms ? [`(SMS Terms ${terms}.)`] : []), ...(note ? ["Shown under the boxes:", note] : []), "Shown under Learn more:", ...more].join(" ");

export function recordedConsent(path: SetupPath): { version: string; clientsOptIn: string; second: string } {
  const { version, clientsOptIn, second } = SETUP_CONSENT[path];
  return { version, clientsOptIn: asShown(clientsOptIn), second: asShown(second) };
}
